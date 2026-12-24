"""
Modelo SQLAlchemy: AppUsageSample — bytes por (router, cliente, app) en cada sondeo.

Tabla particionada por mes igual que `traffic_samples`. Sin clave primaria en la base: las filas se
identifican por (router, cliente, app, instante). `rx_bytes`/`tx_bytes` son deltas del tick, así que
se pueden sumar en cualquier periodo.
"""
import uuid
from datetime import datetime

from sqlalchemy import BigInteger, DateTime, ForeignKey, Index, String, Uuid
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base


class AppUsageSample(Base):
    __tablename__ = "app_usage_samples"

    router_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(native_uuid=False), ForeignKey("routers.id", ondelete="CASCADE"), nullable=False
    )
    client_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(native_uuid=False), ForeignKey("clients.id", ondelete="CASCADE"), nullable=True
    )
    ip_address: Mapped[str | None] = mapped_column(String(45), nullable=True)
    device_mac: Mapped[str | None] = mapped_column(String(17), nullable=True)
    app: Mapped[str] = mapped_column(String(60), nullable=False)
    category: Mapped[str] = mapped_column(String(40), nullable=False)
    rx_bytes: Mapped[int] = mapped_column(BigInteger, default=0, nullable=False)  # descarga del tick
    tx_bytes: Mapped[int] = mapped_column(BigInteger, default=0, nullable=False)  # subida del tick
    timestamp: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)

    # Sin PK en la base (como traffic_samples): ver nota en el docstring del módulo.
    __mapper_args__ = {"primary_key": [router_id, client_id, ip_address, app, timestamp]}

    __table_args__ = (
        Index("ix_app_usage_router_ts", "router_id", "timestamp"),
        Index("ix_app_usage_client_ts", "client_id", "timestamp"),
        Index("ix_app_usage_router_ip_ts", "router_id", "ip_address", "timestamp"),
        {"postgresql_partition_by": "RANGE (timestamp)"},
    )

    router = relationship("Router")
    client = relationship("Client")

    def __repr__(self) -> str:
        return f"<AppUsageSample app={self.app} client={self.client_id} ts={self.timestamp}>"
