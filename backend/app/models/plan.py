"""
Modelo SQLAlchemy: Plan
"""
import uuid
from datetime import datetime

from sqlalchemy import (
    Boolean,
    DateTime,
    ForeignKey,
    Integer,
    Numeric,
    String,
    Uuid,
    false,
    func,
    true,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base


class Plan(Base):
    __tablename__ = "plans"

    id: Mapped[uuid.UUID] = mapped_column(
        Uuid(native_uuid=False), primary_key=True, default=uuid.uuid4
    )
    name: Mapped[str] = mapped_column(String(120), nullable=False, unique=True)
    speed_down_mbps: Mapped[int] = mapped_column(Integer, nullable=False)
    speed_up_mbps: Mapped[int] = mapped_column(Integer, nullable=False)
    price: Mapped[float] = mapped_column(Numeric(10, 2), nullable=False)
    # True: `price` ya incluye el impuesto; False: es la base y se suma la tasa fiscal global.
    price_includes_tax: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default=true())
    description: Mapped[str | None] = mapped_column(String(255), nullable=True)
    speed_down_kbps: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    speed_up_kbps: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    burst_threshold_up_kbps: Mapped[int | None] = mapped_column(Integer, nullable=True)
    burst_threshold_down_kbps: Mapped[int | None] = mapped_column(Integer, nullable=True)
    burst_limit_up_kbps: Mapped[int | None] = mapped_column(Integer, nullable=True)
    burst_limit_down_kbps: Mapped[int | None] = mapped_column(Integer, nullable=True)
    burst_time_seconds: Mapped[int | None] = mapped_column(Integer, nullable=True)
    address_list: Mapped[str | None] = mapped_column(String(100), nullable=True)
    parent: Mapped[str | None] = mapped_column(String(100), nullable=True)
    # Reducción de velocidad por consumo (FUP / política de uso justo).
    # Solo almacena la política; la aplicación automática (monitoreo de consumo +
    # sincronización de la cola reducida en MikroTik) no está implementada todavía.
    # Importante: `fup_threshold_gb` se evalúa sobre el consumo acumulado DENTRO
    # del ciclo de facturación mensual del cliente (no acumulado histórico); el
    # motor que se implemente debe reiniciar el conteo en cada ciclo nuevo.
    fup_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    fup_threshold_gb: Mapped[float | None] = mapped_column(Numeric(10, 2), nullable=True)
    fup_reduction_type: Mapped[str | None] = mapped_column(String(20), nullable=True)  # 'percentage' | 'fixed'
    fup_reduction_percent: Mapped[float | None] = mapped_column(Numeric(5, 2), nullable=True)
    fup_reduction_down_kbps: Mapped[int | None] = mapped_column(Integer, nullable=True)
    fup_reduction_up_kbps: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # Catálogo comercial.
    # status: "active" (se ofrece), "discontinued" (no se ofrece a nuevos; sus clientes lo conservan),
    # "hidden" (solo lo asigna un administrador: planes corporativos o a medida).
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="active", server_default="active")
    category: Mapped[str] = mapped_column(String(20), nullable=False, default="residential", server_default="residential")
    medium: Mapped[str | None] = mapped_column(String(10), nullable=True)  # "fiber" | "radio" | None (ambos)
    commitment_months: Mapped[int | None] = mapped_column(Integer, nullable=True)
    default_installation_type_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(native_uuid=False), ForeignKey("installation_types.id", ondelete="SET NULL"), nullable=True
    )
    # Cargo por reconexión tras suspensión por mora: None = valor de Ajustes; 0 = no cobra.
    reconnection_fee: Mapped[float | None] = mapped_column(Numeric(10, 2), nullable=True)
    # Tasa de impuesto propia; None = tasa global (Ajustes > Fiscal).
    tax_rate: Mapped[float | None] = mapped_column(Numeric(5, 2), nullable=True)
    sri_code: Mapped[str | None] = mapped_column(String(25), nullable=True)
    sort_order: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    highlight: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=false())
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    # Relación a ClientPlan
    client_plans = relationship("ClientPlan", back_populates="plan", cascade="all, delete-orphan")
    default_installation_type = relationship("InstallationType", foreign_keys=[default_installation_type_id])

    @property
    def default_installation_type_name(self) -> str | None:
        return self.default_installation_type.name if self.default_installation_type else None

    @property
    def active_clients(self) -> int:
        return sum(1 for cp in self.client_plans if cp.estado == "activo")

    @property
    def suspended_clients(self) -> int:
        return sum(1 for cp in self.client_plans if cp.estado == "suspendido")

    def __repr__(self) -> str:
        return f"<Plan id={self.id} name={self.name} price={self.price}>"
