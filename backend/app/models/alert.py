"""
Modelos SQLAlchemy de alertas: AlertRule (reglas configurables), AlertEvent (historial),
AlertNote (notas de seguimiento) y BackupRun (registro de respaldos del sistema y de routers).

- Las alertas de conectividad de routers y balanceadores (caído, sin Internet, WAN degradada,
  operando por WAN de respaldo) las genera `services/notifications/alert_engine.py` a partir de
  los health checks; se configuran por equipo (`alert_config`) y no usan `AlertRule`.
- El resto (consumo, saturación, APs, salud de equipos, respaldos) son `AlertRule` que evalúa
  cada minuto `workers/alerts.py`.

Cada incidencia es un `AlertEvent` abierto (`resolved_at` nulo) identificado por `dedup_key`;
a lo sumo hay uno abierto por clave. `timeline` guarda sus cambios de estado y el seguimiento
técnico (tomada, notas, revisada) vive en columnas propias y en `AlertNote`.
"""
import uuid
from datetime import datetime

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    Uuid,
    func,
    true,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base

# ── Tipos de regla ────────────────────────────────────────────────────────────
RULE_CLIENT_HIGH_USAGE = "client_high_usage"    # % del plan (alto)
RULE_LINK_SATURATION = "link_saturation"        # % de la capacidad del router (alto)
RULE_AP_DOWN = "ap_down"                        # AP sin respuesta SNMP ≥ duración
RULE_AP_LOW_SIGNAL = "ap_low_signal"            # dBm (bajo)
RULE_AP_LOW_CCQ = "ap_low_ccq"                  # % (bajo)
RULE_AP_STATIONS_DROP = "ap_stations_drop"      # % de caída de estaciones
RULE_DEVICE_CPU = "device_cpu"                  # % CPU del router (alto)
RULE_DEVICE_MEMORY = "device_memory"            # % memoria usada (alto)
RULE_DEVICE_TEMPERATURE = "device_temperature"  # °C (alto)
RULE_DEVICE_DISK = "device_disk"                # % disco usado (alto)
RULE_BACKUP_SYSTEM = "backup_system"            # horas sin respaldo correcto de la BD
RULE_BACKUP_ROUTER = "backup_router"            # horas sin respaldo correcto de la config del router

RULE_TYPES = (
    RULE_CLIENT_HIGH_USAGE, RULE_LINK_SATURATION,
    RULE_AP_DOWN, RULE_AP_LOW_SIGNAL, RULE_AP_LOW_CCQ, RULE_AP_STATIONS_DROP,
    RULE_DEVICE_CPU, RULE_DEVICE_MEMORY, RULE_DEVICE_TEMPERATURE, RULE_DEVICE_DISK,
    RULE_BACKUP_SYSTEM, RULE_BACKUP_ROUTER,
)

# Canales de notificación
CHANNEL_IN_APP = "ispsetup"
CHANNEL_TELEGRAM = "telegram"
CHANNEL_EMAIL = "email"
CHANNEL_WEBHOOK = "webhook"
EXTERNAL_CHANNELS = (CHANNEL_TELEGRAM, CHANNEL_EMAIL, CHANNEL_WEBHOOK)
CHANNELS = (CHANNEL_IN_APP, CHANNEL_TELEGRAM, CHANNEL_EMAIL, CHANNEL_WEBHOOK)

SEVERITY_CRITICAL = "critical"
SEVERITY_WARNING = "warning"
SEVERITY_INFO = "info"

# Seguimiento técnico de un evento
REVIEW_PENDING = "pending"
REVIEW_IN_PROGRESS = "in_progress"
REVIEW_DONE = "reviewed"
REVIEW_STATES = (REVIEW_PENDING, REVIEW_IN_PROGRESS, REVIEW_DONE)


class AlertRule(Base):
    __tablename__ = "alert_rules"

    id: Mapped[uuid.UUID] = mapped_column(Uuid(native_uuid=False), primary_key=True, default=uuid.uuid4)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    rule_type: Mapped[str] = mapped_column(String(40), nullable=False)
    # Umbral en la unidad del tipo: %, dBm, °C u horas (ver RULE_* arriba).
    threshold: Mapped[int] = mapped_column(Integer, nullable=False, default=90)
    # Ventana sostenida (o minutos caído en `ap_down`); 0 = inmediato.
    duration_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=5)
    # Solo tráfico: "down" (bajada), "up" (subida) o "both".
    direction: Mapped[str] = mapped_column(String(10), nullable=False, default="down")
    # None = todos los routers (en APs: los APs de ese router).
    router_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(native_uuid=False), ForeignKey("routers.id", ondelete="CASCADE"), nullable=True
    )
    # Subconjunto de CHANNELS; vacío = solo se registra en el historial.
    channels: Mapped[list | None] = mapped_column(JSON, nullable=True)
    notify_recovery: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default=true())
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default=true())
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )

    def __repr__(self) -> str:
        return f"<AlertRule {self.name} type={self.rule_type} threshold={self.threshold}>"


