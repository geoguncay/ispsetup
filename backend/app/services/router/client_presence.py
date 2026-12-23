"""
Presencia de clientes vista desde su router MikroTik (fase 1 del monitoreo de clientes).

No requiere configurar nada en el equipo del cliente. En cada ronda, por router:
  - `/ppp/active`              → clientes PPPoE conectados, su IP y su MAC (caller-id).
  - `/ip/arp/print`            → clientes de IP estática vistos en la LAN y su MAC.
  - `/ip/dhcp-server/lease`    → MAC de respaldo si el cliente toma la IP por DHCP.
  - `/ping`                    → latencia y pérdida; además detecta en línea a los clientes
                                  enrutados (detrás de una antena en modo router no hay ARP).

El ping es lo único caro (cada IP caída espera su timeout), así que se reparte: en cada ronda se
pinguea por orden de antigüedad del último ping hasta agotar un presupuesto de tiempo por router.
"""
import logging
import re
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy.orm import Session

from app.models.client_status import ClientStatus
from app.models.router import Router
from app.services.router.router_pool import router_pool

logger = logging.getLogger(__name__)

# Paquetes por cliente y separación entre ellos (RouterOS acepta "200ms").
# 5 paquetes permiten estimar el jitter; a 100 ms un cliente que responde tarda ~0,5 s.
PING_COUNT = 5
PING_INTERVAL = "100ms"
# Segundos de ping por router y ronda; el resto de clientes se pinguea en las siguientes.
PING_BUDGET_SECONDS = 30
# Un cliente de IP estática que no aparece en ARP ni respondió al ping en esta ronda sigue
# "en línea" mientras se le haya visto dentro de este margen (evita parpadeos entre rondas).
ONLINE_GRACE = timedelta(minutes=3)
# Estados de `/ip/arp` (RouterOS 7) que confirman que el vecino respondió hace poco.
ARP_ALIVE_STATUSES = {"reachable", "delay", "probe"}

_MAC = re.compile(r"^[0-9A-F]{2}(:[0-9A-F]{2}){5}$")
_RTT_PART = re.compile(r"(\d+(?:\.\d+)?)(us|ms|s)")


@dataclass
class Target:
    """Un cliente a observar en un router."""
    client_id: uuid.UUID
    ip: str | None = None                 # IP estática registrada
    ppp_username: str | None = None
    expected_mac: str | None = None       # MAC registrada en la IP estática
    last_ping_at: datetime | None = None
    suspended: bool = False               # cliente suspendido (para el historial; se observa igual)


@dataclass
class Observation:
    """Lo que se vio de un cliente en esta ronda. online=None: sin dato concluyente."""
    online: bool | None = None
    source: str | None = None
    ip: str | None = None
    mac: str | None = None
    pinged: bool = False
    latency_ms: float | None = None
    packet_loss: int | None = None
    jitter_ms: float | None = None


@dataclass
class _Tables:
    ppp: dict[str, tuple[str | None, str | None]] | None = None   # usuario -> (ip, mac); None = no se pudo leer
    arp: dict[str, tuple[str | None, bool]] = field(default_factory=dict)  # ip -> (mac, vivo)
    leases: dict[str, str] = field(default_factory=dict)          # ip -> mac


def normalize_mac(value: Any) -> str | None:
    if not value:
        return None
    mac = str(value).strip().upper().replace("-", ":")
    return mac if _MAC.match(mac) else None


def parse_rtt(value: Any) -> float | None:
    """Convierte un tiempo de RouterOS ("1ms234us", "534us", "12ms", "1s5ms") a milisegundos."""
    if value is None or value == "":
        return None
    text = str(value).strip()
    try:
        return float(text)  # ya en ms
    except ValueError:
        pass
    parts = _RTT_PART.findall(text)
    if not parts:
        return None
    factor = {"us": 0.001, "ms": 1.0, "s": 1000.0}
    return round(sum(float(n) * factor[unit] for n, unit in parts), 3)


