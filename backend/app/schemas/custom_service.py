"""
Schemas Pydantic v2 para Servicios adicionales (antes "Servicios personalizados").

`category` define si el servicio se factura cada mes (`addon`, `equipment_rental`) o una sola vez
(`one_time`); `recurring` se deriva de ella y se mantiene por compatibilidad.
"""
from datetime import datetime
from typing import Literal
import uuid

from pydantic import BaseModel, Field

from app.schemas.plan_change import ApplyOptions

ServiceCategory = Literal["addon", "one_time", "equipment_rental"]


def recurring_for(category: str) -> bool:
    return category != "one_time"


class CustomServiceBase(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    price: float = Field(gt=0.0)
    price_includes_tax: bool = Field(default=True)
    description: str | None = Field(default=None, max_length=255)
    category: ServiceCategory | None = Field(default=None)
    # Compatibilidad: si no llega `category`, se deduce de `recurring`.
    recurring: bool = Field(default=True)
    tax_rate: float | None = Field(default=None, ge=0, le=100)
    sri_code: str | None = Field(default=None, max_length=25)
    active: bool = Field(default=True)


class CustomServiceCreate(CustomServiceBase):
    pass


class CustomServiceUpdate(ApplyOptions):
    name: str | None = Field(default=None, min_length=2, max_length=120)
    price: float | None = Field(default=None, gt=0.0)
    price_includes_tax: bool | None = Field(default=None)
    description: str | None = Field(default=None, max_length=255)
    category: ServiceCategory | None = Field(default=None)
    recurring: bool | None = Field(default=None)
    tax_rate: float | None = Field(default=None, ge=0, le=100)
    sri_code: str | None = Field(default=None, max_length=25)
    active: bool | None = Field(default=None)


class CustomServiceResponse(CustomServiceBase):
    model_config = {"from_attributes": True}

    id: uuid.UUID
    category: ServiceCategory
    clients_count: int = 0
    created_at: datetime
    updated_at: datetime
