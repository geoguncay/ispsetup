"""
Modelo SQLAlchemy: PaymentPromise — compromiso de pago del cliente.

Mientras una promesa está activa (`status="active"` y `promised_date` no vencida), la suspensión
automática por mora no suspende al cliente. Al vencer se resuelve: `kept` si ya no tiene deuda vencida
(o pagó al menos lo prometido desde que se registró), `broken` si no. `cancelled` la retira un usuario.
"""
import uuid
from datetime import date, datetime

from sqlalchemy import Date, DateTime, ForeignKey, Numeric, String, Uuid, func
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base

UUID = Uuid(native_uuid=False)


class PaymentPromise(Base):
    __tablename__ = "payment_promises"

    id: Mapped[uuid.UUID] = mapped_column(UUID, primary_key=True, default=uuid.uuid4)
    client_id: Mapped[uuid.UUID] = mapped_column(
        UUID, ForeignKey("clients.id", ondelete="CASCADE"), nullable=False, index=True
    )
    promised_date: Mapped[date] = mapped_column(Date, nullable=False)
    # Monto comprometido (opcional): si falta, se cumple al saldar toda la deuda vencida.
    amount: Mapped[float | None] = mapped_column(Numeric(10, 2), nullable=True)
    note: Mapped[str | None] = mapped_column(String(255), nullable=True)
    # "active" | "kept" | "broken" | "cancelled"
    status: Mapped[str] = mapped_column(String(10), nullable=False, default="active", server_default="active")
    # Deuda vencida al registrarla (para mostrar el contexto en el historial).
    overdue_at_creation: Mapped[float] = mapped_column(Numeric(10, 2), nullable=False, default=0, server_default="0")
    user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID, ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    client = relationship("Client")
    user = relationship("User")

    @property
    def user_name(self) -> str | None:
        return self.user.name if self.user else None
