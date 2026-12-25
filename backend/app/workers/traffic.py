"""
Tarea Celery: colector de tráfico y monitoreo periódico en tiempo real.
"""
import asyncio
import json
import logging
import re
import time
import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime

from librouteros.query import Key

from app.core import database, redis_sync
from app.core.redis import new_cache_client
from app.models.app_usage_sample import AppUsageSample
from app.models.client import Client
from app.models.pppoe_secret import PPPoESecret
from app.models.router import Router
from app.models.router_poll_tick import RouterPollTick
from app.models.static_ip import StaticIP
from app.models.traffic_sample import TrafficSample
from app.services import traffic_metrics
from app.services.apps.catalog import classify_with_source
from app.services.apps.dns_cache import read_dns_cache
from app.services.bulk_insert import bulk_insert
from app.services.netflow.keys import (
    IP_DEVICE_MACS_KEY,
    IP_DEVICE_MACS_TTL_SECONDS,
    IP_DEVICE_NAMES_KEY,
    NETFLOW_SEEN_KEY,
    PPP_SESSIONS_KEY,
    PPP_SESSIONS_TTL_SECONDS,
)
from app.services.partitions import APP_TABLE, ensure_partition_exists, ensure_partitions_ahead  # noqa: F401  (re-export)
from app.services.router.operation_profiles import PPP_MODES
from app.services.router.router_pool import router_pool
from app.services.router.traffic_rates import collect_monitor_rates
from app.services.traffic_retention import run_retention
from app.services.traffic_rollups import run_rollup
from app.workers.celery_app import celery_app
from app.workers.locks import single_instance

logger = logging.getLogger(__name__)

POLL_TRAFFIC_GATEWAY_TIMEOUT_SECONDS = 6.0
# Presupuesto de rollup_traffic: por debajo del soft_time_limit (240 s) de su política.
ROLLUP_BUDGET_SECONDS = 200


@dataclass
class PollResult:
    """Resultado del sondeo de un router: muestras más el estado para el latido."""
    client_samples: list[dict] = field(default_factory=list)
    interface_samples: list[dict] = field(default_factory=list)
    # El router respondió y, en modo colas, se leyeron las colas de los clientes.
    # Un fallo solo en interfaces no invalida la cobertura de clientes.
    ok: bool = False
    error: str | None = None
    duration_ms: int | None = None
    # {ip: client_id} de las sesiones PPPoE activas; None si no se pudo leer o el router no usa PPP.
    ppp_sessions: dict[str, uuid.UUID] | None = None
    # Modo 'api': contadores acumulados por conexión del router (ver read_connection_counters).
    connection_counters: list[dict] = field(default_factory=list)
    # Modo 'api': {ip: dominio} de la caché DNS del router en este tick.
    dns_map: dict[str, str] = field(default_factory=dict)
    # {ip: mac} observado en leases/vecinos; lo comparte con NetFlow.
    device_macs: dict[str, str] = field(default_factory=dict)
    device_names: dict[str, str] = field(default_factory=dict)


# Nombre de la cola dinámica que RouterOS crea por sesión PPPoE: "<pppoe-usuario>".
_PPPOE_QUEUE_NAME = re.compile(r"^<pppoe-(.+)>$")


def read_ppp_sessions(api, router: Router, pppoe_users_map: dict) -> dict[str, uuid.UUID]:
    """Lee /ppp/active y devuelve {ip_actual: client_id} de las sesiones de clientes conocidos."""
    sessions: dict[str, uuid.UUID] = {}
    for entry in api.path('/ppp/active'):
        client_id = pppoe_users_map.get((router.id, entry.get("name")))
        address = entry.get("address")
        if client_id and address:
            sessions[address] = client_id
    return sessions


