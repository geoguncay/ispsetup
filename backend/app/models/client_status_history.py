"""
Modelos SQLAlchemy: historial de presencia y calidad de conexión de los clientes.

`client_statuses` solo guarda el último estado; estas tablas conservan la historia para
calcular disponibilidad, cortes y tendencias de latencia (docs/PLAN_ESTADISTICAS_CLIENTE.md, fase 1):

  - `client_status_samples`: una fila por cliente y ronda del worker `client_presence` (cada minuto).
    Retención corta (RAW_RETENTION_DAYS).
  - `client_status_rollups`: resumen por hora y por día calculado desde las muestras.
  - `client_outages`: cortes atribuibles al cliente (fuera de línea sin estar suspendido).
  - `client_health_daily`: puntaje de salud y alertas por día (fase 4; tarea client_health).

Estados de una muestra:
  online     en línea (PPP activo, ARP vivo, respondió al ping o visto hace menos del margen)
  offline    fuera de línea con evidencia (ya se le había visto, o PPP es definitivo)
  suspended  el cliente está suspendido: no cuenta para la disponibilidad
  unknown    sin dato: el router no respondió o nunca se ha visto al cliente
"""
import uuid
from datetime import date, datetime

from sqlalchemy import (
    JSON,
    Date,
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

STATE_ONLINE = "online"
STATE_OFFLINE = "offline"
STATE_SUSPENDED = "suspended"
STATE_UNKNOWN = "unknown"

# Días de muestras crudas. Cubre de sobra el cálculo del resumen diario y deja una semana de detalle.
RAW_RETENTION_DAYS = 8
# Días de puntaje de salud diario.
HEALTH_RETENTION_DAYS = 400
# Días de resumen horario; el diario se conserva indefinidamente.
HOURLY_RETENTION_DAYS = 90


class ClientStatusSample(Base):
    """Estado de un cliente en una ronda del worker de presencia."""
    __tablename__ = "client_status_samples"

    client_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(native_uuid=False), ForeignKey("clients.id", ondelete="CASCADE"), nullable=False
    )
    timestamp: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    state: Mapped[str] = mapped_column(String(10), nullable=False)
    # Solo si se le pingueó en esta ronda (el ping se reparte entre rondas).
    latency_ms: Mapped[float | None] = mapped_column(Float, nullable=True)
    packet_loss: Mapped[int | None] = mapped_column(Integer, nullable=True)  # %
    jitter_ms: Mapped[float | None] = mapped_column(Float, nullable=True)

    __table_args__ = (
        PrimaryKeyConstraint("client_id", "timestamp"),
        Index("ix_client_status_samples_ts", "timestamp"),
    )


class ClientStatusRollup(Base):
    """
    Resumen por intervalo (`resolution` en segundos: 3600 o 86400; `bucket` = inicio en UTC).
    Los contadores de estado son rondas (≈ minutos). Las medias se calculan al leer:
    latencia media = latency_sum / ping_count; disponibilidad = online / (online + offline).
    """
    __tablename__ = "client_status_rollups"

    resolution: Mapped[int] = mapped_column(Integer, nullable=False)
    bucket: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    client_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(native_uuid=False), ForeignKey("clients.id", ondelete="CASCADE"), nullable=False
    )
    rounds_online: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    rounds_offline: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    rounds_suspended: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    rounds_unknown: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    # Pings con respuesta (latencia medida) y pings totales (para la pérdida media).
    ping_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    latency_sum: Mapped[float] = mapped_column(Float, nullable=False, default=0, server_default="0")
    latency_max: Mapped[float | None] = mapped_column(Float, nullable=True)
    latency_p95: Mapped[float | None] = mapped_column(Float, nullable=True)
    loss_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    loss_sum: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    jitter_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    jitter_sum: Mapped[float] = mapped_column(Float, nullable=False, default=0, server_default="0")

    __table_args__ = (
        PrimaryKeyConstraint("resolution", "bucket", "client_id"),
        Index("ix_client_status_rollups_client", "client_id", "resolution", "bucket"),
    )


class ClientOutage(Base):
    """Corte del cliente: desde que pasa a fuera de línea hasta que vuelve (o lo suspenden)."""
    __tablename__ = "client_outages"

    id: Mapped[uuid.UUID] = mapped_column(Uuid(native_uuid=False), primary_key=True, default=uuid.uuid4)
    client_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(native_uuid=False), ForeignKey("clients.id", ondelete="CASCADE"), nullable=False
    )
    router_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(native_uuid=False), ForeignKey("routers.id", ondelete="SET NULL"), nullable=True
    )
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    duration_seconds: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # Cómo terminó: "online" (volvió) | "suspended" (se suspendió estando caído). None = en curso.
    end_reason: Mapped[str | None] = mapped_column(String(10), nullable=True)

    __table_args__ = (
        Index("ix_client_outages_client", "client_id", "started_at"),
        Index("ix_client_outages_open", "client_id", "ended_at"),
    )


class ClientHealthDaily(Base):
    """Puntaje de salud de un cliente por día (local), con su desglose y las alertas de ese día."""
    __tablename__ = "client_health_daily"

    client_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(native_uuid=False), ForeignKey("clients.id", ondelete="CASCADE"), nullable=False
    )
    day: Mapped[date] = mapped_column(Date, nullable=False)
    score: Mapped[float] = mapped_column(Float, nullable=False)
    level: Mapped[str] = mapped_column(String(10), nullable=False)  # "good" | "fair" | "poor"
    components: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    alerts: Mapped[list | None] = mapped_column(JSON, nullable=True)
    alert_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    computed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)

    __table_args__ = (
        PrimaryKeyConstraint("client_id", "day"),
        Index("ix_client_health_daily_day", "day", "level"),
    )
