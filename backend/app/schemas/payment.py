"""
Schemas Pydantic v2 para ClientPayment (Pagos)
"""
import uuid
from datetime import date, datetime
from typing import Any

from pydantic import BaseModel, Field, model_validator


class PaymentCreate(BaseModel):
    # Factura a la que se aplica primero. Sin factura es un abono a cuenta: se reparte entre las
    # facturas abiertas (si el cliente tiene `auto_apply_payment`) o queda como saldo a favor.
    invoice_id: uuid.UUID | None = None
    client_id: uuid.UUID | None = None
    amount: float = Field(gt=0)
    method: str = Field(min_length=1, max_length=50)
    notes: str | None = Field(default=None, max_length=255)
    # Fecha real en que se recibió el pago (puede ser anterior a hoy, ej. un
    # cobro de campo que se registra en el sistema días después). Si no se
    # envía, se usa el momento del registro (comportamiento anterior).
    payment_date: datetime | None = Field(default=None)

    @model_validator(mode="after")
    def _needs_target(self):
        if self.invoice_id is None and self.client_id is None:
            raise ValueError("Indica la factura o el cliente del pago.")
        return self


class PaymentAllocationResponse(BaseModel):
    invoice_id: uuid.UUID
    period: str | None = None
    amount: float


class PaymentResponse(BaseModel):
    model_config = {"from_attributes": True}

    id: uuid.UUID
    client_id: uuid.UUID
    invoice_id: uuid.UUID | None
    user_id: uuid.UUID | None
    amount: float
    payment_date: datetime
    method: str
    status: str
    notes: str | None
    created_at: datetime
    client_name: str | None = None
    client_cedula: str | None = None
    user_name: str | None = None
    allocations: list[PaymentAllocationResponse] = []
    # Parte del pago que quedó como saldo a favor del cliente.
    credit_amount: float = 0.0

    @model_validator(mode="before")
    @classmethod
    def resolve_orm_fields(cls, data: Any) -> Any:
        if not isinstance(data, dict) and hasattr(data, "client_id"):
            client = getattr(data, "client", None)
            user = getattr(data, "user", None)

            return {
                "id": getattr(data, "id", None),
                "client_id": getattr(data, "client_id", None),
                "invoice_id": getattr(data, "invoice_id", None),
                "user_id": getattr(data, "user_id", None),
                "amount": float(getattr(data, "amount", 0.0)),
                "payment_date": getattr(data, "payment_date", None),
                "method": getattr(data, "method", None),
                "status": getattr(data, "status", None),
                "notes": getattr(data, "notes", None),
                "created_at": getattr(data, "created_at", None),
                "client_name": client.full_name if client else None,
                "client_cedula": client.cedula if client else None,
                "user_name": user.name if user else None,
                "allocations": [
                    {
                        "invoice_id": a.invoice_id,
                        "period": a.invoice.period if a.invoice is not None else None,
                        "amount": float(a.amount),
                    }
                    for a in getattr(data, "allocations", []) or []
                ],
                "credit_amount": round(sum(
                    float(m.amount) for m in getattr(data, "credit_movements", []) or [] if m.kind == "overpayment"
                ), 2),
            }
        return data


class CollectorSummary(BaseModel):
    user_id: uuid.UUID | None = None
    user_name: str
    total: float
    count: int


class PaymentListResponse(BaseModel):
    period: str
    date_from: date
    date_to: date
    total_collected: float
    count: int
    voided_count: int = 0
    voided_total: float = 0.0
    breakdown: dict[str, float]
    collectors: list[CollectorSummary] = []
    page: int
    page_size: int
    transactions: list[PaymentResponse]
