"""
Modelos SQLAlchemy: agregados (rollups) de tráfico. Fase 3 de docs/PLAN_ALMACENAMIENTO_TRAFICO.md.

`resolution` es el tamaño del intervalo en segundos (300 = 5 min, 3600 = 1 h, 86400 = 1 día) y `bucket` su
inicio (UTC, alineado al múltiplo de la resolución). Un bucket cerrado es inmutable salvo
que se recalcule (las tareas son idempotentes: INSERT ... ON CONFLICT DO UPDATE).

Los bytes son sumas de deltas (sumables entre buckets). De las tasas se guarda la SUMA y el
número de ticks (no el promedio, que no es sumable); el promedio se calcula al leer.
"""
import uuid
from datetime import datetime

from sqlalchemy import (
    BigInteger,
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

RES_5M = 300
RES_1H = 3600
RES_1D = 86400  # el día sigue TRAFFIC_ROLLUP_DAY_OFFSET_MINUTES (hora local fija)


class TrafficClientRollup(Base):
    """Consumo y tasas de un cliente por intervalo."""
    __tablename__ = "traffic_client_rollups"

    resolution: Mapped[int] = mapped_column(Integer, nullable=False)
    bucket: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    client_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(native_uuid=False), ForeignKey("clients.id", ondelete="CASCADE"), nullable=False
    )
    rx_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0, server_default="0")
    tx_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0, server_default="0")
    rx_rate_sum: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0, server_default="0")
    tx_rate_sum: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0, server_default="0")
    rx_rate_max: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0, server_default="0")
    tx_rate_max: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0, server_default="0")
    # Filas (muestras) del cliente en el intervalo.
    samples: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")

    __table_args__ = (
        PrimaryKeyConstraint("resolution", "bucket", "client_id"),
        Index("ix_traffic_client_rollups_client", "client_id", "resolution", "bucket"),
    )


class TrafficRouterRollup(Base):
    """Suma de todos los clientes de un router por intervalo, más los ticks de cobertura."""
    __tablename__ = "traffic_router_rollups"

    resolution: Mapped[int] = mapped_column(Integer, nullable=False)
    bucket: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    router_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(native_uuid=False), ForeignKey("routers.id", ondelete="CASCADE"), nullable=False
    )
    rx_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0, server_default="0")
    tx_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0, server_default="0")
    # Suma sobre todos los clientes y ticks de la tasa; el promedio = rate_sum / denominador.
    rx_rate_sum: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0, server_default="0")
    tx_rate_sum: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0, server_default="0")
    # Máximo de la tasa TOTAL del router en un tick (suma de sus clientes en ese tick).
    rx_rate_max: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0, server_default="0")
    tx_rate_max: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0, server_default="0")
    # Ticks distintos con filas de clientes (existe aunque no haya latido: datos históricos).
    ticks_with_data: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    # Ticks con cobertura (latido ok y NetFlow ok). 0 antes de que existiera el latido.
    ticks_ok: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")

    __table_args__ = (
        PrimaryKeyConstraint("resolution", "bucket", "router_id"),
        Index("ix_traffic_router_rollups_router", "router_id", "resolution", "bucket"),
    )


class TrafficRollupState(Base):
    """Marca de agua por resolución: todo bucket anterior a `watermark` está calculado."""
    __tablename__ = "traffic_rollup_state"

    key: Mapped[str] = mapped_column(String(20), primary_key=True)
    watermark: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
