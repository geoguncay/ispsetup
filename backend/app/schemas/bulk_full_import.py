"""Schemas de la importación completa (archivo de la exportación completa, tal cual o editado)."""
from typing import Literal

from pydantic import BaseModel, Field

GROUPS = ("create", "contact", "billing", "plan", "router")


class FullImportSpec(BaseModel):
    # Filas con los encabezados del archivo (se normalizan en el servidor).
    rows: list[dict] = Field(max_length=5000)
    # Grupos de cambios autorizados: create (clientes nuevos), contact, billing, plan, router.
    groups: list[Literal["create", "contact", "billing", "plan", "router"]] = Field(default_factory=lambda: list(GROUPS))
    plan_apply: Literal["immediate", "next_period"] = "immediate"
