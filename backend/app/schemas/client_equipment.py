"""Clientes: sondeo SNMP de un equipo antes de guardarlo en el formulario del cliente."""

from pydantic import BaseModel, Field


class EquipmentProbeRequest(BaseModel):
    ip: str = Field(min_length=1, max_length=45)
    # Opcional: probar una community distinta a la guardada en Ajustes → Integraciones.
    community: str | None = Field(default=None, max_length=64)


class EquipmentProbeResponse(BaseModel):
    ip: str
    reachable: bool
    error: str | None = None
    snmp_version: str | None = None
    vendor: str | None = None
    sys_name: str | None = None
    sys_descr: str | None = None
    uptime_seconds: int | None = None
    mac_address: str | None = None
