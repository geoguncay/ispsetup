"""
Schemas Pydantic v2 para Clientes y asignación de Planes.
"""
import ipaddress
import uuid
from typing import Literal
from datetime import date, datetime

from pydantic import BaseModel, Field, field_validator

from app.core.validators import validate_ecuadorian_cedula
from app.schemas.client_contract import InstallationInput
from app.schemas.custom_service import CustomServiceResponse
from app.schemas.plan import PlanResponse
from app.schemas.pppoe import PPPoESecretRead
from app.schemas.static_ip import StaticIPResponse


class ClientInventoryItemCreate(BaseModel):
    inventory_item_id: uuid.UUID
    quantity: int = Field(default=1, ge=1)
    serial_number: str | None = Field(default=None, max_length=100)
    mac: str | None = Field(default=None, min_length=17, max_length=17)
    # IP propia del equipo; ignorada si `uses_client_ip` es True (usa la de la conexión del cliente).
    ip_address: str | None = Field(default=None, max_length=45)
    uses_client_ip: bool = False
    snmp_enabled: bool = False
    notes: str | None = None

    @field_validator("ip_address")
    @classmethod
    def validate_ip_address(cls, v: str | None) -> str | None:
        if v is None or not v.strip():
            return None
        try:
            return str(ipaddress.ip_address(v.strip()))
        except ValueError:
            raise ValueError("La IP del equipo no es válida") from None


class ClientInventoryItemResponse(BaseModel):
    model_config = {"from_attributes": True}

    id: uuid.UUID
    inventory_item_id: uuid.UUID
    quantity: int
    serial_number: str | None = None
    mac: str | None = None
    # Con `uses_client_ip` True es la IP actual de la conexión del cliente.
    ip_address: str | None = None
    uses_client_ip: bool = False
    snmp_enabled: bool = False
    notes: str | None = None
    assigned_at: datetime
    # Campos del item de inventario
    item_name: str | None = None
    item_code: str | None = None
    item_model: str | None = None
    item_category: str | None = None


class ClientBase(BaseModel):
    full_name: str | None = Field(default=None, max_length=120)
    last_name: str | None = Field(default=None, max_length=60)
    first_name: str | None = Field(default=None, max_length=60)
    cedula: str = Field(min_length=10, max_length=20)
    phone: str | None = Field(default=None, max_length=40)
    address: str = Field(min_length=5, max_length=255)
    latitude: float | None = None
    longitude: float | None = None
    router_id: uuid.UUID
    access_point_id: uuid.UUID | None = None
    # Método de aprovisionamiento en el router: "static" o "pppoe". No es el medio físico.
    access_method: str = Field(default="static")
    # Medio físico de acceso: "radio" | "fiber" | "unspecified".
    medium: str = Field(default="unspecified")
    email: str | None = Field(default=None, max_length=100)
    billing_start: datetime | None = None
    billing_period_start_day: int = Field(default=1, ge=1, le=31)
    invoice_advance_days: int = Field(default=0, ge=0)
    billing_type: str = Field(default="forward")
    auto_approve_send: bool = Field(default=True)
    stop_billing_when_suspended: bool = Field(default=True)
    auto_apply_payment: bool = Field(default=True)
    use_auto_credit: bool = Field(default=True)
    separate_proration: bool = Field(default=True)
    created_at: datetime | None = None

    @field_validator("access_method")
    @classmethod
    def validate_access_method(cls, v: str) -> str:
        if v not in ("static", "pppoe"):
            raise ValueError("El método de aprovisionamiento debe ser 'static' o 'pppoe'")
        return v

    @field_validator("medium")
    @classmethod
    def validate_medium(cls, v: str) -> str:
        if v not in ("radio", "fiber", "unspecified"):
            raise ValueError("El medio debe ser 'radio', 'fiber' o 'unspecified'")
        return v


