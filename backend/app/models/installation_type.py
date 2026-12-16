"""
Modelo SQLAlchemy: InstallationType (catálogo de instalaciones).

- `paid`: el cliente paga la instalación (`price`).
- `free_commitment`: no la paga, pero firma una permanencia (`commitment_months`). `price` es el valor de
  referencia: se muestra como descuento en la factura y sirve para calcular el cargo por cancelación.

El cargo por cancelación anticipada se calcula según `early_termination_mode`:
- `prorated` (predeterminado): beneficio recibido × meses que faltan / meses de permanencia.
- `fixed`: `early_termination_value`.
- `remaining_months`: `early_termination_value` × meses que faltan.
"""
import uuid
from datetime import datetime

from sqlalchemy import Boolean, DateTime, Integer, Numeric, String, Uuid, func, true
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base

INSTALLATION_MODES = ("paid", "free_commitment")
EARLY_TERMINATION_MODES = ("prorated", "fixed", "remaining_months")


class InstallationType(Base):
    __tablename__ = "installation_types"

    id: Mapped[uuid.UUID] = mapped_column(Uuid(native_uuid=False), primary_key=True, default=uuid.uuid4)
    name: Mapped[str] = mapped_column(String(120), nullable=False, unique=True)
    description: Mapped[str | None] = mapped_column(String(255), nullable=True)
    mode: Mapped[str] = mapped_column(String(20), nullable=False, default="paid")
    price: Mapped[float] = mapped_column(Numeric(10, 2), nullable=False)
    price_includes_tax: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default=true())
    tax_rate: Mapped[float | None] = mapped_column(Numeric(5, 2), nullable=True)
    commitment_months: Mapped[int | None] = mapped_column(Integer, nullable=True)
    early_termination_mode: Mapped[str] = mapped_column(
        String(20), nullable=False, default="prorated", server_default="prorated"
    )
    early_termination_value: Mapped[float | None] = mapped_column(Numeric(10, 2), nullable=True)
    medium: Mapped[str | None] = mapped_column(String(10), nullable=True)  # "fiber" | "radio" | None
    sri_code: Mapped[str | None] = mapped_column(String(25), nullable=True)
    active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default=true())
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )

    def __repr__(self) -> str:
        return f"<InstallationType id={self.id} name={self.name} mode={self.mode}>"
