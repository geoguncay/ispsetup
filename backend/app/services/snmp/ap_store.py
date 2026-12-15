"""
Resolución de objetivos SNMP de APs y persistencia de estado, muestras y caídas.
"""
from __future__ import annotations

import asyncio
import logging
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from sqlalchemy import desc, func
from sqlalchemy.orm import Session

from app.core.security import decrypt_secret
from app.models.ap_monitoring import (
    AP_SNMP_RETENTION_DAYS,
    AccessPointOutage,
    AccessPointSnmpSample,
    AccessPointSnmpStatus,
)
from app.models.map_topology import MapAccessPoint
from app.models.system_settings import SystemSettings
from app.services.audit_service import AuditAction, log_event
from app.services.snmp.ap import ApReading, ApSnmpClient, tcp_probe
from app.services.snmp.store import DUE_SLACK

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class ApPollTarget:
    ap_id: uuid.UUID
    name: str
    ip: str
    community: str | None
    port: int
    timeout: int
    probe_port: int


def is_aps_module_enabled(db: Session) -> bool:
    cfg = db.query(SystemSettings).first()
    return bool(cfg and cfg.devices_aps_enabled)


def last_ap_round_at(db: Session) -> datetime | None:
    return db.query(func.max(AccessPointSnmpStatus.checked_at)).scalar()


def is_ap_round_due(last: datetime | None, interval_minutes: int, now: datetime) -> bool:
    if last is None:
        return True
    if last.tzinfo is None:
        last = last.replace(tzinfo=now.tzinfo)
    return now - last >= timedelta(minutes=interval_minutes) - DUE_SLACK


def resolve_ap_target(ap: MapAccessPoint, cfg: SystemSettings | None) -> ApPollTarget | None:
    """Resuelve los parámetros efectivos de sondeo de un AP (override propio o config SNMP global)."""
    if not ap.ip:
        return None
    community: str | None = None
    if ap.snmp_community_encrypted:
        community = decrypt_secret(ap.snmp_community_encrypted)
    elif cfg and cfg.snmp_community_encrypted:
        community = decrypt_secret(cfg.snmp_community_encrypted)
    port = ap.snmp_port or (cfg.snmp_port if cfg and cfg.snmp_port else 161)
    timeout = cfg.snmp_timeout_seconds if cfg and cfg.snmp_timeout_seconds else 2
    probe_port = ap.web_port or (443 if ap.web_https else 80)
    return ApPollTarget(
        ap_id=ap.id,
        name=ap.name,
        ip=ap.ip,
        community=community,
        port=port,
        timeout=timeout,
        probe_port=probe_port,
    )


def load_ap_targets(db: Session) -> tuple[list[ApPollTarget], int]:
    """Objetivos activos con IP y monitoreo habilitado + intervalo efectivo en minutos."""
    cfg = db.query(SystemSettings).first()
    interval = (cfg.snmp_interval_minutes if cfg and cfg.snmp_interval_minutes else 5)
    aps = (
        db.query(MapAccessPoint)
        .filter(
            MapAccessPoint.active.is_(True),
            MapAccessPoint.snmp_enabled.is_(True),
            MapAccessPoint.ip.isnot(None),
        )
        .order_by(MapAccessPoint.name)
        .all()
    )
    targets = [t for ap in aps if (t := resolve_ap_target(ap, cfg)) is not None]
    return targets, interval


