"""Esquemas de los cambios de precio y velocidad de planes y servicios (Fase 2)."""
import uuid
from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, Field

ApplyMode = Literal["immediate", "next_cycle", "scheduled", "new_clients_only"]


class ApplyOptions(BaseModel):
    """Cómo se aplica un cambio de precio o velocidad a los clientes actuales. Sin `apply_mode`, el
    cambio es inmediato."""

    apply_mode: ApplyMode | None = None
    effective_at: date | None = None
    price_locked_until: date | None = None


class ChangePreviewRequest(BaseModel):
    price: float | None = Field(default=None, gt=0.0)
    price_includes_tax: bool | None = None
    speed_down_kbps: int | None = Field(default=None, ge=1)
    speed_up_kbps: int | None = Field(default=None, ge=1)


class ChangePreviewResponse(BaseModel):
    affected: int
    with_agreed_price: int
    price_changed: bool
    speed_changed: bool
    current_price: float
    new_price: float
    monthly_before: float
    monthly_after: float
    default_lock_until: date
    pending_scheduled: bool


class PlanChangeResponse(BaseModel):
    model_config = {"from_attributes": True}

    id: uuid.UUID
    target_type: str
    plan_id: uuid.UUID | None
    custom_service_id: uuid.UUID | None
    target_name: str | None
    old_values: dict
    new_values: dict
    apply_mode: ApplyMode
    effective_at: date | None
    price_locked_until: date | None
    status: str
    affected_count: int
    locked_count: int
    synced_count: int
    errors: list
    created_by_name: str | None
    created_at: datetime
    applied_at: datetime | None
    cancelled_at: datetime | None
