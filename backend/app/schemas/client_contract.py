"""Esquemas del alta con instalación y promoción, la vista previa de facturación y el contrato (Fase 4)."""
import uuid
from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, Field


class InstallationInput(BaseModel):
    installation_type_id: uuid.UUID
    # En los mismos términos que el precio del catálogo; sin él se cobra el precio de lista.
    charged_amount: float | None = Field(default=None, ge=0)
    charge_mode: Literal["first_invoice", "separate_invoice"] = "first_invoice"
    installed_at: date | None = None
    price_change_reason: str | None = Field(default=None, max_length=255)
    notes: str | None = Field(default=None, max_length=255)


class BillingPreviewRequest(BaseModel):
    plan_id: uuid.UUID
    promotion_id: uuid.UUID | None = None
    installation: InstallationInput | None = None
    custom_service_ids: list[uuid.UUID] = []
    billing_start: datetime | None = None
    billing_period_start_day: int | None = Field(default=None, ge=1, le=31)
    router_id: uuid.UUID | None = None


class PreviewLine(BaseModel):
    description: str
    kind: str
    unit_price: float
    amount: float
    discount_amount: float = 0
    discount_label: str | None = None


class PreviewInvoice(BaseModel):
    period: str
    amount: float
    is_prorated: bool = False
    items: list[PreviewLine]


class PreviewDiscount(BaseModel):
    name: str
    discount_type: str
    value: float | None
    applies_to: str
    cycles_total: int | None
    commitment_months: int | None


class PreviewInstallation(BaseModel):
    name: str
    mode: str
    list_price: float
    charged_amount: float
    charge_mode: str
    commitment_months: int | None


class BillingPreviewResponse(BaseModel):
    plan_name: str
    # Mensualidad completa sin descuentos y con los descuentos del primer mes completo.
    monthly_regular: float
    monthly_with_discounts: float
    discount: PreviewDiscount | None = None
    installation: PreviewInstallation | None = None
    commitment_end: date | None = None
    commitment_months: int | None = None
    first_invoice: PreviewInvoice
    separate_invoice: PreviewInvoice | None = None
    next_invoice: PreviewInvoice


class ContractBenefit(BaseModel):
    kind: str
    name: str
    start: date
    end: date
    months: int
    received: float
    mode: str
    fee_today: float


class ClientInstallationResponse(BaseModel):
    model_config = {"from_attributes": True}

    id: uuid.UUID
    installation_type_id: uuid.UUID | None
    name: str
    mode: str
    list_price: float
    charged_amount: float
    discount_amount: float
    price_includes_tax: bool
    tax_rate: float
    installed_at: date
    commitment_months: int | None
    early_termination_mode: str
    early_termination_value: float | None
    charge_mode: str
    status: str
    invoice_id: uuid.UUID | None
    waived_reason: str | None
    price_change_reason: str | None
    notes: str | None
    created_by_name: str | None
    created_at: datetime


class InstallationUpdate(BaseModel):
    """Cambios desde el perfil. Monto y forma de cobro solo mientras no se facture; la fecha siempre (mueve la
    permanencia) y con motivo."""
    installed_at: date | None = None
    charged_amount: float | None = Field(default=None, ge=0)
    charge_mode: Literal["first_invoice", "separate_invoice"] | None = None
    price_change_reason: str | None = Field(default=None, max_length=255)
    notes: str | None = Field(default=None, max_length=255)
    reason: str | None = Field(default=None, max_length=255)


class ReasonInput(BaseModel):
    reason: str = Field(min_length=3, max_length=255)


class AgreedPriceInput(BaseModel):
    # En los mismos términos que el precio del plan (con o sin impuesto).
    agreed_price: float = Field(ge=0)
    # Decisión 10: siempre tiene fecha de fin.
    until: date
    reason: str = Field(min_length=3, max_length=255)


class ContractPlan(BaseModel):
    plan_id: uuid.UUID
    name: str
    catalog_price: float
    price_includes_tax: bool
    agreed_price: float | None
    price_locked_until: date | None
    # Lo que se factura hoy por el plan (con impuesto), con el precio especial si sigue vigente.
    monthly_amount: float


class ContractResponse(BaseModel):
    start: date | None
    end: date | None
    in_commitment: bool
    months_remaining: int
    commitment_months: int | None = None
    current_month: int | None = None
    early_termination_fee: float
    benefits: list[ContractBenefit]
    plan: ContractPlan | None = None
    installations: list[ClientInstallationResponse] = []


# ── Baja del servicio (Fase 6) ───────────────────────────────────────────────

TerminationReason = Literal["provider_change", "moving", "bad_service", "economic", "other"]


class TerminationInput(BaseModel):
    terminated_at: date
    reason: TerminationReason
    notes: str | None = Field(default=None, max_length=500)
    # None = el cargo calculado. Otro valor (0 = exonerar) es solo de administradores y exige `fee_reason`.
    fee: float | None = Field(default=None, ge=0)
    fee_reason: str | None = Field(default=None, max_length=255)


class TerminationResponse(BaseModel):
    model_config = {"from_attributes": True}

    id: uuid.UUID
    client_id: uuid.UUID
    terminated_at: date
    reason: str
    notes: str | None
    commitment_end: date | None
    months_remaining: int
    fee_calculated: float
    fee_charged: float
    fee_reason: str | None
    penalty_invoice_id: uuid.UUID | None
    final_invoice_id: uuid.UUID | None
    open_balance: float
    created_by_name: str | None
    created_at: datetime