class ClientCreate(ClientBase):
    plan_id: uuid.UUID | None = None
    # Promoción del alta (se copia como descuento del cliente) e instalación pactada (Fase 4).
    promotion_id: uuid.UUID | None = None
    installation: InstallationInput | None = None
    custom_service_ids: list[uuid.UUID] | None = None
    inventory_items: list[ClientInventoryItemCreate] | None = None
    ip: str | None = Field(default=None, min_length=7, max_length=45)
    mac: str | None = Field(default=None, min_length=17, max_length=17)
    notes_ip: str | None = None
    ppp_username: str | None = Field(default=None, min_length=1, max_length=100)
    ppp_password: str | None = Field(default=None, min_length=1, max_length=255)
    profile_id: uuid.UUID | None = None

    @field_validator("cedula")
    @classmethod
    def validate_cedula_ecuatoriana(cls, v: str) -> str:
        if not validate_ecuadorian_cedula(v):
            raise ValueError("La cédula o RUC ingresado no es válido")
        return v


class ClientUpdate(BaseModel):
    full_name: str | None = Field(default=None, max_length=120)
    last_name: str | None = Field(default=None, max_length=60)
    first_name: str | None = Field(default=None, max_length=60)
    custom_service_ids: list[uuid.UUID] | None = None
    inventory_items: list[ClientInventoryItemCreate] | None = None
    cedula: str | None = Field(default=None, min_length=10, max_length=20)
    phone: str | None = Field(default=None, min_length=5, max_length=40)
    address: str | None = Field(default=None, min_length=5, max_length=255)
    latitude: float | None = None
    longitude: float | None = None
    router_id: uuid.UUID | None = None
    access_point_id: uuid.UUID | None = None
    access_method: str | None = None
    medium: str | None = None
    active: bool | None = None
    email: str | None = Field(default=None, max_length=100)
    billing_start: datetime | None = None
    billing_period_start_day: int | None = Field(default=None, ge=1, le=31)
    invoice_advance_days: int | None = Field(default=None, ge=0)
    billing_type: str | None = None
    auto_approve_send: bool | None = None
    stop_billing_when_suspended: bool | None = None
    auto_apply_payment: bool | None = None
    use_auto_credit: bool | None = None
    separate_proration: bool | None = None
    ip: str | None = Field(default=None, min_length=7, max_length=45)
    mac: str | None = Field(default=None, min_length=17, max_length=17)
    notes_ip: str | None = None
    ppp_username: str | None = Field(default=None, min_length=1, max_length=100)
    ppp_password: str | None = Field(default=None, min_length=1, max_length=255)
    profile_id: uuid.UUID | None = None
    created_at: datetime | None = None

    @field_validator("access_method")
    @classmethod
    def validate_access_method(cls, v: str | None) -> str | None:
        if v is not None and v not in ("static", "pppoe"):
            raise ValueError("El método de aprovisionamiento debe ser 'static' o 'pppoe'")
        return v

    @field_validator("medium")
    @classmethod
    def validate_medium(cls, v: str | None) -> str | None:
        if v is not None and v not in ("radio", "fiber", "unspecified"):
            raise ValueError("El medio debe ser 'radio', 'fiber' o 'unspecified'")
        return v

    @field_validator("cedula")
    @classmethod
    def validate_cedula_ecuatoriana(cls, v: str | None) -> str | None:
        if v is not None and not validate_ecuadorian_cedula(v):
            raise ValueError("La cédula o RUC ingresado no es válido")
        return v


class PlanChangeResult(BaseModel):
    """Resultado de POST /clients/{id}/assign-plan."""
    mode: str  # "immediate" | "next_period"
    message: str
    adjustment_invoice_id: uuid.UUID | None = None
    adjustment_amount: float | None = None


class PlanChangePreview(BaseModel):
    """Resultado de GET /clients/{id}/plan-change-preview: detalle y cálculos antes de confirmar el cambio."""
    old_plan: PlanResponse | None = None
    new_plan: PlanResponse
    is_same_plan: bool
    days_remaining: int
    days_in_period: int
    period_start: datetime
    period_end: datetime
    immediate_adjustment_amount: float
    next_period_amount: float
    # Monto que paga hoy por su plan (impuesto y precio pactado incluidos); None sin plan activo.
    old_plan_amount: float | None = None
    # Descuentos de promociones que no incluyen el plan nuevo: se pierden al aplicar el cambio.
    discounts_lost: list[str] = []


