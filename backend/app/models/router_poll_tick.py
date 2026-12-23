"""
Modelo SQLAlchemy: RouterPollTick

Latido del sondeo de tráfico: una fila por router y por tick de `poll_traffic`, también
cuando el sondeo falla. Permite distinguir «cliente sin tráfico» (router con tick ok y sin
fila del cliente) de «sin datos» (sin tick o con ok = false). Diseño en
docs/PLAN_ALMACENAMIENTO_TRAFICO.md, sección 4.
"""
import uuid
from datetime import datetime

from sqlalchemy import (
    Boolean,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    PrimaryKeyConstraint,
    String,
    Uuid,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class RouterPollTick(Base):
    __tablename__ = "router_poll_ticks"

    timestamp: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    router_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(native_uuid=False), ForeignKey("routers.id", ondelete="CASCADE"), nullable=False
    )
    # El sondeo por API terminó y devolvió datos de clientes (o el modo no los pide).
    ok: Mapped[bool] = mapped_column(Boolean, nullable=False)
    # Solo routers en modo traffic_flow: el colector vio flujos del router hace poco.
    # NULL = no aplica o no se pudo comprobar (no se afirma nada).
    flow_ok: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    duration_ms: Mapped[int | None] = mapped_column(Integer, nullable=True)
    error: Mapped[str | None] = mapped_column(String(40), nullable=True)

    __table_args__ = (
        PrimaryKeyConstraint("timestamp", "router_id"),
        Index("ix_router_poll_ticks_router_ts", "router_id", "timestamp"),
        {"postgresql_partition_by": "RANGE (timestamp)"},
    )
