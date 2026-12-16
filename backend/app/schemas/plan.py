"""
Schemas Pydantic v2 para Planes de ancho de banda.
"""
import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field, model_validator

from app.schemas.plan_change import ApplyOptions
from app.services.router.plan_params import validate_burst


PlanStatus = Literal["active", "discontinued", "hidden"]
PlanCategory = Literal["residential", "business", "other"]
Medium = Literal["fiber", "radio"]


class PlanCatalogFields(BaseModel):
    """Campos comerciales del plan (Fase 1 de docs/PLAN_INSTALACION_SERVICIOS.md)."""
    status: PlanStatus = "active"
    category: PlanCategory = "residential"
    medium: Medium | None = None
    commitment_months: int | None = Field(default=None, ge=1, le=60)
    default_installation_type_id: uuid.UUID | None = None
    reconnection_fee: float | None = Field(default=None, ge=0)
    tax_rate: float | None = Field(default=None, ge=0, le=100)
    sri_code: str | None = Field(default=None, max_length=25)
    sort_order: int = Field(default=0, ge=0, le=9999)
    highlight: bool = False


class PlanBase(PlanCatalogFields):
    name: str = Field(min_length=2, max_length=120)
    speed_down_kbps: int = Field(ge=1, le=10000000)
    speed_up_kbps: int = Field(ge=1, le=10000000)
    price: float = Field(gt=0.0)
    price_includes_tax: bool = Field(default=True)
    speed_down_mbps: int = Field(default=0)
    speed_up_mbps: int = Field(default=0)
    description: str | None = Field(default=None, max_length=255)
    burst_threshold_up_kbps: int | None = Field(default=None, ge=1)
    burst_threshold_down_kbps: int | None = Field(default=None, ge=1)
    burst_limit_up_kbps: int | None = Field(default=None, ge=1)
    burst_limit_down_kbps: int | None = Field(default=None, ge=1)
    burst_time_seconds: int | None = Field(default=None, ge=1, le=3600)
    address_list: str | None = Field(default=None, max_length=100)
    parent: str | None = Field(default=None, max_length=100)
    # Reducción de velocidad por consumo (FUP). Solo política de configuración;
    # la aplicación automática no está implementada.
    fup_enabled: bool = Field(default=False)
    fup_threshold_gb: float | None = Field(
        default=None, ge=0,
        description=(
            "Consumo (GB) que activa la reducción, evaluado dentro del ciclo de "
            "facturación mensual del cliente (se reinicia en cada ciclo nuevo)."
        ),
    )
    fup_reduction_type: str | None = Field(default=None, pattern="^(percentage|fixed)$")
    fup_reduction_percent: float | None = Field(default=None, ge=0, le=100)
    fup_reduction_down_kbps: int | None = Field(default=None, ge=1)
    fup_reduction_up_kbps: int | None = Field(default=None, ge=1)


class PlanCreate(PlanBase):
    @model_validator(mode='after')
    def _check_burst(self):
        errors = validate_burst(
            self.speed_up_kbps, self.speed_down_kbps,
            self.burst_limit_up_kbps, self.burst_limit_down_kbps,
            self.burst_threshold_up_kbps, self.burst_threshold_down_kbps, self.burst_time_seconds,
        )
        if errors:
            raise ValueError(' '.join(errors))
        return self


class PlanUpdate(ApplyOptions):
    name: str | None = Field(default=None, min_length=2, max_length=120)
    speed_down_kbps: int | None = Field(default=None, ge=1)
    speed_up_kbps: int | None = Field(default=None, ge=1)
    price: float | None = Field(default=None, gt=0.0)
    price_includes_tax: bool | None = Field(default=None)
    description: str | None = Field(default=None, max_length=255)
    burst_threshold_up_kbps: int | None = Field(default=None, ge=1)
    burst_threshold_down_kbps: int | None = Field(default=None, ge=1)
    burst_limit_up_kbps: int | None = Field(default=None, ge=1)
    burst_limit_down_kbps: int | None = Field(default=None, ge=1)
    burst_time_seconds: int | None = Field(default=None, ge=1, le=3600)
    address_list: str | None = Field(default=None, max_length=100)
    parent: str | None = Field(default=None, max_length=100)
    fup_enabled: bool | None = Field(default=None)
    fup_threshold_gb: float | None = Field(default=None, ge=0)
    fup_reduction_type: str | None = Field(default=None, pattern="^(percentage|fixed)$")
    fup_reduction_percent: float | None = Field(default=None, ge=0, le=100)
    fup_reduction_down_kbps: int | None = Field(default=None, ge=1)
    fup_reduction_up_kbps: int | None = Field(default=None, ge=1)
    status: PlanStatus | None = None
    category: PlanCategory | None = None
    medium: Medium | None = None
    commitment_months: int | None = Field(default=None, ge=1, le=60)
    default_installation_type_id: uuid.UUID | None = None
    reconnection_fee: float | None = Field(default=None, ge=0)
    tax_rate: float | None = Field(default=None, ge=0, le=100)
    sri_code: str | None = Field(default=None, max_length=25)
    sort_order: int | None = Field(default=None, ge=0, le=9999)
    highlight: bool | None = None


class PlanResponse(PlanBase):
    model_config = {"from_attributes": True}

    id: uuid.UUID
    default_installation_type_name: str | None = None
    active_clients: int
    suspended_clients: int
    created_at: datetime
    updated_at: datetime
