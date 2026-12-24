"""
Colector NetFlow v9 para el modo de Router "Traffic Flow".

Proceso standalone (no tarea Celery): mantiene un socket UDP abierto,
decodifica los paquetes con `app.services.netflow.parser` y alimenta
`traffic_samples` / el canal Redis `router_traffic:{router_id}` con el
mismo formato que ya produce `app.workers.traffic.poll_traffic`, para que
los endpoints de historial y el WebSocket en vivo (`app/api/traffic_api.py`)
sigan funcionando sin cambios.

Solo procesa paquetes de routers activos con `traffic_accounting ==
'traffic_flow'`, identificados por la IP origen del paquete UDP contra
`Router.ip`.
"""
import asyncio
import json
import logging
import signal
import time
import uuid
from datetime import UTC, datetime
from pathlib import Path

from app.core import database
from app.core.config import settings
from app.core.logging_config import configure_logging
from app.core.redis import new_cache_client
from app.models.client import Client
from app.models.pppoe_secret import PPPoESecret
from app.models.router import Router
from app.models.static_ip import StaticIP
from app.models.traffic_sample import TrafficSample
from app.services import traffic_metrics
from app.services.bulk_insert import bulk_insert
from app.services.netflow.keys import (
    IP_DEVICE_MACS_KEY,
    IP_DEVICE_NAMES_KEY,
    NETFLOW_SEEN_KEY,
    NETFLOW_SEEN_TTL_SECONDS,
    PPP_SESSIONS_KEY,
)
from app.services.netflow.parser import TemplateFields, TemplateKey, parse_packet
from app.services.partitions import ensure_partition_exists

logger = logging.getLogger(__name__)


RouterMap = dict[str, uuid.UUID]  # router.ip -> router_id
ClientMap = dict[tuple[uuid.UUID, str], uuid.UUID]  # (router_id, client_ip) -> client_id
ClientNames = dict[uuid.UUID, str]  # client_id -> nombre para mostrar


def load_mappings() -> tuple[RouterMap, ClientMap, ClientNames]:
    """Carga desde Postgres los routers en modo Traffic Flow y sus clientes
    con IP estática activa. Se re-ejecuta periódicamente; nunca lanza."""
    db = database.SessionLocal()
    try:
        routers = (
            db.query(Router.id, Router.ip)
            .filter(Router.active == True, Router.traffic_accounting == "traffic_flow")
            .all()
        )
        router_map: RouterMap = {ip: router_id for router_id, ip in routers}

        client_map: ClientMap = {}
        client_names: ClientNames = {}
        router_ids = list(router_map.values())
        if router_ids:
            rows = (
                db.query(StaticIP.router_id, StaticIP.ip, StaticIP.client_id, Client.full_name)
                .join(Client, StaticIP.client_id == Client.id)
                .filter(StaticIP.router_id.in_(router_ids), Client.active == True)
                .all()
            )
            for router_id, ip, client_id, full_name in rows:
                client_map[(router_id, ip)] = client_id
                client_names[client_id] = full_name

            # Clientes PPPoE: su IP no está en la base (la asigna el router por sesión; el
            # sondeo la publica en Redis). Aquí solo se cargan sus nombres para mostrar.
            for client_id, full_name in (
                db.query(PPPoESecret.client_id, Client.full_name)
                .join(Client, PPPoESecret.client_id == Client.id)
                .filter(PPPoESecret.router_id.in_(router_ids), Client.active == True)
                .all()
            ):
                client_names[client_id] = full_name

        return router_map, client_map, client_names
    except Exception:
        logger.error("No se pudieron cargar los mapeos de routers/clientes para NetFlow", exc_info=True)
        return {}, {}, {}
    finally:
        db.close()


