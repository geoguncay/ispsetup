"""
Modelos SQLAlchemy: estado y muestras SNMP del equipo del cliente (antena/CPE).

Se identifican por (cliente, IP del equipo) y no por la fila de `client_inventory_items`, porque
al editar un cliente su lista de equipos se reemplaza entera (filas nuevas) y se perdería el
historial. Los llena el worker `cpe_snmp`; las muestras se purgan pasados RETENTION_DAYS.
"""
import uuid
from datetime import datetime

from sqlalchemy import (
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
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base

RETENTION_DAYS = 35


class EquipmentSnmpStatus(Base):
    """Última lectura SNMP de un equipo."""
    __tablename__ = "equipment_snmp_status"

    client_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(native_uuid=False), ForeignKey("clients.id", ondelete="CASCADE"), nullable=False
    )
    ip: Mapped[str] = mapped_column(String(45), nullable=False)
    reachable: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=false())
    vendor: Mapped[str | None] = mapped_column(String(20), nullable=True)   # "ubiquiti" | "mikrotik" | "generic"
    sys_descr: Mapped[str | None] = mapped_column(String(255), nullable=True)
    sys_name: Mapped[str | None] = mapped_column(String(120), nullable=True)
    uptime_seconds: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    signal_dbm: Mapped[float | None] = mapped_column(Float, nullable=True)
    noise_dbm: Mapped[float | None] = mapped_column(Float, nullable=True)
    ccq: Mapped[float | None] = mapped_column(Float, nullable=True)          # %
    tx_rate_mbps: Mapped[float | None] = mapped_column(Float, nullable=True)
    rx_rate_mbps: Mapped[float | None] = mapped_column(Float, nullable=True)
    quality: Mapped[int | None] = mapped_column(Integer, nullable=True)      # airMAX quality %
    capacity: Mapped[int | None] = mapped_column(Integer, nullable=True)     # airMAX capacity %
    frequency_mhz: Mapped[int | None] = mapped_column(Integer, nullable=True)
    ssid: Mapped[str | None] = mapped_column(String(64), nullable=True)
    ap_mac: Mapped[str | None] = mapped_column(String(17), nullable=True)
    error: Mapped[str | None] = mapped_column(String(255), nullable=True)
    last_ok_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    checked_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)

    __table_args__ = (PrimaryKeyConstraint("client_id", "ip"),)


class EquipmentSnmpSample(Base):
    """Historial para las gráficas de señal del equipo."""
    __tablename__ = "equipment_snmp_samples"

    client_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(native_uuid=False), ForeignKey("clients.id", ondelete="CASCADE"), nullable=False
    )
    ip: Mapped[str] = mapped_column(String(45), nullable=False)
    timestamp: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    signal_dbm: Mapped[float | None] = mapped_column(Float, nullable=True)
    noise_dbm: Mapped[float | None] = mapped_column(Float, nullable=True)
    ccq: Mapped[float | None] = mapped_column(Float, nullable=True)
    tx_rate_mbps: Mapped[float | None] = mapped_column(Float, nullable=True)
    rx_rate_mbps: Mapped[float | None] = mapped_column(Float, nullable=True)

    __table_args__ = (
        PrimaryKeyConstraint("client_id", "ip", "timestamp"),
        Index("ix_equipment_snmp_samples_ts", "timestamp"),
    )