def read_device_details(api) -> tuple[dict[str, str], dict[str, str]]:
    """Lee nombres/MAC solo de segmentos LAN físicos, bridge de clientes y VLAN."""
    names: dict[str, str] = {}
    macs: dict[str, str] = {}
    try:
        vlans = {str(row.get("name")): str(row.get("interface") or "")
                 for row in api.path('/interface/vlan') if row.get("name")}
    except Exception:
        vlans = {}
    try:
        dhcp_rows = [row for row in api.path('/ip/dhcp-server')
                     if row.get("interface") and row.get("disabled") not in (True, "true")]
    except Exception:
        dhcp_rows = []
    try:
        routes = list(api.path('/ip/route'))
    except Exception:
        routes = []
    try:
        addresses = [row for row in api.path('/ip/address') if row.get("interface")]
    except Exception:
        addresses = []
    try:
        bridge_ports = [row for row in api.path('/interface/bridge/port')
                        if row.get("bridge") and row.get("interface") and row.get("disabled") not in (True, "true")]
    except Exception:
        bridge_ports = []
    try:
        bridges = [row for row in api.path('/interface/bridge') if row.get("name")]
    except Exception:
        bridges = []
    try:
        pppoe_servers = [row for row in api.path('/interface/pppoe-server/server')
                         if row.get("interface") and row.get("disabled") not in (True, "true")]
    except Exception:
        pppoe_servers = []

    # Excluir de forma explícita la salida por defecto, incluso cuando está montada
    # sobre una VLAN o una interfaz PPPoE.
    uplinks = set()
    for route in routes:
        if route.get("dst-address") != "0.0.0.0/0" or route.get("disabled") in (True, "true"):
            continue
        if route.get("active") in (False, "false"):
            continue
        immediate = str(route.get("immediate-gw") or "")
        status = str(route.get("gateway-status") or "")
        gateway = str(route.get("gateway") or "")
        iface = immediate.split("%", 1)[1] if "%" in immediate else (
            status.split(" via ", 1)[1].split()[0].strip(",") if " via " in status else
            gateway if gateway and not gateway[0].isdigit() else None
        )
        if iface:
            uplinks.add(iface)
            if iface in vlans:
                uplinks.add(vlans[iface])

    allowed = set(vlans) - uplinks
    dhcp_ifaces = set()
    dhcp_names = set()
    for server in dhcp_rows:
        iface = str(server["interface"])
        # DHCP on a bridge is a LAN segment; a physical LAN or VLAN is also valid.
        if iface not in uplinks:
            allowed.add(iface)
            dhcp_ifaces.add(iface)
            if server.get("name"):
                dhcp_names.add(str(server["name"]))
    try:
        for row in api.path('/interface'):
            name = str(row.get("name") or "")
            kind = str(row.get("type") or "").lower()
            physical = name.lower().startswith(("ether", "sfp", "qsfp", "combo", "wlan", "wifi")) or kind in ("ether", "wlan", "wifi")
            has_address = any(address.get("interface") == name for address in addresses)
            if physical and name not in uplinks and has_address:
                allowed.add(name)
    except Exception:
        pass

    lan_bridges = set(dhcp_ifaces)
    lan_bridges.update(str(row.get("interface")) for row in pppoe_servers if row.get("interface") not in uplinks)
    lan_bridges.update(str(row.get("name")) for row in bridges
                       if any(address.get("interface") == row.get("name") for address in addresses)
                       and row.get("name") not in uplinks)
    allowed.update(lan_bridges)
    for bridge_port in bridge_ports:
        if str(bridge_port["bridge"]) in lan_bridges and str(bridge_port["interface"]) not in uplinks:
            allowed.add(str(bridge_port["interface"]))
    allowed.update(str(row["interface"]) for row in pppoe_servers if row.get("interface") not in uplinks)

    try:
        for lease in api.path('/ip/dhcp-server/lease'):
            ip = lease.get("address")
            if str(lease.get("server") or "") not in dhcp_names:
                continue
            name = (lease.get("host-name") or lease.get("comment") or "").strip()
            if ip and name:
                names[str(ip)] = str(name)
            if ip and lease.get("mac-address"):
                macs[str(ip)] = str(lease["mac-address"]).strip()
    except Exception:
        # DHCP no existe o no está habilitado en algunos routers.
        pass
    try:
        for neighbor in api.path('/ip/neighbor'):
            neighbor_ifaces = {iface.strip() for iface in str(neighbor.get("interface") or "").split(",") if iface.strip()}
            if not neighbor_ifaces.intersection(allowed):
                continue
            ip = neighbor.get("address4") or neighbor.get("address")
            if ip:
                # Igual que Topología: mostrar identity y usar la IP como respaldo.
                names[str(ip)] = str(neighbor.get("identity") or "").strip() or str(ip)
            if ip and neighbor.get("mac-address"):
                macs.setdefault(str(ip), str(neighbor["mac-address"]).strip())
    except Exception:
        # El descubrimiento de vecinos puede estar deshabilitado.
        pass
    return names, macs


def read_device_names(api) -> dict[str, str]:
    """Compatibilidad para lectores que solo necesitan los nombres observados."""
    return read_device_details(api)[0]


def _split_address(value: str) -> tuple[str, int | None]:
    """Separa 'ip:puerto' (o '[ipv6]:puerto') en (ip, puerto). Sin puerto devuelve (valor, None)."""
    if value.startswith("[") and "]" in value:
        host, _, rest = value[1:].partition("]")
        port = rest.lstrip(":")
        return host, int(port) if port.isdigit() else None
    if value.count(":") == 1:
        host, _, port = value.partition(":")
        return host, int(port) if port.isdigit() else None
    return value, None