def _truthy(value: Any) -> bool:
    return value is True or str(value).lower() in ("true", "yes")


def read_ppp(api) -> dict[str, tuple[str | None, str | None]]:
    sessions = {}
    for row in api("/ppp/active/print"):
        name = row.get("name")
        if name:
            sessions[name] = (row.get("address"), normalize_mac(row.get("caller-id")))
    return sessions


def read_arp(api) -> dict[str, tuple[str | None, bool]]:
    entries = {}
    for row in api("/ip/arp/print"):
        ip = row.get("address")
        if not ip or _truthy(row.get("disabled")) or _truthy(row.get("invalid")):
            continue
        dynamic = _truthy(row.get("dynamic"))
        status = row.get("status")
        if status:  # RouterOS 7
            alive = status in ARP_ALIVE_STATUSES
        else:       # RouterOS 6: una entrada dinámica completa es un vecino que respondió
            alive = dynamic and _truthy(row.get("complete"))
        # Una entrada estática es configuración, no una MAC observada.
        entries[ip] = (normalize_mac(row.get("mac-address")) if dynamic else None, alive)
    return entries


def read_leases(api) -> dict[str, str]:
    leases = {}
    for row in api("/ip/dhcp-server/lease/print"):
        ip = row.get("active-address") or row.get("address")
        mac = normalize_mac(row.get("active-mac-address") or row.get("mac-address"))
        if ip and mac and row.get("status") == "bound":
            leases[ip] = mac
    return leases


def jitter(times: list[float]) -> float | None:
    """Promedio de la diferencia absoluta entre RTT consecutivos (simplificación de RFC 3550)."""
    if len(times) < 2:
        return None
    return round(sum(abs(b - a) for a, b in zip(times, times[1:], strict=False)) / (len(times) - 1), 3)


def ping(api, ip: str) -> tuple[float | None, int, float | None]:
    """(latencia media en ms o None, % de pérdida, jitter en ms o None) de `PING_COUNT` paquetes."""
    rows = list(api("/ping", address=ip, count=str(PING_COUNT), interval=PING_INTERVAL))
    times = [parse_rtt(r.get("time")) for r in rows if r.get("time")]
    times = [t for t in times if t is not None]
    summary = next((r for r in reversed(rows) if r.get("packet-loss") is not None), None)
    if summary is not None:
        loss = int(summary.get("packet-loss") or 0)
        latency = parse_rtt(summary.get("avg-rtt")) if loss < 100 else None
        return latency, loss, jitter(times)
    # Sin fila de resumen: contar las respuestas con tiempo.
    loss = 100 - int(100 * len(times) / PING_COUNT) if PING_COUNT else 100
    return (round(sum(times) / len(times), 3) if times else None), max(loss, 0), jitter(times)


def _read_tables(api, need_ppp: bool, router_name: str) -> _Tables:
    tables = _Tables()
    if need_ppp:
        try:
            tables.ppp = read_ppp(api)
        except Exception as exc:
            logger.warning("Presencia: no se pudo leer /ppp/active en %s: %s", router_name, exc)
    for attr, reader in (("arp", read_arp), ("leases", read_leases)):
        try:
            setattr(tables, attr, reader(api))
        except Exception as exc:  # equipos sin DHCP server, por ejemplo
            logger.debug("Presencia: sin %s en %s: %s", attr, router_name, exc)
    return tables


