"""
Instalación pactada con cada cliente (5.2 de docs/PLAN_INSTALACION_SERVICIOS.md).

Copia las condiciones del tipo de instalación al momento del alta: editar el catálogo no cambia lo pactado.
- `paid`: se cobra `charged_amount` (editable en el alta, con motivo). Si es menor al precio de lista, la
  diferencia va como descuento en la línea.
- `free_commitment`: no se cobra; la línea muestra el precio de referencia con 100 % de descuento y el
  cliente queda con permanencia.

Estado: `pending` (falta facturarla) · `charged` (ya está en una factura) · `waived` (exonerada) ·
`terminated_early` (baja dentro de la permanencia, Fase 6). La permanencia vigente se calcula en
`services/contract.py` desde `installed_at`.
"""
import uuid
from datetime import date, datetime

from sqlalchemy import (
    Boolean,
    Date,
    DateTime,
    ForeignKey,
    Integer,
    Numeric,
    String,
    Uuid,
    func,
    true,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base

UUID = Uuid(native_uuid=False)

CHARGE_MODES = ("first_invoice", "separate_invoice")
INSTALLATION_STATUSES = ("pending", "charged", "waived", "terminated_early")


class ClientInstallation(Base):
    __tablename__ = "client_installations"

    id: Mapped[uuid.UUID] = mapped_column(UUID, primary_key=True, default=uuid.uuid4)
    client_id: Mapped[uuid.UUID] = mapped_column(
        UUID, ForeignKey("clients.id", ondelete="CASCADE"), nullable=False, index=True
    )
    installation_type_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID, ForeignKey("installation_types.id", ondelete="SET NULL"), nullable=True
    )
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    mode: Mapped[str] = mapped_column(String(20), nullable=False, default="paid")
    # Precios con IVA incluido: de lista (o referencia, si es gratis), cobrado y la diferencia.
    list_price: Mapped[float] = mapped_column(Numeric(10, 2), nullable=False)
    charged_amount: Mapped[float] = mapped_column(Numeric(10, 2), nullable=False)
    discount_amount: Mapped[float] = mapped_column(Numeric(10, 2), nullable=False, default=0, server_default="0")
    price_includes_tax: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default=true())
    tax_rate: Mapped[float] = mapped_column(Numeric(5, 2), nullable=False, default=0)
    sri_code: Mapped[str | None] = mapped_column(String(25), nullable=True)
    installed_at: Mapped[date] = mapped_column(Date, nullable=False)
    commitment_months: Mapped[int | None] = mapped_column(Integer, nullable=True)
    early_termination_mode: Mapped[str] = mapped_column(
        String(20), nullable=False, default="prorated", server_default="prorated"
    )
    early_termination_value: Mapped[float | None] = mapped_column(Numeric(10, 2), nullable=True)
    charge_mode: Mapped[str] = mapped_column(String(20), nullable=False, default="first_invoice")
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="pending", server_default="pending", index=True)
    invoice_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID, ForeignKey("invoices.id", ondelete="SET NULL"), nullable=True, index=True
    )
    # Baja (Fase 6).
    termination_invoice_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID, ForeignKey("invoices.id", ondelete="SET NULL"), nullable=True
    )
    termination_fee: Mapped[float | None] = mapped_column(Numeric(10, 2), nullable=True)
    waived_reason: Mapped[str | None] = mapped_column(String(255), nullable=True)
    price_change_reason: Mapped[str | None] = mapped_column(String(255), nullable=True)
    notes: Mapped[str | None] = mapped_column(String(255), nullable=True)
    created_by_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID, ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_by_name: Mapped[str | None] = mapped_column(String(120), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)

    installation_type = relationship("InstallationType")

    @property
    def is_free(self) -> bool:
        return self.mode == "free_commitment"

    def __repr__(self) -> str:
        return f"<ClientInstallation id={self.id} client_id={self.client_id} {self.mode} {self.charged_amount} {self.status}>"