def read_connection_counters(
    api, router: Router, static_ips_map: dict, ppp_sessions: dict | None,
    dns_map: dict[str, str] | None = None, device_names: dict[str, str] | None = None,
    device_macs: dict[str, str] | None = None,
) -> list[dict]:
    """
    Modo 'api': contadores acumulados de las conexiones del firewall cuyo origen es un cliente.

    RouterOS mantiene `orig-bytes` (lo que envía el cliente) y `repl-bytes` (lo que recibe)
    por cada conexión. Solo se conservan las conexiones iniciadas desde una IP de cliente
    conocida (IP estática o sesión PPPoE activa). Cada conexión se clasifica en una app
    (catálogo por dominio de `dns_map`, o por puerto de destino).
    """
    counters: list[dict] = []
    ppp_sessions = ppp_sessions or {}
    dns_map = dns_map or {}
    candidate_ips = {
        ip for (router_id, ip) in static_ips_map if router_id == router.id
    } | set(ppp_sessions) | set(device_macs or {})
    if not candidate_ips:
        return counters

    # Limitar la respuesta en RouterOS y pedir solo columnas que usamos. Descargar la tabla
    # completa de conntrack puede tardar >10 s en routers con muchos flujos.
    path = api.path('/ip/firewall/connection')
    try:
        source_address = Key('src-address')
        rows = path.select('.id', 'src-address', 'dst-address', 'orig-bytes', 'repl-bytes', 'protocol').where(
            source_address.In(*sorted(candidate_ips))
        )
    except AttributeError:
        # Fakes/legacy adapters sin Query API; el filtro de IP de abajo conserva el resultado.
        rows = path
    for conn in rows:
        conn_id = conn.get('.id')
        src = str(conn.get('src-address', ''))
        # src-address llega como "ip:puerto" (IPv4), a veces solo "ip". IPv6 se omite.
        if not conn_id or src.count(':') > 1:
            continue
        ip = src.split(':', 1)[0]
        client_id = static_ips_map.get((router.id, ip)) or ppp_sessions.get(ip)
        if not client_id and ip not in (device_macs or {}):
            # IPs no asignadas solo se conservan si el router las observó en una LAN/VLAN.
            continue
        # Guardar también conexiones cuya IP todavía no corresponde a un cliente.
        try:
            orig = int(conn.get('orig-bytes', 0) or 0)
            repl = int(conn.get('repl-bytes', 0) or 0)
        except (TypeError, ValueError):
            continue
        dst_ip, dst_port = _split_address(str(conn.get('dst-address', '')))
        protocol = str(conn.get('protocol', '') or '') or None
        domain = dns_map.get(dst_ip)
        app, category, source = classify_with_source(domain, protocol, dst_port, dst_ip)
        counters.append({
            "id": conn_id, "client_id": client_id, "ip_address": ip, "orig": orig, "repl": repl,
            "app": app, "category": category, "name": (device_names or {}).get(ip),
            "device_mac": (device_macs or {}).get(ip),
            "classification_source": source, "dns_present": bool(domain),
        })
    return counters


def aggregate_app_usage(counters: list[dict]) -> list[dict]:
    """Suma los deltas por (cliente o IP, app), incluidos equipos sin asignar."""
    totals: dict[tuple, dict] = {}
    for c in counters:
        if "up_delta" not in c:
            continue
        client_id = str(c["client_id"]) if c.get("client_id") else None
        ip_address = c.get("ip_address")
        key = (client_id or ip_address, c["app"])
        row = totals.setdefault(key, {
            "client_id": client_id,
            "app": c["app"], "category": c["category"],
            "tx_bytes": 0, "rx_bytes": 0,
        })
        if ip_address:
            row["ip_address"] = ip_address
        if c.get("device_mac"):
            row["device_mac"] = c["device_mac"]
        row["tx_bytes"] += c["up_delta"]
        row["rx_bytes"] += c["down_delta"]
    return list(totals.values())


def summarize_app_classification(counters: list[dict]) -> dict:
    """Per-tick diagnostic for DNS coverage and the source used to classify connections."""
    summary = {"dns_connections": 0, "without_dns_connections": 0, "sources": {}}
    for counter in counters:
        dns_key = "dns_connections" if counter.get("dns_present") else "without_dns_connections"
        summary[dns_key] += 1
        source = counter.get("classification_source", "unmatched")
        totals = summary["sources"].setdefault(source, {"connections": 0, "bytes": 0})
        totals["connections"] += 1
        totals["bytes"] += int(counter.get("up_delta", 0)) + int(counter.get("down_delta", 0))
    return summary


CONN_BYTES_KEY = "router:conn_bytes:v2:{router_id}"
CONN_BYTES_TTL_SECONDS = 86400
# Un tick normal dura ~10 s (poll-traffic-10s). Si pasan más de esto desde el último tick guardado,
# hubo un hueco (timeouts del router): el primer tick tras el hueco solo fija la base, sin sumar bytes.
CONN_BYTES_GAP_SECONDS = 15


APP_USAGE_KEY = "router:app_usage:{router_id}"
APP_USAGE_TTL_SECONDS = 120


async def store_app_usage(redis_conn, router_id: uuid.UUID, rows: list[dict], now: datetime) -> None:
    """Guarda el uso por app del último tick (cliente, app, bytes). Es una muestra, no histórico."""
    try:
        await redis_conn.setex(
            APP_USAGE_KEY.format(router_id=router_id),
            APP_USAGE_TTL_SECONDS,
            json.dumps({"ts": now.timestamp(), "apps": rows}),
        )
    except Exception as exc:
        logger.warning(f"No se pudo guardar el uso por app del router {router_id}: {exc}")