async def poll_targets_async(targets: list[ApPollTarget], concurrency: int = 16) -> dict[uuid.UUID, ApReading]:
    """Sondea múltiples APs en paralelo (agrupando clientes SNMP por (community, port, timeout))."""
    if not targets:
        return {}
    semaphore = asyncio.Semaphore(concurrency)
    clients: dict[tuple[str, int, int], ApSnmpClient] = {}

    def get_client(t: ApPollTarget) -> ApSnmpClient:
        key = (t.community or "", t.port, t.timeout)
        if key not in clients:
            clients[key] = ApSnmpClient(t.community or "", port=t.port, timeout=t.timeout)
        return clients[key]

    async def one(t: ApPollTarget) -> tuple[uuid.UUID, ApReading]:
        async with semaphore:
            if not t.community:
                # Sin community configurada: al menos probamos conectividad TCP para no dejarlo ciego.
                ok = await tcp_probe(t.ip, t.probe_port)
                if ok:
                    return t.ap_id, ApReading(
                        reachable=False,
                        status="degraded",
                        error="Falta configurar community SNMP (global en Ajustes → Integraciones o en este AP)",
                    )
                return t.ap_id, ApReading(
                    reachable=False,
                    status="offline",
                    error="Sin community SNMP y sin respuesta en puerto de gestión",
                )
            client = get_client(t)
            limit = max(30, t.timeout * 20)
            try:
                reading = await asyncio.wait_for(client.read_ap(t.ip, probe_port=t.probe_port), limit)
                return t.ap_id, reading
            except TimeoutError:
                if t.probe_port and await tcp_probe(t.ip, t.probe_port):
                    return t.ap_id, ApReading(
                        reachable=False,
                        status="degraded",
                        error="Responde por red pero el sondeo SNMP excedió el tiempo límite",
                    )
                return t.ap_id, ApReading(reachable=False, status="offline", error="Tiempo de espera SNMP agotado")

    try:
        pairs = await asyncio.gather(*(one(t) for t in targets))
        return dict(pairs)
    finally:
        for client in clients.values():
            client.close()


def _compute_bps(prev_octets: int | None, curr_octets: int | None, prev_ts: datetime | None, now: datetime) -> float | None:
    if prev_octets is None or curr_octets is None or prev_ts is None:
        return None
    if prev_ts.tzinfo is None:
        prev_ts = prev_ts.replace(tzinfo=now.tzinfo or UTC)
    elapsed = (now - prev_ts).total_seconds()
    if elapsed <= 0 or elapsed > 3600:
        return None
    delta = curr_octets - prev_octets
    if delta < 0:
        return None  # reinicio del contador o wrap de 32 bits ignorado para evitar picos falsos
    return round((delta * 8.0) / elapsed, 1)


