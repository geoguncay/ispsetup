"""
Modelo SQLAlchemy: TrafficSample
"""
import uuid
from datetime import datetime

from sqlalchemy import BigInteger, DateTime, ForeignKey, Index, String, Uuid
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base


class TrafficSample(Base):
    __tablename__ = "traffic_samples"

    router_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(native_uuid=False), ForeignKey("routers.id", ondelete="CASCADE"), nullable=False
    )
    client_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(native_uuid=False), ForeignKey("clients.id", ondelete="CASCADE"), nullable=True
    )
    # IP observada en el router. Se conserva también antes de que exista un cliente
    # asignado, para poder mostrar y atribuir después ese tráfico.
    ip_address: Mapped[str | None] = mapped_column(String(45), nullable=True)
    device_mac: Mapped[str | None] = mapped_column(String(17), nullable=True)
    interface_name: Mapped[str | None] = mapped_column(
        String(100), nullable=True
    )
    rx_bytes: Mapped[int] = mapped_column(BigInteger, default=0, nullable=False)
    tx_bytes: Mapped[int] = mapped_column(BigInteger, default=0, nullable=False)
    # Volumen transferido desde la muestra anterior. A diferencia de rx_bytes/tx_bytes,
    # estos valores no son contadores acumulados del router y se pueden sumar.
    rx_delta_bytes: Mapped[int] = mapped_column(BigInteger, default=0, nullable=False)
    tx_delta_bytes: Mapped[int] = mapped_column(BigInteger, default=0, nullable=False)
    rx_rate: Mapped[int] = mapped_column(BigInteger, default=0, nullable=False)  # bps
    tx_rate: Mapped[int] = mapped_column(BigInteger, default=0, nullable=False)  # bps
    timestamp: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False
    )

    # Sin clave primaria en la base (migración 0006_traffic_samples_no_pk): el UUID aleatorio
    # de la PK anterior era el índice más caro de mantener (inserciones en posiciones al azar) y
    # ninguna consulta lo usa. Las filas se identifican por (router, cliente/interfaz, instante).
    # El mapper necesita alguna clave lógica; no existe como restricción.
    __mapper_args__ = {"primary_key": [router_id, client_id, ip_address, interface_name, timestamp]}

    __table_args__ = (
        # Consultas por cliente/router + rango de tiempo (migración 0002_traffic_indexes).
        Index("ix_traffic_samples_client_ts", "client_id", "timestamp"),
        Index("ix_traffic_samples_router_ts", "router_id", "timestamp"),
        Index("ix_traffic_samples_router_ip_ts", "router_id", "ip_address", "timestamp"),
        Index("ix_traffic_samples_ts_brin", "timestamp", postgresql_using="brin"),
        {
            "postgresql_partition_by": "RANGE (timestamp)",
        }
    )

    # Relaciones
    router = relationship("Router")
    client = relationship("Client")

    def __repr__(self) -> str:
        client_part = f"client={self.client_id}" if self.client_id else f"iface={self.interface_name}"
        return f"<TrafficSample {client_part} rx_rate={self.rx_rate} tx_rate={self.tx_rate} ts={self.timestamp}>"