async def calculate_connection_deltas(
    router_id: uuid.UUID, counters: list[dict], now: datetime, redis_conn
) -> list[dict]:
    """
    Convierte los contadores por conexión en volumen transferido por cliente desde el tick anterior.

    - Conexión ya vista en el tick anterior: delta = contador actual - contador anterior.
    - Conexión nueva desde el tick anterior: todo su contador es tráfico nuevo, se suma entero.
    - Primer tick del router (sin estado): no hay base, se registra estado y no se suma nada,
      así no se importa el histórico de conexiones abiertas.
    - Tick tras un hueco (más de CONN_BYTES_GAP_SECONDS desde el último guardado): se descarta el
      catch-up, igual que en el primer tick; solo se fija la base.
    - Conexión que cierra entre dos ticks: su último tramo se pierde (limitación del modo).
    """
    now_ts = now.timestamp()
    key = CONN_BYTES_KEY.format(router_id=router_id)

    previous: dict = {}
    prev_ts: float | None = None
    raw = await redis_conn.get(key)
    if raw:
        try:
            state = json.loads(raw)
            previous = state.get("conns", {})
            prev_ts = state.get("ts")
        except (TypeError, ValueError, json.JSONDecodeError):
            previous, prev_ts = {}, None
    first_tick = not raw
    gap_tick = prev_ts is not None and (now_ts - prev_ts) > CONN_BYTES_GAP_SECONDS

    totals: dict = {}
    current: dict = {}
    for c in counters:
        conn_id = c["id"]
        current[conn_id] = [c["orig"], c["repl"]]
        if first_tick or gap_tick:
            up, down = 0, 0
        elif conn_id in previous:
            p_orig, p_repl = previous[conn_id]
            up = c["orig"] - p_orig if c["orig"] >= p_orig else c["orig"]
            down = c["repl"] - p_repl if c["repl"] >= p_repl else c["repl"]
        else:
            up, down = c["orig"], c["repl"]

        c["up_delta"], c["down_delta"] = up, down
        ip_address = c.get("ip_address")
        key_id = c.get("client_id") or ip_address
        agg = totals.setdefault(key_id, {
            "client_id": c.get("client_id"), "ip_address": ip_address,
            "name": c.get("name"), "device_mac": c.get("device_mac"), "bytes": [0, 0],
        })
        agg["bytes"][0] += up
        agg["bytes"][1] += down

    await redis_conn.setex(
        key,
        CONN_BYTES_TTL_SECONDS,
        json.dumps({"ts": now_ts, "conns": current}),
    )

    elapsed = (now_ts - prev_ts) if prev_ts else 0
    samples: list[dict] = []
    for agg in totals.values():
        client_id, ip_address = agg["client_id"], agg["ip_address"]
        up, down = agg["bytes"]
        # up = bytes enviados por el cliente (tx); down = recibidos (rx), igual que en colas.
        rx_rate = int(down * 8 / elapsed) if elapsed > 0.1 else 0
        tx_rate = int(up * 8 / elapsed) if elapsed > 0.1 else 0
        samples.append({
            "router_id": router_id,
            "client_id": client_id,
            "ip_address": ip_address,
            "device_mac": agg["device_mac"],
            "name": agg["name"],
            "rx_bytes": down,
            "tx_bytes": up,
            "rx_rate": rx_rate,
            "tx_rate": tx_rate,
            "timestamp": now,
            "rx_delta_bytes": down,
            "tx_delta_bytes": up,
        })
    return samples


def sync_poll_router(
    router: Router, static_ips_map: dict, now: datetime, pppoe_users_map: dict | None = None
) -> PollResult:
    """
    Consulta síncrona a un router MikroTik para obtener Simple Queues e Interfaces.
    Diseñado para ejecutarse concurridamente en un hilo separado.
    """
    started = time.monotonic()
    result = PollResult()
    client_samples = result.client_samples
    interface_samples = result.interface_samples

    try:
        with router_pool.connect_to(router) as api:
            result.device_names, result.device_macs = read_device_details(api)
            device_names = result.device_names
            # 0. Sesiones PPPoE activas: la IP de un cliente PPPoE la asigna el router en cada
            # sesión, así que se relaciona con el cliente por el nombre de usuario.
            pppoe_users_map = pppoe_users_map or {}
            if router.security_mode in PPP_MODES and pppoe_users_map:
                try:
                    result.ppp_sessions = read_ppp_sessions(api, router, pppoe_users_map)
                except Exception as ep:
                    logger.error(f"Error al consultar sesiones PPPoE en {router.name}: {ep}")

            # 1. Obtener Simple Queues (Tráfico de Clientes), solo en modo 'queue_accounting'.
            # 'traffic_flow' lo reporta el colector NetFlow y 'api' lee las conexiones (paso 1b).
            if router.traffic_accounting == 'queue_accounting':
                try:
                    queues = list(api.path('/queue/simple'))
                    for q in queues:
                        name = q.get("name")
                        target = q.get("target")  # e.g., "192.168.10.15/32"
                        rate_str = q.get("rate", "0/0")  # e.g., "128000/256000"
                        bytes_str = q.get("bytes", "0/0")  # e.g., "12345/67890"
                        disabled = q.get("disabled") == "true" or q.get("disabled") is True

                        if not target or disabled:
                            continue

                        # Extraer dirección IP (ej: de "192.168.10.15/32" -> "192.168.10.15")
                        ip = target.split('/')[0]
                        client_id = static_ips_map.get((router.id, ip))
                        if not client_id and result.ppp_sessions:
                            client_id = result.ppp_sessions.get(ip)
                        if not client_id and name:
                            pppoe_match = _PPPOE_QUEUE_NAME.match(name)
                            if pppoe_match:
                                client_id = pppoe_users_map.get((router.id, pppoe_match.group(1)))
                        if not client_id and ip not in result.device_macs:
                            continue

                        # Parsear tasas (Simple Queues en MikroTik reporta: upload/download)
                        try:
                            tx_rate, rx_rate = map(int, rate_str.split('/'))
                        except ValueError:
                            tx_rate, rx_rate = 0, 0

                        try:
                            tx_bytes, rx_bytes = map(int, bytes_str.split('/'))
                        except ValueError:
                            tx_bytes, rx_bytes = 0, 0

                        client_samples.append({
                            "router_id": router.id,
                            "client_id": client_id,
                            "ip_address": ip,
                            "device_mac": result.device_macs.get(ip),
                            "name": name,
                            "rx_bytes": rx_bytes,
                            "tx_bytes": tx_bytes,
                            "rx_rate": rx_rate,
                            "tx_rate": tx_rate,
                            "timestamp": now,
                        })
                except Exception as eq:
                    result.error = "queues"
                    logger.error(f"Error al consultar colas en {router.name}: {eq}")

            # 1b. Modo 'api': bytes por cliente desde las conexiones del firewall. No requiere
            # colas, NetFlow ni la IP de ISPSETUP en el router.
            if router.traffic_accounting == 'api':
                # La caché DNS solo da nombres a la clasificación de apps: si falla, el tick sigue
                # y las conexiones se clasifican por puerto.
                try:
                    result.dns_map = read_dns_cache(api)
                except Exception as edns:
                    logger.warning(f"No se pudo leer la caché DNS de {router.name}: {edns}")
                try:
                    result.connection_counters = read_connection_counters(
                        api, router, static_ips_map, result.ppp_sessions, result.dns_map,
                        device_names, result.device_macs,
                    )
                except Exception as ec:
                    result.error = "connections"
                    logger.error(f"Error al consultar conexiones en {router.name}: {ec}")

            # 2. Obtener Interfaces (Consumo Global)
            try:
                iface_list = list(api("/interface/print"))
                for iface in iface_list[:20]:  # Máximo 20 interfaces para optimizar
                    name = iface.get("name")
                    running = iface.get("running") == "true" or iface.get("running") is True or iface.get("running") is None
                    disabled = iface.get("disabled") == "true" or iface.get("disabled") is True
                    rx_bytes = int(iface.get("rx-byte", 0) or 0)
                    tx_bytes = int(iface.get("tx-byte", 0) or 0)

                    if disabled or not running:
                        continue

                    interface_samples.append({
                        "router_id": router.id,
                        "interface_name": name,
                        "rx_bytes": rx_bytes,
                        "tx_bytes": tx_bytes,
                        "timestamp": now,
                    })
                # Tasas que calcula el router (monitor-traffic); si falla, quedan los contadores.
                live = collect_monitor_rates(api, [s["interface_name"] for s in interface_samples])
                if live:
                    for s in interface_samples:
                        if s["interface_name"] in live:
                            s["rx_rate_live"], s["tx_rate_live"] = live[s["interface_name"]]
            except Exception as ei:
                result.error = result.error or "interfaces"
                logger.error(f"Error al consultar interfaces en {router.name}: {ei}")

            # Cobertura de clientes: solo fallan si no se pudo leer lo que mide el modo del router.
            result.ok = result.error not in ("queues", "connections")

    except Exception as e:
        logger.error(f"Fallo de conexión al colectar tráfico en router {router.name}: {e}")
        result.ok = False
        result.error = "connect"
        result.client_samples, result.interface_samples = [], []
    finally:
        result.duration_ms = int((time.monotonic() - started) * 1000)

    return result


