"""
Schemas Pydantic v2 para el catálogo de promociones.
"""
import uuid
from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, Field, model_validator

DiscountType = Literal["percent", "fixed_amount", "fixed_price", "free_months"]
AppliesTo = Literal["plan", "services", "installation", "all"]
Eligibility = Literal["new_clients", "existing_clients", "all"]


def validate_promotion(data) -> None:
    """Reglas comunes de alta y edición (sobre los valores ya combinados)."""
    kind = data["discount_type"]
    value = data.get("value")
    if kind == "free_months":
        if not data.get("duration_months"):
            raise ValueError("Indica cuántos meses gratis incluye la promoción.")
        if data.get("applies_to") == "installation":
            raise ValueError("Los meses gratis no aplican a la instalación.")
    else:
        # Un precio fijo de $0 es válido (servicio sin costo); los demás tipos necesitan un valor positivo.
        if value is None or (value <= 0 and kind != "fixed_price"):
            raise ValueError("Indica el valor del descuento.")
        if kind == "percent" and value > 100:
            raise ValueError("El porcentaje no puede pasar de 100.")
    if data.get("valid_from") and data.get("valid_to") and data["valid_to"] < data["valid_from"]:
        raise ValueError("La fecha final de la vigencia es anterior a la inicial.")


class PromotionBase(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    description: str | None = Field(default=None, max_length=255)
    code: str | None = Field(default=None, min_length=2, max_length=40)
    discount_type: DiscountType
    value: float | None = Field(default=None, ge=0)
    duration_months: int | None = Field(default=None, ge=1, le=60)
    applies_to: AppliesTo = "plan"
    valid_from: date | None = None
    valid_to: date | None = None
    eligibility: Eligibility = "new_clients"
    commitment_months: int | None = Field(default=None, ge=1, le=60)
    stackable: bool = False
    max_redemptions: int | None = Field(default=None, ge=1)
    active: bool = True


class PromotionCreate(PromotionBase):
    plan_ids: list[uuid.UUID] = Field(default_factory=list)

    @model_validator(mode="after")
    def _check(self):
        validate_promotion(self.model_dump())
        return self


class PromotionUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=2, max_length=120)
    description: str | None = Field(default=None, max_length=255)
    code: str | None = Field(default=None, min_length=2, max_length=40)
    discount_type: DiscountType | None = None
    value: float | None = Field(default=None, ge=0)
    duration_months: int | None = Field(default=None, ge=1, le=60)
    applies_to: AppliesTo | None = None
    valid_from: date | None = None
    valid_to: date | None = None
    eligibility: Eligibility | None = None
    commitment_months: int | None = Field(default=None, ge=1, le=60)
    stackable: bool | None = None
    max_redemptions: int | None = Field(default=None, ge=1)
    active: bool | None = None
    plan_ids: list[uuid.UUID] | None = None


class PromotionResponse(PromotionBase):
    model_config = {"from_attributes": True}

    id: uuid.UUID
    plan_ids: list[uuid.UUID]
    redemptions: int
    available: bool
    created_at: datetime
    updated_at: datetime
