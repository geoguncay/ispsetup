"""
Schemas Pydantic v2 para Invoice (Facturas)
"""
import uuid
from datetime import datetime
from typing import Any
from pydantic import BaseModel, Field, model_validator


class InvoiceBase(BaseModel):
    client_id: uuid.UUID
    plan_id: uuid.UUID | None = None
    period: str = Field(min_length=7, max_length=10)  # "MM/AAAA"
    amount: float
    due_date: datetime
    concept: str | None = Field(default=None, max_length=255)


class InvoiceCreate(InvoiceBase):
    # Una factura manual siempre es un cargo: los montos a favor del cliente van a su saldo a favor.
    amount: float = Field(gt=0)


class InvoiceUpdate(BaseModel):
    status: str = Field(pattern="^(pending|partial|paid|overdue|cancelled)$")


class InvoiceVoid(BaseModel):
    reason: str | None = Field(default=None, max_length=255)


class InvoiceEdit(BaseModel):
    """Edición de una factura pendiente/vencida (sin pagos aún). Todos los campos son opcionales."""
    amount: float | None = Field(default=None, gt=0.0)
    period: str | None = Field(default=None, min_length=7, max_length=10)  # "MM/AAAA"
    due_date: datetime | None = None
    concept: str | None = Field(default=None, max_length=255)


class InvoiceItemResponse(BaseModel):
    model_config = {"from_attributes": True}

    id: uuid.UUID
    position: int
    kind: str
    description: str
    quantity: float
    unit_price: float
    amount: float
    tax_rate: float
    tax_amount: float
    period_start: datetime | None = None
    period_end: datetime | None = None


class InvoiceAllocationResponse(BaseModel):
    payment_id: uuid.UUID
    amount: float
    payment_date: datetime | None = None
    method: str | None = None
    status: str | None = None


class InvoiceResponse(BaseModel):
    model_config = {"from_attributes": True}

    id: uuid.UUID
    client_id: uuid.UUID
    plan_id: uuid.UUID | None
    period: str
    amount: float
    issue_date: datetime
    due_date: datetime
    status: str
    created_at: datetime
    concept: str | None = None
    client_name: str | None = None
    client_cedula: str | None = None
    plan_name: str | None = None
    payment_id: uuid.UUID | None = None
    amount_paid: float = 0.0
    balance_due: float = 0.0
    paid_at: datetime | None = None
    overdue_at: datetime | None = None
    cancelled_at: datetime | None = None
    cancel_reason: str | None = None
    items: list[InvoiceItemResponse] = []
    allocations: list[InvoiceAllocationResponse] = []
    # Saldo a favor aplicado a esta factura.
    credit_applied: float = 0.0

    @model_validator(mode="before")
    @classmethod
    def resolve_orm_fields(cls, data: Any) -> Any:
        if not isinstance(data, dict) and hasattr(data, "client_id"):
            client = getattr(data, "client", None)
            plan = getattr(data, "plan", None)
            payments = getattr(data, "payments", [])
            allocations = [
                a for a in getattr(data, "allocations", []) or []
                if a.payment is not None and a.payment.status != "cancelled"
            ]
            completed_payments = [p for p in payments if p.status == "completed"]
            if allocations:
                payment_id = allocations[0].payment_id
            else:
                payment_id = completed_payments[0].id if completed_payments else None
            credit_applied = -sum(
                float(m.amount) for m in getattr(data, "credit_movements", []) or []
                if m.kind in ("applied", "unapplied")
            )

            return {
                "id": getattr(data, "id", None),
                "client_id": getattr(data, "client_id", None),
                "plan_id": getattr(data, "plan_id", None),
                "period": getattr(data, "period", None),
                "amount": float(getattr(data, "amount", 0.0)),
                "issue_date": getattr(data, "issue_date", None),
                "due_date": getattr(data, "due_date", None),
                "status": getattr(data, "status", None),
                "created_at": getattr(data, "created_at", None),
                "concept": getattr(data, "concept", None),
                "client_name": client.full_name if client else None,
                "client_cedula": client.cedula if client else None,
                "plan_name": plan.name if plan else None,
                "payment_id": payment_id,
                "amount_paid": float(getattr(data, "amount_paid", 0) or 0),
                "balance_due": float(getattr(data, "balance_due", 0) or 0),
                "paid_at": getattr(data, "paid_at", None),
                "overdue_at": getattr(data, "overdue_at", None),
                "cancelled_at": getattr(data, "cancelled_at", None),
                "cancel_reason": getattr(data, "cancel_reason", None),
                "items": [InvoiceItemResponse.model_validate(i) for i in getattr(data, "items", []) or []],
                "allocations": [
                    {
                        "payment_id": a.payment_id, "amount": float(a.amount),
                        "payment_date": a.payment.payment_date, "method": a.payment.method,
                        "status": a.payment.status,
                    }
                    for a in allocations
                ],
                "credit_applied": round(credit_applied, 2),
            }
        return data