async def calculate_interface_rates(router_id: uuid.UUID, interface_samples: list[dict], now: datetime, redis_conn) -> list[dict]:
    """
    Calcula la tasa actual en bps para las interfaces basándose en el delta de bytes y tiempo.
    """
    enriched_samples = []
    now_ts = now.timestamp()

    for sample in interface_samples:
        iface_name = sample["interface_name"]
        cache_key = f"router:iface_bytes:{router_id}:{iface_name}"

        # Obtener muestra anterior de Redis
        prev_data_str = await redis_conn.get(cache_key)
        
        rx_rate = 0
        tx_rate = 0

        if prev_data_str:
            try:
                prev_data = json.loads(prev_data_str)
                prev_rx = prev_data["rx_bytes"]
                prev_tx = prev_data["tx_bytes"]
                prev_ts = prev_data["ts"]

                time_diff = now_ts - prev_ts
                if time_diff > 0.1:
                    diff_rx = sample["rx_bytes"] - prev_rx
                    diff_tx = sample["tx_bytes"] - prev_tx

                    # Evitar valores negativos si el contador de la interfaz se reinició
                    if diff_rx >= 0 and diff_tx >= 0:
                        # Convertir a bits por segundo (bps)
                        rx_rate = int((diff_rx * 8) / time_diff)
                        tx_rate = int((diff_tx * 8) / time_diff)
            except Exception as e:
                logger.error(f"Error al calcular velocidad de interfaz {iface_name}: {e}")

        # Guardar muestra actual para la siguiente ejecución
        current_data = {
            "rx_bytes": sample["rx_bytes"],
            "tx_bytes": sample["tx_bytes"],
            "ts": now_ts
        }
        await redis_conn.setex(cache_key, 60, json.dumps(current_data))

        # La tasa del router, si la hay, es la que se muestra; los contadores siguen guardándose.
        if sample.get("rx_rate_live") is not None:
            rx_rate, tx_rate = sample["rx_rate_live"], sample["tx_rate_live"]
        sample["rx_rate"] = rx_rate
        sample["tx_rate"] = tx_rate
        enriched_samples.append(sample)

    return enriched_samples


