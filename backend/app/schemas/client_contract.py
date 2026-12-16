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


class ContractResponse(BaseModel):
    start: date | None
    end: date | None
    in_commitment: bool
    months_remaining: int
    early_termination_fee: float
    benefits: list[ContractBenefit]
