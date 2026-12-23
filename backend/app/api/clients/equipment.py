"""Clientes: equipos SNMP."""

import logging
import uuid
from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, HTTPException, status

from app.core.deps import AdminOrTechnician, DBSession
from app.models.client import Client
from app.models.system_settings import SystemSettings

logger = logging.getLogger(__name__)


router = APIRouter()




SNMP_RANGES = {"24h": timedelta(hours=24), "7d": timedelta(days=7)}



@router.get("/{client_id}/equipment-snmp")
def get_client_equipment_snmp(
    client_id: uuid.UUID, db: DBSession, _: AdminOrTechnician, range: str = "24h"
) -> dict:
    """Última lectura SNMP y serie de señal/CCQ/tasas de los equipos del cliente."""
    from app.models.equipment_snmp import EquipmentSnmpSample, EquipmentSnmpStatus
    from app.services.snmp.store import SAMPLE_FIELDS, equipment_ip

    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")
    if range not in SNMP_RANGES:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Rango no válido (24h o 7d)")
    cfg = db.query(SystemSettings).first()
    since = datetime.now(UTC) - SNMP_RANGES[range]
    statuses = {s.ip: s for s in db.query(EquipmentSnmpStatus).filter(EquipmentSnmpStatus.client_id == client_id)}

    devices = []
    for item in client.inventory_items:
        if not item.snmp_enabled:
            continue
        ip = equipment_ip(item, client)
        st = statuses.get(ip) if ip else None
        samples = []
        if ip:
            rows = (
                db.query(EquipmentSnmpSample)
                .filter(EquipmentSnmpSample.client_id == client_id, EquipmentSnmpSample.ip == ip,
                        EquipmentSnmpSample.timestamp >= since)
                .order_by(EquipmentSnmpSample.timestamp)
                .all()
            )
            samples = [{"timestamp": r.timestamp, **{f: getattr(r, f) for f in SAMPLE_FIELDS}} for r in rows]
        devices.append({
            "inventory_assignment_id": item.id,
            "item_name": item.inventory_item.name if item.inventory_item else None,
            "ip": ip,
            "status": None if st is None else {
                c.name: getattr(st, c.name) for c in EquipmentSnmpStatus.__table__.columns if c.name != "client_id"
            },
            "samples": samples,
        })
    return {
        "enabled": bool(cfg and cfg.snmp_enabled and cfg.snmp_community_encrypted),
        "interval_minutes": (cfg.snmp_interval_minutes if cfg else None) or 5,
        "range": range,
        "devices": devices,
    }
