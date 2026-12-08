"""
Resumen por hora de las muestras de interfaces de los balanceadores.

Las muestras crudas (cada 5 s) solo se conservan unos días; este resumen es lo que
alimenta las estadísticas de periodos largos.
"""
import uuid
from datetime import datetime

from sqlalchemy import BigInteger, DateTime, ForeignKey, Integer, String, Uuid
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class LoadBalancerInterfaceHourly(Base):
    __tablename__ = "lb_interface_hourly"

    load_balancer_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(native_uuid=False), ForeignKey("load_balancers.id", ondelete="CASCADE"), primary_key=True
    )
    interface_name: Mapped[str] = mapped_column(String(100), primary_key=True)
    hour: Mapped[datetime] = mapped_column(DateTime(timezone=True), primary_key=True, index=True)

    samples: Mapped[int] = mapped_column(Integer, nullable=False)
    running_samples: Mapped[int] = mapped_column(Integer, nullable=False)
    disabled_samples: Mapped[int] = mapped_column(Integer, nullable=False)
    # Consumo real de la hora (diferencia de contadores), no el contador acumulado.
    rx_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False)
    tx_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False)
    rx_rate_avg: Mapped[int] = mapped_column(BigInteger, nullable=False)  # bps
    tx_rate_avg: Mapped[int] = mapped_column(BigInteger, nullable=False)  # bps
    rx_rate_max: Mapped[int] = mapped_column(BigInteger, nullable=False)  # bps
    tx_rate_max: Mapped[int] = mapped_column(BigInteger, nullable=False)  # bps
