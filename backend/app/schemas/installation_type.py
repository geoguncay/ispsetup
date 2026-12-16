"""
Schemas Pydantic v2 para el catálogo de instalaciones.
"""
import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field, model_validator

InstallationMode = Literal["paid", "free_commitment"]
EarlyTerminationMode = Literal["prorated", "fixed", "remaining_months"]
Medium = Literal["fiber", "radio"]


def validate_installation(data) -> None:
    """Reglas comunes de alta y edición (sobre los valores ya combinados)."""
    if data["mode"] == "free_commitment" and not data.get("commitment_months"):
        raise ValueError("La instalación gratis necesita meses de permanencia.")
    if data.get("commitment_months") and data["early_termination_mode"] in ("fixed", "remaining_months"):
        value = data.get("early_termination_value")
        if value is None or value <= 0:
            raise ValueError("Indica el valor del cargo por cancelación anticipada.")


class InstallationTypeBase(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    description: str | None = Field(default=None, max_length=255)
    mode: InstallationMode = "paid"
    # En "free_commitment" es el valor de referencia (lo que se bonifica); puede ser 0 si no se quiere mostrar.
    price: float = Field(ge=0.0)
    price_includes_tax: bool = True
    tax_rate: float | None = Field(default=None, ge=0, le=100)
    commitment_months: int | None = Field(default=None, ge=1, le=60)
    early_termination_mode: EarlyTerminationMode = "prorated"
    early_termination_value: float | None = Field(default=None, ge=0)
    medium: Medium | None = None
    sri_code: str | None = Field(default=None, max_length=25)
    active: bool = True


class InstallationTypeCreate(InstallationTypeBase):
    @model_validator(mode="after")
    def _check(self):
        validate_installation(self.model_dump())
        return self


class InstallationTypeUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=2, max_length=120)
    description: str | None = Field(default=None, max_length=255)
    mode: InstallationMode | None = None
    price: float | None = Field(default=None, ge=0.0)
    price_includes_tax: bool | None = None
    tax_rate: float | None = Field(default=None, ge=0, le=100)
    commitment_months: int | None = Field(default=None, ge=1, le=60)
    early_termination_mode: EarlyTerminationMode | None = None
    early_termination_value: float | None = Field(default=None, ge=0)
    medium: Medium | None = None
    sri_code: str | None = Field(default=None, max_length=25)
    active: bool | None = None


class InstallationTypeResponse(InstallationTypeBase):
    model_config = {"from_attributes": True}

    id: uuid.UUID
    plans_using: int = 0
    created_at: datetime
    updated_at: datetime


class LegacyServiceCandidate(BaseModel):
    """Servicio de pago único del sistema anterior que se puede pasar a tipo de instalación (Fase 7)."""
    id: uuid.UUID
    name: str
    price: float
    price_includes_tax: bool
    active: bool
    suggested: bool
    pending_clients: int
    charged_invoices: int
    type_exists: bool


class LegacyConvertInput(BaseModel):
    service_ids: list[uuid.UUID] = Field(min_length=1)
    deactivate: bool = True
    dry_run: bool = False


class LegacyConvertResult(BaseModel):
    service_id: uuid.UUID
    name: str
    installation_type_id: uuid.UUID | None = None
    type_created: bool
    pending_created: int
    charged_created: int
    deactivated: bool
    skipped: list[dict]
