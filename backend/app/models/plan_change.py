"""
Cambios de precio o velocidad de un plan o servicio adicional, con su modo de aplicación (Fase 2 de
docs/PLAN_INSTALACION_SERVICIOS.md).

- immediate: el catálogo cambia ya; la velocidad se aplica en MikroTik en segundo plano.
- next_cycle: el catálogo cambia ya (clientes nuevos); cada cliente actual conserva el precio anterior
  hasta el inicio de su siguiente periodo.
- scheduled: el catálogo cambia en `effective_at` (tarea diaria).
- new_clients_only: los clientes actuales conservan el precio anterior hasta `price_locked_until`.

La velocidad de un plan se comparte en MikroTik (perfil PPPoE por plan), así que en next_cycle y
new_clients_only se aplica a todos en el acto; solo el modo scheduled la difiere.
"""
import uuid
from datetime import date, datetime
from typing import Optional

from sqlalchemy import JSON, Date, DateTime, ForeignKey, Integer, String, Uuid, func
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base

APPLY_MODES = ("immediate", "next_cycle", "scheduled", "new_clients_only")
CHANGE_STATUSES = ("scheduled", "applying", "applied", "failed", "cancelled")


class PlanChange(Base):
    __tablename__ = "plan_changes"

    id: Mapped[uuid.UUID] = mapped_column(Uuid(native_uuid=False), primary_key=True, default=uuid.uuid4)
    # "plan" o "service": cuál de las dos referencias está puesta.
    target_type: Mapped[str] = mapped_column(String(10), nullable=False, default="plan")
    plan_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        Uuid(native_uuid=False), ForeignKey("plans.id", ondelete="CASCADE"), nullable=True, index=True
    )
    custom_service_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        Uuid(native_uuid=False), ForeignKey("custom_services.id", ondelete="CASCADE"), nullable=True, index=True
    )
    old_values: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    new_values: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    apply_mode: Mapped[str] = mapped_column(String(20), nullable=False)
    effective_at: Mapped[Optional[date]] = mapped_column(Date, nullable=True)
    price_locked_until: Mapped[Optional[date]] = mapped_column(Date, nullable=True)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="applied", index=True)
    affected_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    locked_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    # Clientes sincronizados en MikroTik y errores (lista de {client, error}).
    synced_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    errors: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    created_by_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        Uuid(native_uuid=False), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_by_name: Mapped[Optional[str]] = mapped_column(String(120), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    applied_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    cancelled_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)

    plan = relationship("Plan")
    custom_service = relationship("CustomService")

    @property
    def target_name(self) -> str | None:
        target = self.plan if self.target_type == "plan" else self.custom_service
        return target.name if target else None