def apply_ap_readings(
    db: Session,
    readings: dict[uuid.UUID, ApReading],
    now: datetime,
    *,
    prune_untracked: bool = False,
) -> list[tuple[uuid.UUID, str, str | None]]:
    """Persiste el estado, muestras y transiciones de caída de los APs (sin commit).

    Devuelve una lista de transiciones `[(ap_id, new_status, error)]` para auditoría.
    """
    existing = {s.ap_id: s for s in db.query(AccessPointSnmpStatus).all()}
    if prune_untracked:
        for ap_id, row in existing.items():
            if ap_id not in readings:
                db.delete(row)

    sample_ts = now.replace(second=0, microsecond=0)
    transitions: list[tuple[uuid.UUID, str, str | None]] = []

    for ap_id, reading in readings.items():
        status_row = existing.get(ap_id)
        prev_status = status_row.status if status_row else "unknown"
        if status_row is None:
            status_row = AccessPointSnmpStatus(ap_id=ap_id, checked_at=now)
            db.add(status_row)

        tx_bps: float | None = None
        rx_bps: float | None = None
        if reading.reachable:
            rx_bps = _compute_bps(status_row.last_if_in_octets, reading.if_in_octets, status_row.last_if_ts, now)
            tx_bps = _compute_bps(status_row.last_if_out_octets, reading.if_out_octets, status_row.last_if_ts, now)

        status_row.checked_at = now
        status_row.status = reading.status
        status_row.reachable = reading.reachable
        status_row.error = reading.error

        if reading.reachable:
            status_row.vendor_detected = reading.vendor_detected
            status_row.sys_descr = reading.sys_descr
            status_row.sys_name = reading.sys_name
            status_row.firmware = reading.firmware
            status_row.uptime_seconds = reading.uptime_seconds
            status_row.cpu_load = reading.cpu_load
            status_row.signal_dbm = reading.signal_dbm
            status_row.noise_dbm = reading.noise_dbm
            status_row.ccq = reading.ccq
            status_row.tx_rate_mbps = reading.tx_rate_mbps
            status_row.rx_rate_mbps = reading.rx_rate_mbps
            status_row.airmax_quality = reading.airmax_quality
            status_row.airmax_capacity = reading.airmax_capacity
            status_row.frequency_mhz = reading.frequency_mhz
            status_row.channel_width_mhz = reading.channel_width_mhz
            status_row.ssid_detected = reading.ssid_detected
            status_row.mac_detected = reading.mac_detected
            status_row.connected_stations = reading.connected_stations
            status_row.stations_json = reading.stations
            if reading.if_in_octets is not None and reading.if_out_octets is not None:
                status_row.last_if_in_octets = reading.if_in_octets
                status_row.last_if_out_octets = reading.if_out_octets
                status_row.last_if_ts = now
            if tx_bps is not None:
                status_row.tx_bps = tx_bps
            if rx_bps is not None:
                status_row.rx_bps = rx_bps
            status_row.last_ok_at = now

        # Guardar muestra histórica (incluyendo reachable=False para calcular disponibilidad real)
        db.merge(AccessPointSnmpSample(
            ap_id=ap_id,
            timestamp=sample_ts,
            reachable=reading.status != "offline",
            signal_dbm=reading.signal_dbm if reading.reachable else None,
            noise_dbm=reading.noise_dbm if reading.reachable else None,
            ccq=reading.ccq if reading.reachable else None,
            tx_rate_mbps=reading.tx_rate_mbps if reading.reachable else None,
            rx_rate_mbps=reading.rx_rate_mbps if reading.reachable else None,
            connected_stations=reading.connected_stations if reading.reachable else None,
            tx_bps=tx_bps,
            rx_bps=rx_bps,
            cpu_load=reading.cpu_load if reading.reachable else None,
        ))

        # Gestión de caídas (outages): abrir al caer a offline, cerrar al volver a online/degraded
        open_outage = (
            db.query(AccessPointOutage)
            .filter(AccessPointOutage.ap_id == ap_id, AccessPointOutage.ended_at.is_(None))
            .order_by(desc(AccessPointOutage.started_at))
            .first()
        )
        if reading.status == "offline":
            if open_outage is None:
                db.add(AccessPointOutage(ap_id=ap_id, started_at=now, reason=reading.error))
            if prev_status in ("online", "degraded"):
                transitions.append((ap_id, "offline", reading.error))
        else:
            if open_outage is not None:
                started = open_outage.started_at
                if started.tzinfo is None:
                    started = started.replace(tzinfo=now.tzinfo or UTC)
                open_outage.ended_at = now
                open_outage.duration_seconds = max(0, int((now - started).total_seconds()))
            if prev_status == "offline":
                transitions.append((ap_id, "online", None))

    return transitions


def log_ap_transitions(db: Session, transitions: list[tuple[uuid.UUID, str, str | None]]) -> None:
    if not transitions:
        return
    ap_ids = [t[0] for t in transitions]
    aps_by_id = {ap.id: ap for ap in db.query(MapAccessPoint).filter(MapAccessPoint.id.in_(ap_ids)).all()}
    for ap_id, new_status, error in transitions:
        ap = aps_by_id.get(ap_id)
        if not ap:
            continue
        action = AuditAction.AP_OFFLINE if new_status == "offline" else AuditAction.AP_ONLINE
        summary = f"AP {ap.name} fuera de línea" if new_status == "offline" else f"AP {ap.name} en línea"
        detail = {"summary": summary, "ip": ap.ip}
        if error:
            detail["error"] = error
        log_event(
            db,
            action,
            entity_type="AccessPoint",
            entity_id=ap.id,
            entity_name=ap.name,
            detail=detail,
        )


def purge_old_ap_samples(db: Session, now: datetime) -> int:
    deleted = (
        db.query(AccessPointSnmpSample)
        .filter(AccessPointSnmpSample.timestamp < now - timedelta(days=AP_SNMP_RETENTION_DAYS))
        .delete(synchronize_session=False)
    )
    db.commit()
    return deleted
