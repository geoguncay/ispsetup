"""
Modelos del libro contable del cliente: líneas de factura, aplicación de pagos a facturas y
movimientos de saldo a favor.

- `InvoiceItem`: desglose de lo facturado (plan, prorrateo, servicios, ajustes). Se escribe al
  generar la factura; el recibo y la factura en PDF lo leen en vez de reconstruirlo.
- `PaymentAllocation`: qué parte de un pago se aplicó a qué factura. Un pago puede cubrir varias
  facturas y una factura recibir varios pagos (pagos parciales).
- `ClientCreditMovement`: saldo a favor del cliente como libro de movimientos. Positivo suma
  crédito (sobrepago, ajuste a favor por cambio de plan, devolución por anulación); negativo lo
  consume (crédito aplicado a una factura, reverso al anular el pago que lo generó). El saldo es la
  suma de `amount`.
"""
import uuid
from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, Integer, Numeric, String, Uuid, func
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base

UUID = Uuid(native_uuid=False)


class InvoiceItem(Base):
    __tablename__ = "invoice_items"

    id: Mapped[uuid.UUID] = mapped_column(UUID, primary_key=True, default=uuid.uuid4)
    invoice_id: Mapped[uuid.UUID] = mapped_column(
        UUID, ForeignKey("invoices.id", ondelete="CASCADE"), nullable=False, index=True
    )
    position: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    # "plan" | "service" | "one_time" | "proration" | "adjustment" | "manual"
    kind: Mapped[str] = mapped_column(String(20), nullable=False, default="manual")
    description: Mapped[str] = mapped_column(String(255), nullable=False)
    quantity: Mapped[float] = mapped_column(Numeric(10, 2), nullable=False, default=1)
    unit_price: Mapped[float] = mapped_column(Numeric(10, 2), nullable=False)
    # Total de la línea con impuesto incluido; la suma de las líneas es `Invoice.amount`.
    amount: Mapped[float] = mapped_column(Numeric(10, 2), nullable=False)
    tax_rate: Mapped[float] = mapped_column(Numeric(5, 2), nullable=False, default=0)
    tax_amount: Mapped[float] = mapped_column(Numeric(10, 2), nullable=False, default=0)
    # Descuento ya restado de `amount` (promoción o descuento manual) y su etiqueta, p. ej. "Navidad 2026 (2/3)".
    discount_amount: Mapped[float] = mapped_column(Numeric(10, 2), nullable=False, default=0, server_default="0")
    discount_label: Mapped[str | None] = mapped_column(String(120), nullable=True)
    period_start: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    period_end: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    plan_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID, ForeignKey("plans.id", ondelete="SET NULL"), nullable=True
    )
    custom_service_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID, ForeignKey("custom_services.id", ondelete="SET NULL"), nullable=True
    )

    invoice = relationship("Invoice", back_populates="items")

    @property
    def subtotal(self) -> float:
        return round(float(self.amount) - float(self.tax_amount), 2)


class PaymentAllocation(Base):
    __tablename__ = "payment_allocations"

    id: Mapped[uuid.UUID] = mapped_column(UUID, primary_key=True, default=uuid.uuid4)
    payment_id: Mapped[uuid.UUID] = mapped_column(
        UUID, ForeignKey("payments.id", ondelete="CASCADE"), nullable=False, index=True
    )
    invoice_id: Mapped[uuid.UUID] = mapped_column(
        UUID, ForeignKey("invoices.id", ondelete="CASCADE"), nullable=False, index=True
    )
    amount: Mapped[float] = mapped_column(Numeric(10, 2), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    payment = relationship("ClientPayment", back_populates="allocations")
    invoice = relationship("Invoice", back_populates="allocations")


class ClientCreditMovement(Base):
    __tablename__ = "client_credit_movements"

    id: Mapped[uuid.UUID] = mapped_column(UUID, primary_key=True, default=uuid.uuid4)
    client_id: Mapped[uuid.UUID] = mapped_column(
        UUID, ForeignKey("clients.id", ondelete="CASCADE"), nullable=False, index=True
    )
    # Positivo suma saldo a favor, negativo lo consume.
    amount: Mapped[float] = mapped_column(Numeric(10, 2), nullable=False)
    # "overpayment" | "adjustment" | "void_refund" | "applied" | "unapplied" | "reversal"
    # | "manual" (abono a favor registrado a mano) | "credit_note" (nota de crédito sobre una factura)
    kind: Mapped[str] = mapped_column(String(20), nullable=False)
    description: Mapped[str | None] = mapped_column(String(255), nullable=True)
    payment_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID, ForeignKey("payments.id", ondelete="SET NULL"), nullable=True
    )
    invoice_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID, ForeignKey("invoices.id", ondelete="SET NULL"), nullable=True
    )
    user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID, ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    # Abonos manuales y notas de crédito anulados (su reverso es otro movimiento, "reversal").
    voided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    client = relationship("Client", back_populates="credit_movements")
    user = relationship("User")
    invoice = relationship("Invoice", back_populates="credit_movements")
    payment = relationship("ClientPayment", back_populates="credit_movements")