async def calculate_client_deltas(
    router_id: uuid.UUID,
    client_samples: list[dict],
    now: datetime,
    redis_conn,
) -> list[dict]:
    """Calcula bytes transferidos desde el tick anterior para cada cliente."""
    now_ts = now.timestamp()

    for sample in client_samples:
        identity = sample.get("client_id") or f"ip:{sample.get('ip_address', 'unknown')}"
        cache_key = f"router:client_bytes:{router_id}:{identity}"
        previous_raw = await redis_conn.get(cache_key)
        rx_delta = 0
        tx_delta = 0

        if previous_raw:
            try:
                previous = json.loads(previous_raw)
                # Si el contador disminuye, la cola fue reiniciada o recreada:
                # el contador actual representa lo transferido desde ese reinicio.
                rx_delta = (
                    sample["rx_bytes"] - previous["rx_bytes"]
                    if sample["rx_bytes"] >= previous["rx_bytes"]
                    else sample["rx_bytes"]
                )
                tx_delta = (
                    sample["tx_bytes"] - previous["tx_bytes"]
                    if sample["tx_bytes"] >= previous["tx_bytes"]
                    else sample["tx_bytes"]
                )
            except (KeyError, TypeError, ValueError, json.JSONDecodeError) as exc:
                logger.warning(
                    "No se pudo calcular delta de tráfico para cliente %s: %s",
                    sample["client_id"],
                    exc,
                )

        await redis_conn.setex(
            cache_key,
            86400,
            json.dumps({
                "rx_bytes": sample["rx_bytes"],
                "tx_bytes": sample["tx_bytes"],
                "ts": now_ts,
            }),
        )
        sample["rx_delta_bytes"] = max(0, int(rx_delta))
        sample["tx_delta_bytes"] = max(0, int(tx_delta))

    return client_samples


async def build_tick(router: Router, now: datetime, redis_conn, *, ok: bool, error: str | None,
                     duration_ms: int | None) -> dict:
    """
    Fila del latido de un router. `flow_ok` solo aplica en modo traffic_flow: lo marca el
    colector NetFlow en Redis (`netflow:seen:{router_id}`); si Redis falla queda en NULL.
    """
    flow_ok = None
    if router.traffic_accounting == "traffic_flow":
        try:
            flow_ok = bool(await redis_conn.exists(NETFLOW_SEEN_KEY.format(router_id=router.id)))
        except Exception as exc:
            logger.warning("No se pudo leer el estado NetFlow de %s en Redis: %s", router.name, exc)
    return {
        "timestamp": now,
        "router_id": router.id,
        "ok": ok,
        "flow_ok": flow_ok,
        "duration_ms": duration_ms,
        "error": error,
    }


