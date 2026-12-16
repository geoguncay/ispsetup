"""Schemas del reporte de facturación por cliente (`/clients/{id}/billing/*`)."""
import uuid
from datetime import date, datetime
from typing import Any, Literal

from pydantic import BaseModel


class BillingLineItem(BaseModel):
    description: str
    kind: str
    amount: float
    tax_amount: float
    discount_amount: float = 0
    discount_label: str | None = None


class NextInvoiceProjection(BaseModel):
    period: str
    issue_date: datetime
    due_date: datetime
    amount: float
    subtotal: float
    tax: float
    is_prorated: bool
    plan_name: str
    items: list[BillingLineItem]


class EstimatedSuspension(BaseModel):
    date: datetime
    invoice_id: uuid.UUID
    period: str
    # La fecha se corrió por una promesa de pago vigente.
    postponed_by_promise: bool = False


class PaymentPromiseOut(BaseModel):
    id: uuid.UUID
    promised_date: date
    amount: float | None
    note: str | None
    status: Literal["active", "kept", "broken", "cancelled"]
    overdue_at_creation: float
    created_at: datetime
    resolved_at: datetime | None
    user_name: str | None


class LastPayment(BaseModel):
    id: uuid.UUID
    date: datetime
    amount: float
    method: str


class DebtAging(BaseModel):
    current: float
    d1_30: float
    d31_60: float
    d61_90: float
    d90_plus: float


class BillingSummary(BaseModel):
    generated_at: datetime
    # Positivo: el cliente debe; negativo: tiene saldo a favor neto.
    account_balance: float
    open_balance: float
    open_invoices: int
    # Vencimiento más próximo (o más antiguo, si ya venció) entre las facturas con saldo.
    next_due_date: datetime | None
    overdue_balance: float
    overdue_invoices: int
    oldest_overdue_days: int
    credit_balance: float
    aging: DebtAging
    next_invoice: NextInvoiceProjection | None
    # Suspendido con "Detener la facturación si está suspendido": no se le generan facturas.
    billing_stopped: bool = False
    estimated_suspension: EstimatedSuspension | None
    promise: PaymentPromiseOut | None = None
    promises: list[PaymentPromiseOut] = []
    window_months: int
    on_time_pct: float | None
    invoices_measured: int
    avg_days_late: float | None
    invoiced_in_window: float
    paid_in_window: float
    payments_in_window: int
    last_payment: LastPayment | None
    preferred_method: str | None
    lifetime_invoiced: float
    lifetime_paid: float
    average_invoice: float
    months_as_client: int | None


class LedgerEntry(BaseModel):
    id: str
    type: Literal["invoice", "payment", "credit", "event"]
    date: datetime
    document: str
    description: str
    charge: float
    credit: float
    balance_after: float
    status: str | None
    affects_balance: bool
    invoice_id: uuid.UUID | None
    payment_id: uuid.UUID | None
    detail: dict[str, Any]


class LedgerTotals(BaseModel):
    charges: float
    credits: float


class LedgerPage(BaseModel):
    opening_balance: float
    closing_balance: float
    totals: LedgerTotals
    total: int
    page: int
    page_size: int
    entries: list[LedgerEntry]


class MonthlyBillingPoint(BaseModel):
    month: str  # "AAAA-MM"
    invoiced: float
    invoices: int
    paid: float
    payments: int
    credits: float
    balance_end: float


class ApplyCreditResult(BaseModel):
    applied: float
    credit_balance: float


class BillingAuditEvent(BaseModel):
    action: str
    created_at: datetime
    user_name: str | None
    summary: str | None
    entity_type: str
    entity_id: str
