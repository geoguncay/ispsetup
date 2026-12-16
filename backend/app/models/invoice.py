"""
Modelo SQLAlchemy: Invoice
"""
import uuid
from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, Numeric, String, Uuid, func, Table, Column, or_
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base


invoice_custom_services_association = Table(
    "invoice_custom_services",
    Base.metadata,
    Column("invoice_id", Uuid(native_uuid=False), ForeignKey("invoices.id", ondelete="CASCADE"), primary_key=True),
    Column("custom_service_id", Uuid(native_uuid=False), ForeignKey("custom_services.id", ondelete="CASCADE"), primary_key=True),
)


class Invoice(Base):
    __tablename__ = "invoices"

    id: Mapped[uuid.UUID] = mapped_column(
        Uuid(native_uuid=False), primary_key=True, default=uuid.uuid4
    )
    client_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(native_uuid=False), ForeignKey("clients.id", ondelete="CASCADE"), nullable=False
    )
    plan_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(native_uuid=False), ForeignKey("plans.id", ondelete="SET NULL"), nullable=True
    )
    period: Mapped[str] = mapped_column(String(10), nullable=False)  # Formato "MM/AAAA", e.g., "06/2026"
    amount: Mapped[float] = mapped_column(Numeric(10, 2), nullable=False)
    # Descripción libre para facturas que no son la mensualidad estándar del plan
    # (p. ej. ajustes prorrateados por cambio de plan a mitad de periodo). Puede
    # ser negativo cuando el ajuste es a favor del cliente (downgrade).
    concept: Mapped[str | None] = mapped_column(String(255), nullable=True)
    # Facturas que no son la del periodo: "installation" (instalación en factura separada),
    # "early_termination" (cargo por cancelación anticipada) y "final" (pendientes de un cliente que se da de
    # baja con el periodo ya facturado). No cuentan al buscar si un periodo ya está facturado (ver
    # `periodic_clause`). None = factura normal.
    kind: Mapped[str | None] = mapped_column(String(20), nullable=True)
    issue_date: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    due_date: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False
    )
    # "pending" | "partial" (abonada, no vencida) | "overdue" (vencida con saldo) | "paid" | "cancelled".
    # La mantiene `services/billing_ledger.recompute_invoice` a partir de `amount_paid` y `due_date`.
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="pending")
    # Suma de pagos aplicados (no anulados) + saldo a favor aplicado. Saldo = amount - amount_paid.
    amount_paid: Mapped[float] = mapped_column(Numeric(10, 2), nullable=False, default=0, server_default="0")
    paid_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    overdue_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    cancelled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    cancel_reason: Mapped[str | None] = mapped_column(String(255), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    # Relaciones
    client = relationship("Client", back_populates="invoices")
    plan = relationship("Plan")
    payments = relationship("ClientPayment", back_populates="invoice", cascade="all, delete-orphan")
    custom_services = relationship("CustomService", secondary=invoice_custom_services_association)
    items = relationship(
        "InvoiceItem", back_populates="invoice", cascade="all, delete-orphan", order_by="InvoiceItem.position"
    )
    allocations = relationship("PaymentAllocation", back_populates="invoice", cascade="all, delete-orphan")
    credit_movements = relationship("ClientCreditMovement", back_populates="invoice")

    @property
    def balance_due(self) -> float:
        if self.status == "cancelled":
            return 0.0
        return round(max(float(self.amount or 0) - float(self.amount_paid or 0), 0.0), 2)

    def __repr__(self) -> str:
        return f"<Invoice id={self.id} client_id={self.client_id} period={self.period} amount={self.amount} status={self.status}>"


# Facturas aparte del ciclo mensual: no ocupan el periodo.
NON_PERIODIC_KINDS = ("installation", "early_termination", "final")


def periodic_clause():
    """Filtro de las facturas que cuentan como "la factura del periodo" (excluye la instalación aparte)."""
    return or_(Invoice.kind.is_(None), Invoice.kind.not_in(NON_PERIODIC_KINDS))