@celery_app.task(name="app.workers.traffic.poll_traffic")
@single_instance("app.workers.traffic.poll_traffic")
def poll_traffic():
    """
    Tarea Celery periódica ejecutada cada 5 segundos.
    1. Asegura la partición de la base de datos para el mes actual.
    2. Recolecta tráfico en paralelo de todos los routers activos.
    3. Registra las muestras en la base de datos (PostgreSQL particionado).
    4. Publica las métricas en tiempo real a Redis Pub/Sub.
    """
    db = database.SessionLocal()
    now = datetime.now(UTC)

    try:
        # Asegurar partición de este mes
        ensure_partition_exists(db, now)
        ensure_partition_exists(db, now, APP_TABLE)

        # Cargar routers activos. Los de registro "Ninguno" no se sondean: no se abre conexión
        # ni se guardan muestras ni latidos para ellos.
        routers = (
            db.query(Router)
            .filter(Router.active == True, Router.traffic_accounting != "none")
            .all()
        )
        if not routers:
            logger.debug("No hay routers activos para monitorear.")
            return

        logger.info(f"poll_traffic: iniciando recolección para {len(routers)} routers activos")

        # Cargar mapa de IPs estáticas de clientes activos para relacionar muestras
        # Filtramos clientes activos que tengan IP estática
        static_ips = (
            db.query(StaticIP.router_id, StaticIP.ip, StaticIP.client_id)
            .join(Client, StaticIP.client_id == Client.id)
            .filter(Client.active == True)
            .all()
        )
        static_ips_map = {
            (router_id, ip): client_id
            for router_id, ip, client_id in static_ips
        }
        # Nombre visible de cada cliente activo: lo usa el mensaje en vivo cuando la muestra no trae nombre
        # (el modo 'api' mide por conexión y no conoce el nombre).
        client_names = {
            str(client_id): full_name
            for client_id, full_name in db.query(Client.id, Client.full_name).filter(Client.active == True).all()
        }
        pppoe_users_map = {
            (router_id, username): client_id
            for router_id, username, client_id in (
                db.query(PPPoESecret.router_id, PPPoESecret.ppp_username, PPPoESecret.client_id)
                .join(Client, PPPoESecret.client_id == Client.id)
                .filter(Client.active == True)
                .all()
            )
        }

        # Ejecutar recolección en paralelo usando subprocesos/hilos
        async def _run_async_gathering():
            local_redis = new_cache_client()

            try:
                loop = asyncio.get_running_loop()
                tasks = []
                for r in routers:
                    # Correr en un hilo separado de forma no bloqueante
                    task = asyncio.wait_for(
                        loop.run_in_executor(None, sync_poll_router, r, static_ips_map, now, pppoe_users_map),
                        timeout=POLL_TRAFFIC_GATEWAY_TIMEOUT_SECONDS,
                    )
                    tasks.append(task)

                results = await asyncio.gather(*tasks, return_exceptions=True)
                
                db_records = []
                app_records: list[dict] = []
                tick_records = []
                published_clients = 0
                published_interfaces = 0
                
                for r, result in zip(routers, results, strict=False):
                    if isinstance(result, Exception):
                        timed_out = isinstance(result, asyncio.TimeoutError)
                        if timed_out:
                            logger.warning(
                                f"Timeout colectando tráfico en router {r.name} tras {POLL_TRAFFIC_GATEWAY_TIMEOUT_SECONDS}s"
                            )
                        else:
                            logger.error(f"Error colectando tráfico en router {r.name}: {result}")
                        tick_records.append(await build_tick(
                            r, now, local_redis, ok=False, error="timeout" if timed_out else "exception",
                            duration_ms=int(POLL_TRAFFIC_GATEWAY_TIMEOUT_SECONDS * 1000) if timed_out else None,
                        ))
                        continue

                    tick_records.append(await build_tick(
                        r, now, local_redis, ok=result.ok, error=result.error, duration_ms=result.duration_ms,
                    ))
                    if result.ppp_sessions is not None:
                        # El colector NetFlow las usa para atribuir flujos a clientes PPPoE.
                        try:
                            await local_redis.setex(
                                PPP_SESSIONS_KEY.format(router_id=r.id),
                                PPP_SESSIONS_TTL_SECONDS,
                                json.dumps({ip: str(cid) for ip, cid in result.ppp_sessions.items()}),
                            )
                        except Exception as ppp_err:
                            logger.warning(f"No se pudieron guardar las sesiones PPPoE de {r.name}: {ppp_err}")
                    if result.device_macs:
                        try:
                            await local_redis.setex(
                                IP_DEVICE_MACS_KEY.format(router_id=r.id),
                                IP_DEVICE_MACS_TTL_SECONDS,
                                json.dumps(result.device_macs),
                            )
                        except Exception as identity_err:
                            logger.warning(f"No se pudieron guardar las MAC observadas de {r.name}: {identity_err}")
                    if result.device_names:
                        try:
                            await local_redis.setex(
                                IP_DEVICE_NAMES_KEY.format(router_id=r.id),
                                IP_DEVICE_MACS_TTL_SECONDS,
                                json.dumps(result.device_names),
                            )
                        except Exception as name_err:
                            logger.warning(f"No se pudieron guardar los nombres observados de {r.name}: {name_err}")
                    client_samples, interface_samples = result.client_samples, result.interface_samples
                    device_names = result.device_names

                    if r.traffic_accounting == 'api':
                        # Si no se pudieron leer las conexiones, no se toca el estado guardado:
                        # así el siguiente tick no suma de golpe el tráfico de todo el intervalo.
                        if result.error != "connections":
                            client_samples = await calculate_connection_deltas(
                                r.id, result.connection_counters, now, local_redis
                            )
                            classification_summary = summarize_app_classification(result.connection_counters)
                            logger.info(
                                "Diagnóstico de clasificación de apps router %s: %s",
                                r.id,
                                json.dumps(classification_summary, sort_keys=True),
                            )
                            app_rows = aggregate_app_usage(result.connection_counters)
                            await store_app_usage(local_redis, r.id, app_rows, now)
                            for row in app_rows:
                                if row["rx_bytes"] or row["tx_bytes"]:
                                    app_records.append({
                                        "router_id": r.id,
                                        "client_id": uuid.UUID(row["client_id"]) if row["client_id"] else None,
                                        "ip_address": row["ip_address"],
                                        "device_mac": row.get("device_mac"),
                                        "app": row["app"],
                                        "category": row["category"],
                                        "rx_bytes": row["rx_bytes"],
                                        "tx_bytes": row["tx_bytes"],
                                        "timestamp": now,
                                    })
                        else:
                            client_samples = []
                    else:
                        # Convertir los contadores acumulados de las colas en volumen
                        # transferido durante este tick.
                        client_samples = await calculate_client_deltas(
                            r.id, client_samples, now, local_redis
                        )
                    for cs in client_samples:
                        if cs.get("client_id"):
                            if not cs.get("name"):
                                cs["name"] = client_names.get(str(cs["client_id"]))
                        else:
                            ip = cs.get("ip_address")
                            cs["name"] = device_names.get(ip) or ip or "Equipo detectado"
                    published_clients += len(client_samples)

                    # Enriquecer interfaces con tasas bps calculadas
                    enriched_ifaces = await calculate_interface_rates(r.id, interface_samples, now, local_redis)
                    published_interfaces += len(enriched_ifaces)

                    # Guardar en base de datos
                    for cs in client_samples:
                        db_records.append({
                            "router_id": cs["router_id"],
                            "client_id": cs["client_id"],
                            "ip_address": cs.get("ip_address"),
                            "device_mac": cs.get("device_mac"),
                            "interface_name": None,
                            "rx_bytes": cs["rx_bytes"],
                            "tx_bytes": cs["tx_bytes"],
                            "rx_delta_bytes": cs["rx_delta_bytes"],
                            "tx_delta_bytes": cs["tx_delta_bytes"],
                            "rx_rate": cs["rx_rate"],
                            "tx_rate": cs["tx_rate"],
                            "timestamp": now,
                        })

                    for ifs in enriched_ifaces:
                        db_records.append({
                            "router_id": ifs["router_id"],
                            "client_id": None,
                            "ip_address": None,
                            "device_mac": None,
                            "interface_name": ifs["interface_name"],
                            "rx_bytes": ifs["rx_bytes"],
                            "tx_bytes": ifs["tx_bytes"],
                            "rx_delta_bytes": 0,
                            "tx_delta_bytes": 0,
                            "rx_rate": ifs["rx_rate"],
                            "tx_rate": ifs["tx_rate"],
                            "timestamp": now,
                        })

                    # Publicar actualización en vivo a Redis Pub/Sub por router
                    pub_payload = {
                        "router_id": str(r.id),
                        "timestamp": now.isoformat(),
                        "device_names": result.device_names,
                        "clients": [
                            {
                                "client_id": str(cs["client_id"]) if cs["client_id"] else None,
                                "ip_address": cs.get("ip_address"),
                                "device_mac": cs.get("device_mac"),
                                "name": cs["name"],
                                "rx_bytes": cs["rx_bytes"],
                                "tx_bytes": cs["tx_bytes"],
                                "rx_delta_bytes": cs["rx_delta_bytes"],
                                "tx_delta_bytes": cs["tx_delta_bytes"],
                                "rx_rate": cs["rx_rate"],
                                "tx_rate": cs["tx_rate"],
                            }
                            for cs in client_samples
                        ],
                        "interfaces": [
                            {
                                "name": ifs["interface_name"],
                                "rx_bytes": ifs["rx_bytes"],
                                "tx_bytes": ifs["tx_bytes"],
                                "rx_rate": ifs["rx_rate"],
                                "tx_rate": ifs["tx_rate"],
                            }
                            for ifs in enriched_ifaces
                        ],
                    }

                    try:
                        await local_redis.publish(
                            f"router_traffic:{r.id}",
                            json.dumps(pub_payload)
                        )
                    except Exception as publish_err:
                        logger.error(f"Error publicando tráfico en Redis para {r.name}: {publish_err}")

                # Insertar muestras y latidos de una sola vez (misma transacción: o ambos o ninguno)
                if db_records or tick_records or app_records:
                    flush_started = time.monotonic()
                    bulk_insert(db, TrafficSample, db_records)
                    bulk_insert(db, RouterPollTick, tick_records)
                    bulk_insert(db, AppUsageSample, app_records)
                    db.commit()
                    traffic_metrics.record_ingest(
                        redis_sync.get_client("cache"), traffic_metrics.SOURCE_POLL,
                        rows=len(db_records), ticks=len(tick_records),
                        failed_ticks=sum(1 for t in tick_records if not t["ok"]),
                        duration_s=time.monotonic() - flush_started,
                    )
                    logger.info(
                        f"Muestras de tráfico guardadas: {len(db_records)} registros, {len(tick_records)} latidos."
                    )

                logger.info(
                    f"poll_traffic: publicado tick con {published_clients} muestras de clientes y {published_interfaces} de interfaces"
                )
            finally:
                await local_redis.aclose()

        # Correr el ciclo asíncrono
        asyncio.run(_run_async_gathering())

    except Exception as e:
        logger.error(f"Error general en poll_traffic: {e}", exc_info=True)
    finally:
        db.close()


