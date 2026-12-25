"""
Modelo SQLAlchemy: LoadBalancerResourceSample

Una muestra por balanceador y por minuto con el estado del equipo (CPU, memoria, disco,
temperatura) y concesiones DHCP activas. Alimenta las gráficas de Estado del equipo en
Estadísticas; se purga pasados RETENTION_DAYS.
"""
import uuid
from datetime import datetime

from sqlalchemy import (
    BigInteger,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    PrimaryKeyConstraint,
    String,
    Uuid,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base
from app.models.router_resource_sample import RETENTION_DAYS

__all__ = ["LoadBalancerResourceSample", "RETENTION_DAYS"]


class LoadBalancerResourceSample(Base):
    __tablename__ = "load_balancer_resource_samples"

    load_balancer_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(native_uuid=False), ForeignKey("load_balancers.id", ondelete="CASCADE"), nullable=False
    )
    timestamp: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    cpu_load: Mapped[int | None] = mapped_column(Integer, nullable=True)            # %
    free_memory: Mapped[int | None] = mapped_column(BigInteger, nullable=True)      # bytes
    total_memory: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    free_disk: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    total_disk: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    temperature: Mapped[float | None] = mapped_column(Float, nullable=True)         # °C
    pppoe_sessions: Mapped[int | None] = mapped_column(Integer, nullable=True)
    dhcp_leases: Mapped[int | None] = mapped_column(Integer, nullable=True)
    latency_ms: Mapped[float | None] = mapped_column(Float, nullable=True)          # ms
    packet_loss: Mapped[int | None] = mapped_column(Integer, nullable=True)         # %
    jitter_ms: Mapped[float | None] = mapped_column(Float, nullable=True)           # ms
    ping_target: Mapped[str | None] = mapped_column(String(64), nullable=True)

    __table_args__ = (
        PrimaryKeyConstraint("load_balancer_id", "timestamp"),
        Index("ix_lb_resource_samples_ts", "timestamp"),
    )