class NetflowCollectorProtocol(asyncio.DatagramProtocol):
    """Recibe los datagramas NetFlow v9 y acumula bytes por (router, cliente)
    hasta el próximo flush periódico."""

    def __init__(self) -> None:
        self.templates: dict[TemplateKey, TemplateFields] = {}
        self.router_map: RouterMap = {}
        self.client_map: ClientMap = {}
        # (router_id, ip_de_sesión) -> client_id de los clientes PPPoE conectados ahora mismo.
        self.ppp_map: ClientMap = {}
        self.device_macs: dict[tuple[uuid.UUID, str], str] = {}
        self.device_names: dict[tuple[uuid.UUID, str], str] = {}
        self.accumulator: dict[tuple[uuid.UUID, object], dict[str, int]] = {}
        self.accumulator_ips: dict[tuple[uuid.UUID, object], str] = {}
        # Routers de los que llegó algún datagrama desde el último volcado (latido de NetFlow).
        self.seen_routers: set[uuid.UUID] = set()
        self._unknown_exporters: set[str] = set()

    def connection_made(self, transport: asyncio.BaseTransport) -> None:
        self.transport = transport

    def datagram_received(self, data: bytes, addr: tuple[str, int]) -> None:
        exporter_ip = addr[0]
        router_id = self.router_map.get(exporter_ip)
        if router_id is None:
            # No es (o ya no es) un Router activo en modo Traffic Flow. Se avisa una vez por
            # origen: tras un NAT (p. ej. Docker Desktop) la IP de origen no coincide con la del router.
            if exporter_ip not in self._unknown_exporters:
                self._unknown_exporters.add(exporter_ip)
                logger.warning(
                    "NetFlow: datagramas descartados desde %s, que no corresponde a ningún router en modo Traffic Flow (%s).",
                    exporter_ip, ", ".join(sorted(self.router_map)) or "ninguno",
                )
            return
        self.seen_routers.add(router_id)

        for record in parse_packet(data, exporter_ip, self.templates):
            if record.src_addr:
                client_id = self._client_for(router_id, record.src_addr)
                if client_id or (router_id, record.src_addr) in self.device_macs:
                    self._accumulate(router_id, record.src_addr, client_id, tx=record.in_bytes)
            if record.dst_addr:
                client_id = self._client_for(router_id, record.dst_addr)
                if client_id or (router_id, record.dst_addr) in self.device_macs:
                    self._accumulate(router_id, record.dst_addr, client_id, rx=record.in_bytes)

    def _client_for(self, router_id: uuid.UUID, addr: str) -> uuid.UUID | None:
        key = (router_id, addr)
        return self.client_map.get(key) or self.ppp_map.get(key)

    def _accumulate(self, router_id: uuid.UUID, ip_address: str, client_id: uuid.UUID | None = None,
                    rx: int = 0, tx: int = 0) -> None:
        key = (router_id, client_id if client_id else ip_address)
        self.accumulator_ips[key] = ip_address
        bucket = self.accumulator.setdefault(key, {"rx": 0, "tx": 0})
        bucket["rx"] += rx
        bucket["tx"] += tx

    def error_received(self, exc: Exception) -> None:
        logger.warning("Error de socket UDP en el colector NetFlow: %s", exc)


async def _mapping_refresh_loop(protocol: NetflowCollectorProtocol, client_names: ClientNames) -> None:
    while True:
        router_map, client_map, names = await asyncio.to_thread(load_mappings)
        protocol.router_map = router_map
        protocol.client_map = client_map
        client_names.clear()
        client_names.update(names)
        await asyncio.sleep(settings.NETFLOW_MAPPING_REFRESH_SECONDS)


async def load_ppp_sessions(redis_conn, router_ids) -> ClientMap:
    """Lee de Redis las sesiones PPPoE activas que publica el sondeo. Nunca lanza."""
    sessions: ClientMap = {}
    for router_id in router_ids:
        try:
            raw = await redis_conn.get(PPP_SESSIONS_KEY.format(router_id=router_id))
            if not raw:
                continue
            for ip, client_id in json.loads(raw).items():
                sessions[(router_id, ip)] = uuid.UUID(client_id)
        except Exception:
            logger.warning("No se pudieron leer las sesiones PPPoE del router %s", router_id, exc_info=True)
    return sessions


