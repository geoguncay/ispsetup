"""
Schemas Pydantic v2 para Planes de ancho de banda.
"""
import uuid
from datetime import datetime
from pydantic import BaseModel, Field, model_validator

from app.services.router.plan_params import validate_burst


class PlanBase(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    speed_down_kbps: int = Field(ge=1, le=10000000)
    speed_up_kbps: int = Field(ge=1, le=10000000)
    price: float = Field(gt=0.0)
    speed_down_mbps: int = Field(default=0)
    speed_up_mbps: int = Field(default=0)
    description: str | None = Field(default=None, max_length=255)
    limit_at_up_kbps: int | None = Field(default=None, ge=1)
    limit_at_down_kbps: int | None = Field(default=None, ge=1)
    burst_threshold_up_kbps: int | None = Field(default=None, ge=1)
    burst_threshold_down_kbps: int | None = Field(default=None, ge=1)
    burst_limit_up_kbps: int | None = Field(default=None, ge=1)
    burst_limit_down_kbps: int | None = Field(default=None, ge=1)
    burst_time_seconds: int | None = Field(default=None, ge=1, le=3600)
    priority: int | None = Field(default=8, ge=1, le=8)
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


class PlanUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=2, max_length=120)
    speed_down_kbps: int | None = Field(default=None, ge=1)
    speed_up_kbps: int | None = Field(default=None, ge=1)
    price: float | None = Field(default=None, gt=0.0)
    description: str | None = Field(default=None, max_length=255)
    limit_at_up_kbps: int | None = Field(default=None, ge=1)
    limit_at_down_kbps: int | None = Field(default=None, ge=1)
    burst_threshold_up_kbps: int | None = Field(default=None, ge=1)
    burst_threshold_down_kbps: int | None = Field(default=None, ge=1)
    burst_limit_up_kbps: int | None = Field(default=None, ge=1)
    burst_limit_down_kbps: int | None = Field(default=None, ge=1)
    burst_time_seconds: int | None = Field(default=None, ge=1, le=3600)
    priority: int | None = Field(default=None, ge=1, le=8)
    address_list: str | None = Field(default=None, max_length=100)
    parent: str | None = Field(default=None, max_length=100)
    fup_enabled: bool | None = Field(default=None)
    fup_threshold_gb: float | None = Field(default=None, ge=0)
    fup_reduction_type: str | None = Field(default=None, pattern="^(percentage|fixed)$")
    fup_reduction_percent: float | None = Field(default=None, ge=0, le=100)
    fup_reduction_down_kbps: int | None = Field(default=None, ge=1)
    fup_reduction_up_kbps: int | None = Field(default=None, ge=1)


class PlanResponse(PlanBase):
    model_config = {"from_attributes": True}

    id: uuid.UUID
    active_clients: int
    suspended_clients: int
    created_at: datetime
    updated_at: datetime
