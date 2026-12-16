"""Esquemas de los descuentos del cliente y sus cargos pendientes (Fase 3)."""
import uuid
from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, Field, model_validator

from app.schemas.promotion import AppliesTo, DiscountType

PERIOD_PATTERN = r"^(0[1-9]|1[0-2])/\d{4}$"


class ClientDiscountCreate(BaseModel):
    """Con `promotion_id` se copian las condiciones de la promoción; si no, es un descuento manual o de ley
    y se indican tipo, valor, alcance y duración. El motivo es obligatorio en los manuales y de ley."""

    promotion_id: uuid.UUID | None = None
    source: Literal["manual", "legal"] = "manual"
    name: str | None = Field(default=None, min_length=2, max_length=120)
    discount_type: DiscountType | None = None
    value: float | None = Field(default=None, ge=0)
    applies_to: AppliesTo = "plan"
    cycles_total: int | None = Field(default=None, ge=1, le=120)
    end_date: date | None = None
    stackable: bool = False
    start_period: str | None = Field(default=None, pattern=PERIOD_PATTERN)
    reason: str | None = Field(default=None, max_length=255)

    @model_validator(mode="after")
    def _check(self):
        if self.promotion_id is not None:
            return self
        if not self.name:
            raise ValueError("Indica el nombre del descuento.")
        if not (self.reason or "").strip():
            raise ValueError("Indica el motivo del descuento.")
        if self.discount_type is None:
            raise ValueError("Indica el tipo de descuento.")
        if self.discount_type == "free_months":
            if not self.cycles_total:
                raise ValueError("Indica cuántos meses gratis.")
        elif self.value is None or (self.value <= 0 and self.discount_type != "fixed_price"):
            raise ValueError("Indica el valor del descuento.")
        if self.discount_type == "percent" and (self.value or 0) > 100:
            raise ValueError("El porcentaje no puede pasar de 100.")
        if self.applies_to == "installation":
            raise ValueError("Los descuentos a la instalación se aplican al registrarla.")
        return self


class ClientDiscountEnd(BaseModel):
    reason: str = Field(min_length=3, max_length=255)


class ClientDiscountResponse(BaseModel):
    model_config = {"from_attributes": True}

    id: uuid.UUID
    client_id: uuid.UUID
    promotion_id: uuid.UUID | None
    source: str
    name: str
    discount_type: str
    value: float | None
    applies_to: str
    plan_ids: list[str]
    stackable: bool
    commitment_months: int | None = None
    start_period: str
    cycles_total: int | None
    cycles_applied: int
    end_date: date | None
    status: str
    reason: str | None
    created_by_name: str | None
    created_at: datetime
    ended_at: datetime | None
    end_reason: str | None


class ClientChargeResponse(BaseModel):
    model_config = {"from_attributes": True}

    id: uuid.UUID
    kind: str
    description: str
    amount: float
    status: str
    invoice_id: uuid.UUID | None
    waive_reason: str | None
    created_by_name: str | None
    created_at: datetime
    resolved_at: datetime | None