async def _ppp_refresh_loop(protocol: NetflowCollectorProtocol, redis_conn) -> None:
    # La IP de un cliente PPPoE cambia con cada sesión: se refresca a la cadencia del sondeo.
    while True:
        protocol.ppp_map = await load_ppp_sessions(redis_conn, list(protocol.router_map.values()))
        device_macs: dict[tuple[uuid.UUID, str], str] = {}
        device_names: dict[tuple[uuid.UUID, str], str] = {}
        for router_id in protocol.router_map.values():
            try:
                raw = await redis_conn.get(IP_DEVICE_MACS_KEY.format(router_id=router_id))
                if not raw:
                    continue
                for ip, mac in json.loads(raw).items():
                    if mac:
                        device_macs[(router_id, ip)] = str(mac)
            except Exception:
                logger.debug("No se pudieron leer las MAC observadas de %s", router_id, exc_info=True)
            try:
                raw_names = await redis_conn.get(IP_DEVICE_NAMES_KEY.format(router_id=router_id))
                if raw_names:
                    for ip, name in json.loads(raw_names).items():
                        if name:
                            device_names[(router_id, ip)] = str(name)
            except Exception:
                logger.debug("No se pudieron leer los nombres observados de %s", router_id, exc_info=True)
        protocol.device_macs = device_macs
        protocol.device_names = device_names
        await asyncio.sleep(5)


async def _flush(protocol: NetflowCollectorProtocol, redis_conn, client_names: ClientNames, interval: int) -> None:
    # Latido: el router exportó datagramas en este intervalo (aunque no hayan movido bytes
    # de clientes). Se marca antes de salir por "sin datos" para no crear falsos huecos.
    seen, protocol.seen_routers = protocol.seen_routers, set()
    for router_id in seen:
        try:
            await redis_conn.setex(NETFLOW_SEEN_KEY.format(router_id=router_id), NETFLOW_SEEN_TTL_SECONDS, "1")
        except Exception:
            logger.warning("No se pudo marcar NetFlow activo para router %s", router_id, exc_info=True)

    if not protocol.accumulator:
        return
    snapshot, protocol.accumulator = protocol.accumulator, {}

    now = datetime.now(UTC)
    db = database.SessionLocal()
    try:
        ensure_partition_exists(db, now)

        db_records: list[dict] = []
        by_router: dict[uuid.UUID, list[dict]] = {}

        for (router_id, identity), deltas in snapshot.items():
            identity_str = str(identity)
            ip_address = protocol.accumulator_ips.pop((router_id, identity), None)
            client_id = None
            if identity_str.startswith("ip:"):
                ip_address = ip_address or identity_str[3:]
            else:
                try:
                    client_id = uuid.UUID(identity_str)
                except (ValueError, AttributeError):
                    ip_address = ip_address or identity_str
                if ip_address is None and client_id:
                    ip_address = next((ip for (rid, ip), cid in {**protocol.client_map, **protocol.ppp_map}.items()
                                       if rid == router_id and cid == client_id), None)
            if client_id is None and ip_address:
                client_id = protocol.client_map.get((router_id, ip_address)) or protocol.ppp_map.get((router_id, ip_address))
            rx_delta = max(0, deltas["rx"])
            tx_delta = max(0, deltas["tx"])
            if rx_delta <= 0 and tx_delta <= 0:
                continue

            identity = client_id or f"ip:{ip_address}"
            cache_key = f"netflow:client_bytes:{router_id}:{identity}"
            prev_rx, prev_tx = 0, 0
            prev_raw = await redis_conn.get(cache_key)
            if prev_raw:
                try:
                    prev = json.loads(prev_raw)
                    prev_rx = int(prev.get("rx_bytes", 0))
                    prev_tx = int(prev.get("tx_bytes", 0))
                except (ValueError, TypeError, json.JSONDecodeError):
                    logger.warning("Contador NetFlow corrupto en Redis para %s, reiniciando", cache_key)

            rx_bytes = prev_rx + rx_delta
            tx_bytes = prev_tx + tx_delta
            await redis_conn.setex(cache_key, 86400, json.dumps({"rx_bytes": rx_bytes, "tx_bytes": tx_bytes}))

            rx_rate = int((rx_delta * 8) / interval)
            tx_rate = int((tx_delta * 8) / interval)

            db_records.append({
                "router_id": router_id,
                "client_id": client_id,
                "ip_address": ip_address,
                "device_mac": protocol.device_macs.get((router_id, ip_address)),
                "interface_name": None,
                "rx_bytes": rx_bytes,
                "tx_bytes": tx_bytes,
                "rx_delta_bytes": rx_delta,
                "tx_delta_bytes": tx_delta,
                "rx_rate": rx_rate,
                "tx_rate": tx_rate,
                "timestamp": now,
            })

            payload_row = {
                "client_id": str(client_id) if client_id else None,
                "name": (client_names.get(client_id, "") if client_id else
                         protocol.device_names.get((router_id, ip_address), ip_address or "Equipo detectado")),
                "rx_bytes": rx_bytes,
                "tx_bytes": tx_bytes,
                "rx_delta_bytes": rx_delta,
                "tx_delta_bytes": tx_delta,
                "rx_rate": rx_rate,
                "tx_rate": tx_rate,
            }
            if ip_address:
                payload_row["ip_address"] = ip_address
                payload_row["device_mac"] = protocol.device_macs.get((router_id, ip_address))
            by_router.setdefault(router_id, []).append(payload_row)

        if db_records:
            flush_started = time.monotonic()
            bulk_insert(db, TrafficSample, db_records)
            db.commit()
            await traffic_metrics.arecord_ingest(
                redis_conn, traffic_metrics.SOURCE_NETFLOW, rows=len(db_records),
                duration_s=time.monotonic() - flush_started,
            )
            logger.info("NetFlow: %s muestras de tráfico guardadas.", len(db_records))

        for router_id, clients in by_router.items():
            payload = {
                "router_id": str(router_id),
                "timestamp": now.isoformat(),
                "clients": clients,
                "interfaces": [],
            }
            try:
                await redis_conn.publish(f"router_traffic:{router_id}", json.dumps(payload))
            except Exception:
                logger.error("Error publicando tráfico NetFlow en Redis para router %s", router_id, exc_info=True)
    except Exception:
        db.rollback()
        logger.error("Error al volcar muestras NetFlow", exc_info=True)
    finally:
        db.close()


