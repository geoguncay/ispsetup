"""
Schemas Pydantic v2 para Servicios Personalizados.
"""
from datetime import datetime
import uuid
from pydantic import BaseModel, Field


class CustomServiceBase(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    price: float = Field(gt=0.0)
    price_includes_tax: bool = Field(default=True)
    description: str | None = Field(default=None, max_length=255)
    recurring: bool = Field(default=True)
    active: bool = Field(default=True)


class CustomServiceCreate(CustomServiceBase):
    pass


class CustomServiceUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=2, max_length=120)
    price: float | None = Field(default=None, gt=0.0)
    price_includes_tax: bool | None = Field(default=None)
    description: str | None = Field(default=None, max_length=255)
    recurring: bool | None = Field(default=None)
    active: bool | None = Field(default=None)


class CustomServiceResponse(CustomServiceBase):
    model_config = {"from_attributes": True}

    id: uuid.UUID
    created_at: datetime
    updated_at: datetime