class AlertEvent(Base):
    __tablename__ = "alert_events"

    id: Mapped[uuid.UUID] = mapped_column(Uuid(native_uuid=False), primary_key=True, default=uuid.uuid4)
    rule_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(native_uuid=False), ForeignKey("alert_rules.id", ondelete="SET NULL"), nullable=True
    )
    # router_down | lb_down | no_internet | wan_degraded | wan_failover | RULE_TYPES
    alert_type: Mapped[str] = mapped_column(String(40), nullable=False)
    severity: Mapped[str] = mapped_column(String(20), nullable=False, default=SEVERITY_WARNING)
    # Router | LoadBalancer | AccessPoint | Client | System
    entity_type: Mapped[str] = mapped_column(String(30), nullable=False)
    entity_id: Mapped[str] = mapped_column(String(64), nullable=False)
    entity_name: Mapped[str] = mapped_column(String(200), nullable=False, default="")
    dedup_key: Mapped[str] = mapped_column(String(200), nullable=False)
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    message: Mapped[str | None] = mapped_column(Text, nullable=True)
    details: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    # [{"at": iso, "label": str, "severity": str}] — cambios de estado, incluida la recuperación.
    timeline: Mapped[list | None] = mapped_column(JSON, nullable=True)
    notified: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    last_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # "Tomada por": el técnico que se hace cargo.
    acknowledged_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    acknowledged_by: Mapped[str | None] = mapped_column(String(120), nullable=True)
    review_status: Mapped[str] = mapped_column(String(20), nullable=False, default=REVIEW_PENDING,
                                               server_default=REVIEW_PENDING)
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    reviewed_by: Mapped[str | None] = mapped_column(String(120), nullable=True)
    review_note: Mapped[str | None] = mapped_column(Text, nullable=True)

    __table_args__ = (
        Index("ix_alert_events_dedup_open", "dedup_key", "resolved_at"),
        Index("ix_alert_events_started", "started_at"),
    )

    def __repr__(self) -> str:
        state = "abierta" if self.resolved_at is None else "resuelta"
        return f"<AlertEvent {self.alert_type} {self.entity_name} {state}>"


class AlertNote(Base):
    __tablename__ = "alert_notes"

    id: Mapped[uuid.UUID] = mapped_column(Uuid(native_uuid=False), primary_key=True, default=uuid.uuid4)
    event_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(native_uuid=False), ForeignKey("alert_events.id", ondelete="CASCADE"), nullable=False, index=True
    )
    user_name: Mapped[str] = mapped_column(String(120), nullable=False)
    text: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)


BACKUP_KIND_SYSTEM = "system"
BACKUP_KIND_ROUTER = "router"


class BackupRun(Base):
    """Un intento de respaldo: base de datos de ISPSETUP (`system`) o configuración de un router."""
    __tablename__ = "backup_runs"

    id: Mapped[uuid.UUID] = mapped_column(Uuid(native_uuid=False), primary_key=True, default=uuid.uuid4)
    kind: Mapped[str] = mapped_column(String(20), nullable=False)
    # Router: id y nombre; sistema: "system".
    target_id: Mapped[str] = mapped_column(String(64), nullable=False)
    target_name: Mapped[str] = mapped_column(String(200), nullable=False)
    status: Mapped[str] = mapped_column(String(10), nullable=False)  # ok | error
    trigger: Mapped[str] = mapped_column(String(10), nullable=False, default="auto")  # auto | manual
    # Ruta relativa a BACKUP_DIR (None si falló o se eliminó por retención).
    filename: Mapped[str | None] = mapped_column(String(300), nullable=True)
    size_bytes: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    # Solo routers: la configuración cambió respecto del respaldo anterior.
    changed: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)

    __table_args__ = (Index("ix_backup_runs_target_created", "kind", "target_id", "created_at"),)