def _touch_heartbeat() -> None:
    """Marca de vida para el healthcheck del contenedor (el UDP puede estar legítimamente en silencio)."""
    try:
        Path(settings.HEARTBEAT_FILE).touch()
    except OSError:
        logger.warning("No se pudo escribir el heartbeat en %s", settings.HEARTBEAT_FILE)


async def _flush_loop(protocol: NetflowCollectorProtocol, redis_conn, client_names: ClientNames) -> None:
    interval = settings.NETFLOW_FLUSH_INTERVAL_SECONDS
    while True:
        await asyncio.sleep(interval)
        await _flush(protocol, redis_conn, client_names, interval)
        _touch_heartbeat()


async def run() -> None:
    redis_conn = new_cache_client()
    protocol = NetflowCollectorProtocol()
    client_names: ClientNames = {}

    # Cargar los mapeos una vez antes de empezar a recibir, para no descartar
    # los primeros paquetes mientras arranca el refresh loop.
    protocol.router_map, protocol.client_map, initial_names = await asyncio.to_thread(load_mappings)
    client_names.update(initial_names)

    loop = asyncio.get_running_loop()
    transport, _ = await loop.create_datagram_endpoint(
        lambda: protocol,
        local_addr=(settings.NETFLOW_COLLECTOR_HOST, settings.TRAFFIC_FLOW_PORT),
    )
    logger.info(
        "Colector NetFlow v9 escuchando en %s:%s",
        settings.NETFLOW_COLLECTOR_HOST, settings.TRAFFIC_FLOW_PORT,
    )

    stop_event = asyncio.Event()
    for sig in (signal.SIGTERM, signal.SIGINT):
        loop.add_signal_handler(sig, stop_event.set)

    refresh_task = asyncio.create_task(_mapping_refresh_loop(protocol, client_names))
    flush_task = asyncio.create_task(_flush_loop(protocol, redis_conn, client_names))
    ppp_task = asyncio.create_task(_ppp_refresh_loop(protocol, redis_conn))

    try:
        await stop_event.wait()
    finally:
        refresh_task.cancel()
        flush_task.cancel()
        ppp_task.cancel()
        transport.close()
        await redis_conn.aclose()
        logger.info("Colector NetFlow detenido.")


def main() -> None:
    configure_logging("collector")
    asyncio.run(run())


if __name__ == "__main__":
    main()
