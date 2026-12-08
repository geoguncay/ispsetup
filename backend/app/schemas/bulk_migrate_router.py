"""Schemas de la migración masiva de clientes entre routers."""
import uuid
from typing import Literal

from pydantic import BaseModel, Field


class MigrationSelection(BaseModel):
    """Filtros dentro del router origen. `cedulas` acota a esa lista."""
    plan_id: uuid.UUID | None = None
    active: bool | None = None
    access_method: str | None = None
    search: str | None = None
    cedulas: list[str] | None = None


class MigrationSpec(BaseModel):
    from_router_id: uuid.UUID
    to_router_id: uuid.UUID
    selection: MigrationSelection = Field(default_factory=MigrationSelection)
    # keep: cada cliente estático conserva su IP. file: se migran solo los clientes de `ip_rows`
    # [{cedula, ip}], cada uno con su IP nueva (los PPPoE no usan IP).
    ip_mode: Literal["keep", "file"] = "keep"
    ip_rows: list[dict] = Field(default_factory=list)
