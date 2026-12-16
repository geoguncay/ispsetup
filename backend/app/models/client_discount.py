"""
Descuentos y cargos pendientes del cliente (Fase 3 de docs/PLAN_INSTALACION_SERVICIOS.md).

- `ClientDiscount`: descuento pactado con el cliente, por una promoción (copia de sus condiciones, para
  que editar la promoción no cambie lo ya pactado) o manual. Se aplica en las facturas mensuales mientras
  esté activo y le queden ciclos.
- `ClientDiscountUse`: cada factura en la que se aplicó un descuento. Cuenta los ciclos y permite
  devolverlos si la factura se anula o se elimina.
- `ClientCharge`: cargo pendiente que se agrega a la próxima factura mensual (por ahora, la reconexión).
"""
import uuid
from datetime import date, datetime

from sqlalchemy import JSON, Date, DateTime, ForeignKey, Integer, Numeric, String, Uuid, func
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base

UUID = Uuid(native_uuid=False)

DISCOUNT_SOURCES = ("promotion", "manual", "legal")
DISCOUNT_STATUSES = ("active", "finished", "cancelled", "lost")
CHARGE_KINDS = ("reconnection",)
CHARGE_STATUSES = ("pending", "billed", "waived")


class ClientDiscount(Base):
    __tablename__ = "client_discounts"

    id: Mapped[uuid.UUID] = mapped_column(UUID, primary_key=True, default=uuid.uuid4)
    client_id: Mapped[uuid.UUID] = mapped_column(
        UUID, ForeignKey("clients.id", ondelete="CASCADE"), nullable=False, index=True
    )
    promotion_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID, ForeignKey("promotions.id", ondelete="SET NULL"), nullable=True, index=True
    )
    source: Mapped[str] = mapped_column(String(20), nullable=False, default="manual")
    # Copia de las condiciones: nombre visible en la factura, tipo, valor y a qué líneas aplica.
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    discount_type: Mapped[str] = mapped_column(String(20), nullable=False)
    value: Mapped[float | None] = mapped_column(Numeric(10, 2), nullable=True)
    applies_to: Mapped[str] = mapped_column(String(20), nullable=False, default="plan")
    # Planes de la promoción (vacío = todos). Si el cliente cambia a un plan fuera de la lista, se pierde.
    plan_ids: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    stackable: Mapped[bool] = mapped_column(nullable=False, default=False)
    # Permanencia que exige la promoción (copia); cuenta desde la instalación o, sin ella, desde el alta.
    commitment_months: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # Primer periodo "MM/AAAA" en que aplica; ciclos totales (None = sin límite) y ya aplicados.
    start_period: Mapped[str] = mapped_column(String(7), nullable=False)
    cycles_total: Mapped[int | None] = mapped_column(Integer, nullable=True)
    cycles_applied: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    # Alternativa a los ciclos: no aplica a periodos que empiezan después de esta fecha.
    end_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="active", server_default="active", index=True)
    reason: Mapped[str | None] = mapped_column(String(255), nullable=True)
    created_by_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID, ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_by_name: Mapped[str | None] = mapped_column(String(120), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    end_reason: Mapped[str | None] = mapped_column(String(255), nullable=True)

    client = relationship("Client")
    promotion = relationship("Promotion")
    uses = relationship("ClientDiscountUse", back_populates="discount", cascade="all, delete-orphan")

    def __repr__(self) -> str:
        return f"<ClientDiscount id={self.id} client_id={self.client_id} {self.discount_type}={self.value} status={self.status}>"


class ClientDiscountUse(Base):
    __tablename__ = "client_discount_uses"

    id: Mapped[uuid.UUID] = mapped_column(UUID, primary_key=True, default=uuid.uuid4)
    client_discount_id: Mapped[uuid.UUID] = mapped_column(
        UUID, ForeignKey("client_discounts.id", ondelete="CASCADE"), nullable=False, index=True
    )
    # SET NULL: si la factura se elimina, el uso queda (revertido) como historial.
    invoice_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID, ForeignKey("invoices.id", ondelete="SET NULL"), nullable=True, index=True
    )
    period: Mapped[str] = mapped_column(String(7), nullable=False)
    cycle_number: Mapped[int] = mapped_column(Integer, nullable=False)
    amount: Mapped[float] = mapped_column(Numeric(10, 2), nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    reverted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    discount = relationship("ClientDiscount", back_populates="uses")


class ClientCharge(Base):
    __tablename__ = "client_charges"

    id: Mapped[uuid.UUID] = mapped_column(UUID, primary_key=True, default=uuid.uuid4)
    client_id: Mapped[uuid.UUID] = mapped_column(
        UUID, ForeignKey("clients.id", ondelete="CASCADE"), nullable=False, index=True
    )
    kind: Mapped[str] = mapped_column(String(20), nullable=False, default="reconnection")
    description: Mapped[str] = mapped_column(String(255), nullable=False)
    # Monto con impuesto incluido y tasa con la que se factura.
    amount: Mapped[float] = mapped_column(Numeric(10, 2), nullable=False)
    tax_rate: Mapped[float] = mapped_column(Numeric(5, 2), nullable=False, default=0)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="pending", server_default="pending", index=True)
    invoice_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID, ForeignKey("invoices.id", ondelete="SET NULL"), nullable=True, index=True
    )
    suspension_log_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID, ForeignKey("suspension_logs.id", ondelete="SET NULL"), nullable=True
    )
    waive_reason: Mapped[str | None] = mapped_column(String(255), nullable=True)
    created_by_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID, ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_by_name: Mapped[str | None] = mapped_column(String(120), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    def __repr__(self) -> str:
        return f"<ClientCharge id={self.id} client_id={self.client_id} {self.kind} {self.amount} {self.status}>"
