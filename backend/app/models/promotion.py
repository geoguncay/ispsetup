"""
Modelo SQLAlchemy: Promotion (catálogo de promociones).

`valid_from`/`valid_to` delimitan cuándo se puede CONTRATAR la promoción; cuánto dura el descuento lo
dice `duration_months` (None = permanente). Aplicar la promoción a un cliente guarda una copia de sus
condiciones (Fase 3), así que editarla no cambia lo ya pactado.
"""
import uuid
from datetime import date, datetime

from sqlalchemy import (
    Boolean,
    Column,
    Date,
    DateTime,
    ForeignKey,
    Integer,
    Numeric,
    String,
    Table,
    Uuid,
    false,
    func,
    true,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base

DISCOUNT_TYPES = ("percent", "fixed_amount", "fixed_price", "free_months")
APPLIES_TO = ("plan", "services", "installation", "all")
ELIGIBILITY = ("new_clients", "existing_clients", "all")

promotion_plans_association = Table(
    "promotion_plans",
    Base.metadata,
    Column("promotion_id", Uuid(native_uuid=False), ForeignKey("promotions.id", ondelete="CASCADE"), primary_key=True),
    Column("plan_id", Uuid(native_uuid=False), ForeignKey("plans.id", ondelete="CASCADE"), primary_key=True),
)


class Promotion(Base):
    __tablename__ = "promotions"

    id: Mapped[uuid.UUID] = mapped_column(Uuid(native_uuid=False), primary_key=True, default=uuid.uuid4)
    name: Mapped[str] = mapped_column(String(120), nullable=False, unique=True)
    description: Mapped[str | None] = mapped_column(String(255), nullable=True)
    code: Mapped[str | None] = mapped_column(String(40), nullable=True, unique=True)
    discount_type: Mapped[str] = mapped_column(String(20), nullable=False)
    # Porcentaje (percent), monto a restar (fixed_amount) o precio final (fixed_price). Sin uso en free_months.
    value: Mapped[float | None] = mapped_column(Numeric(10, 2), nullable=True)
    duration_months: Mapped[int | None] = mapped_column(Integer, nullable=True)
    applies_to: Mapped[str] = mapped_column(String(20), nullable=False, default="plan", server_default="plan")
    valid_from: Mapped[date | None] = mapped_column(Date, nullable=True)
    valid_to: Mapped[date | None] = mapped_column(Date, nullable=True)
    eligibility: Mapped[str] = mapped_column(String(20), nullable=False, default="new_clients", server_default="new_clients")
    commitment_months: Mapped[int | None] = mapped_column(Integer, nullable=True)
    stackable: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=false())
    max_redemptions: Mapped[int | None] = mapped_column(Integer, nullable=True)
    redemptions: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default=true())
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )

    plans = relationship("Plan", secondary=promotion_plans_association, order_by="Plan.price")

    @property
    def plan_ids(self) -> list[uuid.UUID]:
        return [p.id for p in self.plans]

    @property
    def available(self) -> bool:
        return self.is_available()

    def is_available(self, on: date | None = None) -> bool:
        """Si hoy se puede contratar: activa, dentro de la vigencia y con cupo."""
        on = on or date.today()
        if not self.active:
            return False
        if self.valid_from and on < self.valid_from:
            return False
        if self.valid_to and on > self.valid_to:
            return False
        return self.max_redemptions is None or self.redemptions < self.max_redemptions

    def __repr__(self) -> str:
        return f"<Promotion id={self.id} name={self.name} type={self.discount_type}>"
