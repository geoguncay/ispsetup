"""
Modelo SQLAlchemy: ClientStatus

Estado de conexión de un cliente visto desde su router (una fila por cliente, se sobrescribe en
cada ronda del worker `client_presence`). No requiere configurar nada en el equipo del cliente:
todo sale de `/ppp/active`, `/ip/arp`, `/ip/dhcp-server/lease` y `/ping` del MikroTik.
"""
import uuid
from datetime import datetime

from sqlalchemy import Boolean, DateTime, Float, ForeignKey, Integer, String, Uuid, false
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base


class ClientStatus(Base):
    __tablename__ = "client_statuses"

    client_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(native_uuid=False), ForeignKey("clients.id", ondelete="CASCADE"), primary_key=True
    )
    router_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(native_uuid=False), ForeignKey("routers.id", ondelete="SET NULL"), nullable=True, index=True
    )
    online: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=false())
    # Cómo se le vio en línea la última vez: "ppp" | "arp" | "ping".
    source: Mapped[str | None] = mapped_column(String(10), nullable=True)
    ip_detected: Mapped[str | None] = mapped_column(String(45), nullable=True)
    mac_detected: Mapped[str | None] = mapped_column(String(17), nullable=True)
    # La MAC vista en el router no coincide con la registrada en la IP estática del cliente.
    mac_mismatch: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=false())
    latency_ms: Mapped[float | None] = mapped_column(Float, nullable=True)
    packet_loss: Mapped[int | None] = mapped_column(Integer, nullable=True)  # %
    # Variación media entre RTT consecutivos del último ping (ms).
    jitter_ms: Mapped[float | None] = mapped_column(Float, nullable=True)
    last_seen_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_ping_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Desde cuándo está fuera de línea (None si está en línea o nunca se le vio).
    offline_since: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    checked_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)

    client = relationship("Client", back_populates="connection_status")

    def __repr__(self) -> str:
        return f"<ClientStatus client={self.client_id} online={self.online} source={self.source}>"
