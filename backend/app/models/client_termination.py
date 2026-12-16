"""
Baja del servicio (sección 8 y Fase 6 de docs/PLAN_INSTALACION_SERVICIOS.md).

Una fila por baja: qué se calculó, qué se cobró y quién lo decidió. El cliente queda retirado
(`Client.terminated_at`) y fuera de la facturación y la suspensión automáticas, pero sigue en reportes,
estado de cuenta y cobranza.

- `fee_calculated`: cargo por cancelación anticipada según el contrato (instalación + promociones).
- `fee_charged`: lo facturado (0 si se exoneró). Distinto de lo calculado solo por un administrador, con
  `fee_reason` (decisión 5).
- `penalty_invoice_id`: factura `kind="early_termination"` con la tasa de IVA de Ajustes (decisión 6).
- `final_invoice_id`: días usados del periodo en curso si aún no estaba facturado (decisión 3), más los
  cargos e instalaciones pendientes.
"""
import uuid
from datetime import date, datetime

from sqlalchemy import Date, DateTime, ForeignKey, Numeric, String, Uuid, func
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base

UUID = Uuid(native_uuid=False)

TERMINATION_REASONS = ("provider_change", "moving", "bad_service", "economic", "other")


class ClientTermination(Base):
    __tablename__ = "client_terminations"

    id: Mapped[uuid.UUID] = mapped_column(UUID, primary_key=True, default=uuid.uuid4)
    client_id: Mapped[uuid.UUID] = mapped_column(
        UUID, ForeignKey("clients.id", ondelete="CASCADE"), nullable=False, index=True
    )
    terminated_at: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    reason: Mapped[str] = mapped_column(String(30), nullable=False)
    notes: Mapped[str | None] = mapped_column(String(500), nullable=True)
    commitment_end: Mapped[date | None] = mapped_column(Date, nullable=True)
    months_remaining: Mapped[int] = mapped_column(nullable=False, default=0)
    fee_calculated: Mapped[float] = mapped_column(Numeric(10, 2), nullable=False, default=0)
    fee_charged: Mapped[float] = mapped_column(Numeric(10, 2), nullable=False, default=0)
    fee_reason: Mapped[str | None] = mapped_column(String(255), nullable=True)
    penalty_invoice_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID, ForeignKey("invoices.id", ondelete="SET NULL"), nullable=True
    )
    final_invoice_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID, ForeignKey("invoices.id", ondelete="SET NULL"), nullable=True
    )
    open_balance: Mapped[float] = mapped_column(Numeric(10, 2), nullable=False, default=0)
    created_by_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID, ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_by_name: Mapped[str | None] = mapped_column(String(120), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
