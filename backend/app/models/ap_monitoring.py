"""
Modelos SQLAlchemy: estado SNMP, muestras históricas y caídas de los APs (PtP y PtMP).
"""
import uuid
from datetime import datetime

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    PrimaryKeyConstraint,
    String,
    Uuid,
    false,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base

AP_SNMP_RETENTION_DAYS = 35


class AccessPointSnmpStatus(Base):
    """Última lectura SNMP / conectividad de un punto de acceso."""

    __tablename__ = "ap_snmp_status"

    ap_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(native_uuid=False),
        ForeignKey("map_access_points.id", ondelete="CASCADE"),
        primary_key=True,
    )
    # "online" | "offline" | "degraded" | "unknown"
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="unknown", server_default="unknown")
    reachable: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=false())
    vendor_detected: Mapped[str | None] = mapped_column(String(20), nullable=True)
    sys_descr: Mapped[str | None] = mapped_column(String(255), nullable=True)
    sys_name: Mapped[str | None] = mapped_column(String(120), nullable=True)
    firmware: Mapped[str | None] = mapped_column(String(120), nullable=True)
    uptime_seconds: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    cpu_load: Mapped[float | None] = mapped_column(Float, nullable=True)
    memory_used_pct: Mapped[float | None] = mapped_column(Float, nullable=True)

    # Métricas inalámbricas
    signal_dbm: Mapped[float | None] = mapped_column(Float, nullable=True)
    noise_dbm: Mapped[float | None] = mapped_column(Float, nullable=True)
    ccq: Mapped[float | None] = mapped_column(Float, nullable=True)
    tx_rate_mbps: Mapped[float | None] = mapped_column(Float, nullable=True)
    rx_rate_mbps: Mapped[float | None] = mapped_column(Float, nullable=True)
    airmax_quality: Mapped[int | None] = mapped_column(Integer, nullable=True)
    airmax_capacity: Mapped[int | None] = mapped_column(Integer, nullable=True)
    frequency_mhz: Mapped[int | None] = mapped_column(Integer, nullable=True)
    channel_width_mhz: Mapped[int | None] = mapped_column(Integer, nullable=True)
    ssid_detected: Mapped[str | None] = mapped_column(String(64), nullable=True)
    mac_detected: Mapped[str | None] = mapped_column(String(17), nullable=True)
    connected_stations: Mapped[int | None] = mapped_column(Integer, nullable=True)

    # Throughput de interfaz (bps calculados por delta de octetos entre sondeos)
    tx_bps: Mapped[float | None] = mapped_column(Float, nullable=True)
    rx_bps: Mapped[float | None] = mapped_column(Float, nullable=True)
    last_if_in_octets: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    last_if_out_octets: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    last_if_ts: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    # Snapshot de estaciones conectadas leídas por SNMP
    stations_json: Mapped[list | None] = mapped_column(JSON, nullable=True)

    error: Mapped[str | None] = mapped_column(String(255), nullable=True)
    last_ok_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    checked_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)

    access_point = relationship("MapAccessPoint", back_populates="snmp_status")


class AccessPointSnmpSample(Base):
    """Serie histórica para gráficas de señal, CCQ, estaciones y tráfico del AP."""

    __tablename__ = "ap_snmp_samples"

    ap_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(native_uuid=False),
        ForeignKey("map_access_points.id", ondelete="CASCADE"),
        nullable=False,
    )
    timestamp: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    reachable: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    signal_dbm: Mapped[float | None] = mapped_column(Float, nullable=True)
    noise_dbm: Mapped[float | None] = mapped_column(Float, nullable=True)
    ccq: Mapped[float | None] = mapped_column(Float, nullable=True)
    tx_rate_mbps: Mapped[float | None] = mapped_column(Float, nullable=True)
    rx_rate_mbps: Mapped[float | None] = mapped_column(Float, nullable=True)
    connected_stations: Mapped[int | None] = mapped_column(Integer, nullable=True)
    tx_bps: Mapped[float | None] = mapped_column(Float, nullable=True)
    rx_bps: Mapped[float | None] = mapped_column(Float, nullable=True)
    cpu_load: Mapped[float | None] = mapped_column(Float, nullable=True)

    access_point = relationship("MapAccessPoint", back_populates="snmp_samples")

    __table_args__ = (
        PrimaryKeyConstraint("ap_id", "timestamp"),
        Index("ix_ap_snmp_samples_ts", "timestamp"),
    )


class AccessPointOutage(Base):
    """Registro de caídas de un AP (transiciones online -> offline -> online)."""

    __tablename__ = "ap_outages"

    id: Mapped[uuid.UUID] = mapped_column(
        Uuid(native_uuid=False), primary_key=True, default=uuid.uuid4
    )
    ap_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(native_uuid=False),
        ForeignKey("map_access_points.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    duration_seconds: Mapped[int | None] = mapped_column(Integer, nullable=True)
    reason: Mapped[str | None] = mapped_column(String(255), nullable=True)

    access_point = relationship("MapAccessPoint", back_populates="outages")
