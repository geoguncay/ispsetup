"""Destinos del sondeo SNMP y volcado de las lecturas en equipment_snmp_status / _samples."""
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta

from sqlalchemy import func
from sqlalchemy.orm import Session, selectinload

from app.core.security import decrypt_secret
from app.models.client import Client
from app.models.client_inventory import ClientInventoryItem
from app.models.equipment_snmp import RETENTION_DAYS, EquipmentSnmpSample, EquipmentSnmpStatus
from app.models.system_settings import SystemSettings
from app.services.snmp.cpe import CpeReading

SAMPLE_FIELDS = ("signal_dbm", "noise_dbm", "ccq", "tx_rate_mbps", "rx_rate_mbps")
# Margen para el desfase de Beat: una ronda que llega unos segundos antes de tiempo no se salta.
DUE_SLACK = timedelta(seconds=15)


@dataclass(frozen=True)
class SnmpConfig:
    community: str
    port: int
    timeout: int
    interval_minutes: int = 5


def load_config(db: Session) -> SnmpConfig | None:
    """Configuración global, o None si el monitoreo SNMP está apagado o sin community."""
    cfg = db.query(SystemSettings).first()
    if not cfg or not cfg.snmp_enabled or not cfg.snmp_community_encrypted:
        return None
    return SnmpConfig(decrypt_secret(cfg.snmp_community_encrypted), cfg.snmp_port or 161,
                      cfg.snmp_timeout_seconds or 2, cfg.snmp_interval_minutes or 5)


def last_round_at(db: Session) -> datetime | None:
    """Hora de la última ronda: la consulta más reciente guardada."""
    return db.query(func.max(EquipmentSnmpStatus.checked_at)).scalar()


def is_due(last: datetime | None, interval_minutes: int, now: datetime) -> bool:
    if last is None:
        return True
    if last.tzinfo is None:  # SQLite
        last = last.replace(tzinfo=now.tzinfo)
    return now - last >= timedelta(minutes=interval_minutes) - DUE_SLACK


def equipment_ip(item: ClientInventoryItem, client: Client) -> str | None:
    """IP a sondear: la propia del equipo o, si usa la de la conexión, la estática o la de la sesión PPPoE."""
    if not item.uses_client_ip:
        return item.ip_address
    if client.static_ip:
        return client.static_ip.ip
    status = client.connection_status
    return status.ip_detected if status else None


def load_targets(db: Session) -> set[tuple[uuid.UUID, str]]:
    """(cliente, IP) de los equipos marcados para SNMP."""
    items = (
        db.query(ClientInventoryItem)
        .filter(ClientInventoryItem.snmp_enabled == True)  # noqa: E712
        .options(selectinload(ClientInventoryItem.client).selectinload(Client.static_ip),
                 selectinload(ClientInventoryItem.client).selectinload(Client.connection_status))
        .all()
    )
    targets = set()
    for item in items:
        ip = equipment_ip(item, item.client)
        if ip:
            targets.add((item.client_id, ip))
    return targets


def apply(db: Session, readings: dict[tuple[uuid.UUID, str], CpeReading], now: datetime) -> None:
    """Actualiza el estado de cada equipo y guarda una muestra de los que respondieron (sin commit).

    Borra el estado de los equipos que ya no se sondean (IP cambiada o SNMP desactivado).
    """
    existing = {(s.client_id, s.ip): s for s in db.query(EquipmentSnmpStatus).all()}
    for key, status in existing.items():
        if key not in readings:
            db.delete(status)

    sample_ts = now.replace(second=0, microsecond=0)
    for (client_id, ip), reading in readings.items():
        status = existing.get((client_id, ip))
        if status is None:
            status = EquipmentSnmpStatus(client_id=client_id, ip=ip, checked_at=now)
            db.add(status)
        status.checked_at = now
        status.reachable = reading.reachable
        status.error = reading.error
        if not reading.reachable:
            continue  # se conserva la última lectura buena para mostrarla con su fecha
        for field, value in reading.as_dict().items():
            if field not in ("reachable", "error", "snmp_version"):
                setattr(status, field, value)
        status.last_ok_at = now
        db.merge(EquipmentSnmpSample(
            client_id=client_id, ip=ip, timestamp=sample_ts,
            **{f: getattr(reading, f) for f in SAMPLE_FIELDS},
        ))


def purge_old(db: Session, now: datetime) -> int:
    deleted = (
        db.query(EquipmentSnmpSample)
        .filter(EquipmentSnmpSample.timestamp < now - timedelta(days=RETENTION_DAYS))
        .delete(synchronize_session=False)
    )
    db.commit()
    return deleted