@celery_app.task(name="app.workers.traffic.ensure_traffic_partitions")
@single_instance("app.workers.traffic.ensure_traffic_partitions")
def ensure_traffic_partitions():
    """
    Tarea diaria: crea el mes actual y los siguientes de traffic_samples y lb_interface_samples,
    para que el camino de escritura no tenga que hacer DDL. Los errores se registran (nivel
    ERROR) y la tarea se reintenta al día siguiente; el camino caliente cubre el mes en curso.
    """
    db = database.SessionLocal()
    try:
        created = ensure_partitions_ahead(db, datetime.now(UTC))
        logger.info("Particiones verificadas: %s", created)
    finally:
        db.close()


@celery_app.task(name="app.workers.traffic.rollup_traffic")
@single_instance("app.workers.traffic.rollup_traffic")
def rollup_traffic():
    """
    Cada 5 min: calcula los agregados de tráfico (5 min y 1 h) que falten. Idempotente y
    reanudable: si se agota el presupuesto de tiempo (primer backfill grande), la siguiente
    pasada continúa desde la marca de agua.
    """
    db = database.SessionLocal()
    try:
        report = run_rollup(db, budget_seconds=ROLLUP_BUDGET_SECONDS)
        logger.info(
            "Rollup de tráfico: %s ventanas de 5 min, %s de 1 h (marcas %s / %s)%s",
            report.windows_5m, report.windows_1h, report.watermark_5m, report.watermark_1h,
            " — interrumpido por tiempo" if report.timed_out else "",
        )
    except Exception:
        db.rollback()
        logger.error("Error calculando los agregados de tráfico", exc_info=True)
        raise
    finally:
        db.close()


@celery_app.task(name="app.workers.traffic.purge_traffic_data")
@single_instance("app.workers.traffic.purge_traffic_data")
def purge_traffic_data():
    """
    Tarea diaria: elimina particiones mensuales de crudo vencidas (solo con los agregados al
    día y la lectura desde agregados activa) y borra agregados vencidos. Ver
    app/services/traffic_retention.py.
    """
    db = database.SessionLocal()
    try:
        report = run_retention(db)
        logger.info(
            "Retención de tráfico: particiones eliminadas=%s, omitidas=%s, agregados borrados=%s %s",
            report.dropped_partitions, report.skipped, report.deleted_rollup_rows, report.notes,
        )
    finally:
        db.close()
