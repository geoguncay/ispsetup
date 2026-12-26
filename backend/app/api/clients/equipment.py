"""Clientes: equipos SNMP."""

import logging
import uuid
from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, HTTPException, status

from app.core.deps import AdminOrTechnician, DBSession
from app.core.security import decrypt_secret
from app.models.client import Client
from app.models.system_settings import SystemSettings
from app.schemas.client_equipment import EquipmentProbeRequest, EquipmentProbeResponse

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


@router.post("/equipment/probe", response_model=EquipmentProbeResponse)
async def probe_client_equipment(
    payload: EquipmentProbeRequest, db: DBSession, _: AdminOrTechnician
) -> EquipmentProbeResponse:
    """
    Lee un equipo por SNMP antes de guardarlo y devuelve los datos para rellenar el formulario.
    No necesita un cliente existente: sirve también al agregar uno nuevo.
    """
    import ipaddress

    from app.services.snmp.cpe import SnmpClient

    try:
        ip = str(ipaddress.ip_address(payload.ip.strip()))
    except ValueError:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="La IP no es válida") from None

    cfg = db.query(SystemSettings).first()
    community = (payload.community or "").strip()
    if not community and cfg and cfg.snmp_community_encrypted:
        community = decrypt_secret(cfg.snmp_community_encrypted)
    if not community:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No hay community SNMP configurada. Configúrala en Ajustes → Integraciones o escribe una community para probar.",
        )

    snmp = SnmpClient(community, port=(cfg.snmp_port if cfg else None) or 161,
                      timeout=(cfg.snmp_timeout_seconds if cfg else None) or 2)
    try:
        reading = (await snmp.read_many([ip]))[ip]
        mac = None
        if reading.reachable and reading.snmp_version:
            try:
                mac = await snmp.read_interface_mac(ip, reading.snmp_version)
            except Exception:  # noqa: BLE001 — la MAC es opcional; el resto de datos sigue valiendo
                logger.debug("SNMP: sin MAC legible en %s", ip)
    finally:
        snmp.close()

    return EquipmentProbeResponse(
        ip=ip,
        reachable=bool(reading.reachable),
        error=reading.error,
        snmp_version=reading.snmp_version,
        vendor=reading.vendor,
        sys_name=reading.sys_name,
        sys_descr=reading.sys_descr,
        uptime_seconds=reading.uptime_seconds,
        mac_address=mac,
    )
