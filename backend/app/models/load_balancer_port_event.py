"""
Modelo SQLAlchemy: LoadBalancerPortEvent — historial de cambios de estado de los
puertos de un balanceador (enlace físico caído/restablecido, puerto
deshabilitado/habilitado), detectados por la tarea `poll_lb_interfaces`.
"""
import uuid
from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, Integer, String, Text, Uuid, func
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base

# Detectados por sondeo (app.workers.lb_traffic.detect_port_events): link_down, link_up,
# disabled, enabled, ip_changed, gateway_changed.
# Por cambios de configuración (services.load_balancer.config_events): link_added,
# link_removed, link_updated, algorithm_changed, lan_added, lan_removed, lan_updated.
PORT_EVENT_TYPES = (
    "link_down", "link_up", "disabled", "enabled", "ip_changed", "gateway_changed",
    "link_added", "link_removed", "link_updated", "algorithm_changed",
    "lan_added", "lan_removed", "lan_updated",
)


class LoadBalancerPortEvent(Base):
    __tablename__ = "load_balancer_port_events"

    id: Mapped[uuid.UUID] = mapped_column(
        Uuid(native_uuid=False), primary_key=True, default=uuid.uuid4
    )
    load_balancer_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(native_uuid=False), ForeignKey("load_balancers.id", ondelete="CASCADE"), nullable=False, index=True
    )
    interface_name: Mapped[str] = mapped_column(String(100), nullable=False)
    event_type: Mapped[str] = mapped_column(String(20), nullable=False)
    # Solo en link_up / enabled: segundos que el puerto estuvo caído / deshabilitado.
    duration_seconds: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # Texto legible del cambio (p. ej. "10.0.0.5 → 10.0.0.9"); None en caídas/recuperaciones.
    detail: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Usuario que hizo el cambio, para eventos de configuración; None en eventos detectados por sondeo.
    actor_name: Mapped[str | None] = mapped_column(String(150), nullable=True)

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False, index=True
    )

    load_balancer = relationship("LoadBalancer", back_populates="port_events")

    def __repr__(self) -> str:
        return (
            f"<LoadBalancerPortEvent lb={self.load_balancer_id} "
            f"iface={self.interface_name} event={self.event_type}>"
        )