# Schema para ClientPlan
class InvoicePeriodPreview(BaseModel):
    """Una entrada (la factura actual o la proyección de la siguiente) de
    GET /clients/{id}/next-invoice-preview."""
    period: str
    amount: float
    due_date: datetime
    is_prorated: bool
    can_generate: bool
    invoice_id: uuid.UUID | None = None
    invoice_status: str | None = None


class NextInvoicePreview(BaseModel):
    """Resultado de GET /clients/{id}/next-invoice-preview: la factura del
    periodo más antiguo aún sin pagar (`current`, la que muestra y genera el
    botón "Generar Factura" del modal) y la proyección del periodo siguiente
    (`next`, solo informativa)."""
    plan_name: str
    current: InvoicePeriodPreview
    next: InvoicePeriodPreview


class ClientPlanResponse(BaseModel):
    model_config = {"from_attributes": True}

    id: uuid.UUID
    cliente_id: uuid.UUID
    plan_id: uuid.UUID
    fecha_inicio: datetime
    fecha_fin: datetime | None = None
    estado: str
    created_at: datetime
    updated_at: datetime
    plan: PlanResponse | None = None


class SuspensionLogResponse(BaseModel):
    model_config = {"from_attributes": True}

    id: uuid.UUID
    client_id: uuid.UUID
    reason: str
    suspended_at: datetime
    reactivated_at: datetime | None = None
    user_id: uuid.UUID | None = None
    user_name: str | None = None


class ClientConnectionStatus(BaseModel):
    """Estado de conexión visto desde el router (worker client_presence)."""
    model_config = {"from_attributes": True}

    online: bool
    # Sin datos recientes (el router no responde o el worker no corre): no fiarse de `online`.
    stale: bool = False
    source: Literal["ppp", "arp", "ping"] | None = None
    ip_detected: str | None = None
    mac_detected: str | None = None
    mac_mismatch: bool = False
    latency_ms: float | None = None
    packet_loss: int | None = None
    jitter_ms: float | None = None
    last_seen_at: datetime | None = None
    last_ping_at: datetime | None = None
    offline_since: datetime | None = None
    checked_at: datetime


class ClientHealthSummary(BaseModel):
    """Último puntaje de salud guardado (tarea client_health, cada hora)."""
    model_config = {"from_attributes": True}

    day: date
    score: float
    level: str
    alert_count: int


# Schema de respuesta de Cliente
class ClientResponse(ClientBase):
    model_config = {"from_attributes": True}

    id: uuid.UUID
    active: bool
    # Baja del servicio (Fase 6): retirado si tiene fecha.
    terminated_at: datetime | None = None
    termination_reason: str | None = None
    created_at: datetime
    updated_at: datetime

    # Campos enriquecidos
    plan_activo: PlanResponse | None = None
    router_name: str | None = None
    access_point_name: str | None = None
    static_ip: StaticIPResponse | None = None
    pppoe_secret: PPPoESecretRead | None = None
    site_id: uuid.UUID | None = None
    site_name: str | None = None
    custom_services: list[CustomServiceResponse] = []
    inventory_items: list[ClientInventoryItemResponse] = []
    scheduled_suspension: datetime | None = None
    scheduled_suspension_reason: str | None = None
    scheduled_reactivation: datetime | None = None
    pending_plan_id: uuid.UUID | None = None
    pending_plan_requested_at: datetime | None = None
    pending_plan: PlanResponse | None = None
    connection_status: ClientConnectionStatus | None = None
    health: ClientHealthSummary | None = None


# Schema de respuesta de listado de clientes con paginación
class ClientListResponse(BaseModel):
    items: list[ClientResponse]
    total: int