def observe(api, targets: list[Target], router_name: str = "", *,
            budget_seconds: float = PING_BUDGET_SECONDS,
            clock: Callable[[], float] = time.monotonic) -> dict[uuid.UUID, Observation]:
    """Observa a los clientes de un router con una sesión de API ya abierta."""
    tables = _read_tables(api, any(t.ppp_username for t in targets), router_name)
    observations: dict[uuid.UUID, Observation] = {}
    ping_ips: dict[uuid.UUID, str] = {}

    for t in targets:
        obs = Observation()
        if t.ppp_username:
            if tables.ppp is not None:
                session = tables.ppp.get(t.ppp_username)
                if session:
                    obs.online, obs.source = True, "ppp"
                    obs.ip, obs.mac = session
                else:
                    obs.online = False  # /ppp/active es definitivo
        elif t.ip:
            obs.ip = t.ip
            mac, alive = tables.arp.get(t.ip, (None, False))
            obs.mac = mac or tables.leases.get(t.ip)
            if alive:
                obs.online, obs.source = True, "arp"
        if obs.ip and obs.online is not False:
            ping_ips[t.client_id] = obs.ip
        observations[t.client_id] = obs

    # Ping: primero los que llevan más tiempo sin pinguear (o nunca).
    order = sorted((t for t in targets if t.client_id in ping_ips),
                   key=lambda t: (t.last_ping_at is not None, t.last_ping_at or datetime.min))
    deadline = clock() + budget_seconds
    for t in order:
        if clock() >= deadline:
            break
        obs = observations[t.client_id]
        try:
            obs.latency_ms, obs.packet_loss, obs.jitter_ms = ping(api, ping_ips[t.client_id])
        except Exception as exc:
            if "not enough permissions" in str(exc):
                # El grupo del usuario de la API no tiene la política "test": ningún ping va a funcionar.
                logger.warning("Presencia: el usuario de la API de %s no tiene permiso de ping "
                               "(agregar la política 'test' a su grupo en /user/group)", router_name)
                break
            logger.debug("Presencia: ping a %s falló en %s: %s", ping_ips[t.client_id], router_name, exc)
            continue
        obs.pinged = True
        if obs.packet_loss < 100 and obs.online is None:
            obs.online, obs.source = True, "ping"
    return observations


def collect(router: Router, targets: list[Target]) -> dict[uuid.UUID, Observation] | None:
    """Observaciones de un router, o None si no responde (el health check ya informa la caída)."""
    if not targets:
        return {}
    try:
        with router_pool.connect_to(router) as api:
            return observe(api, targets, router.name)
    except Exception as exc:
        logger.debug("Presencia: sin datos de %s: %s", router.name, exc)
        return None


def apply(db: Session, router_id: uuid.UUID, targets: list[Target],
          observations: dict[uuid.UUID, Observation],
          existing: dict[uuid.UUID, ClientStatus], now: datetime) -> None:
    """Vuelca las observaciones de una ronda en `client_statuses` (sin commit); agrega a `existing` las filas nuevas."""
    expected = {t.client_id: normalize_mac(t.expected_mac) for t in targets}
    for client_id, obs in observations.items():
        status = existing.get(client_id)
        if status is None:
            status = ClientStatus(client_id=client_id, online=False, mac_mismatch=False, checked_at=now)
            db.add(status)
            existing[client_id] = status  # el historial de la ronda (client_history) la necesita
        was_online = bool(status.online) and status.offline_since is None and status.last_seen_at is not None
        status.router_id = router_id

        if obs.online:
            status.last_seen_at = now
            status.source = obs.source
        if obs.ip:
            status.ip_detected = obs.ip
        if obs.mac:
            status.mac_detected = obs.mac
            status.mac_mismatch = bool(expected.get(client_id)) and expected[client_id] != obs.mac
        if obs.pinged:
            status.last_ping_at = now
            status.latency_ms = obs.latency_ms
            status.packet_loss = obs.packet_loss
            status.jitter_ms = obs.jitter_ms

        if obs.online is not None:
            online = obs.online
        else:
            online = status.last_seen_at is not None and now - _aware(status.last_seen_at, now) <= ONLINE_GRACE

        if online:
            status.offline_since = None
        elif was_online or status.offline_since is None:
            status.offline_since = now
        status.online = online
        status.checked_at = now


def _aware(value: datetime, reference: datetime) -> datetime:
    """SQLite devuelve fechas sin zona; se asume la de `reference` (UTC en la app)."""
    return value.replace(tzinfo=reference.tzinfo) if value.tzinfo is None and reference.tzinfo else value
