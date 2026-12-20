"""
Modelo SQLAlchemy: Router (anteriormente Router)
"""
import uuid
from datetime import datetime

from sqlalchemy import JSON, Boolean, DateTime, Float, ForeignKey, Integer, String, Text, Uuid, func
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base


class Router(Base):
    __tablename__ = "routers"

    id: Mapped[uuid.UUID] = mapped_column(
        Uuid(native_uuid=False), primary_key=True, default=uuid.uuid4
    )
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    # Nota: Almacena cualquier dirección IP o host de red (LAN, WAN, VPN, Tailscale, ZeroTier, etc.).
    ip: Mapped[str] = mapped_column(String(45), nullable=False, index=True)
    api_port: Mapped[int] = mapped_column(Integer, nullable=False, default=8728)
    api_username: Mapped[str] = mapped_column(String(120), nullable=False)
    password_enc: Mapped[str] = mapped_column(String(512), nullable=False)  # Fernet cifrado
    # Opciones de conexión a la API de RouterOS, propias de cada equipo.
    api_timeout: Mapped[int] = mapped_column(Integer, nullable=False, default=10, server_default="10")
    api_attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")
    api_ssl: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    api_debug: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    hw_model: Mapped[str | None] = mapped_column(String(120), nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    latitude: Mapped[float | None] = mapped_column(Float, nullable=True)
    longitude: Mapped[float | None] = mapped_column(Float, nullable=True)
    # "Conectado a": equipo aguas arriba del que cuelga este router (topología). Manual.
    # uplink_type: 'load_balancer' | 'router'.
    uplink_type: Mapped[str | None] = mapped_column(String(20), nullable=True)
    uplink_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(native_uuid=False), nullable=True, index=True)
    traffic_monitoring: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    speed_control: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    sync_logs: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    alert_notifications: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    security_mode: Mapped[str] = mapped_column(
        String(30), nullable=False, default="none_api", server_default="none_api"
    )
    traffic_accounting: Mapped[str] = mapped_column(
        String(30), nullable=False, default="api", server_default="api"
    )
    speed_control_type: Mapped[str] = mapped_column(
        String(30), nullable=False, default="simple_queues", server_default="simple_queues"
    )
    settings_configured: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default="false"
    )
    # En Postgres se guarda como JSONB (las migraciones en database.py operan sobre
    # resource_config con jsonb_set/jsonb_build_object); JSON simple en otros dialectos (tests SQLite).
    # none_as_null=True es necesario porque SQLAlchemy por defecto serializa Python None
    # como el escalar JSON `null` (un valor guardado) en vez de SQL NULL, lo que rompe
    # tanto `WHERE resource_config IS NULL` como jsonb_set() sobre esa columna.
    resource_config: Mapped[dict | None] = mapped_column(
        JSON(none_as_null=True).with_variant(JSONB(none_as_null=True), "postgresql"), nullable=True
    )

    # Campos de colas y firewall del router
    parent_queue: Mapped[str | None] = mapped_column(String(100), nullable=True)
    address_list: Mapped[str | None] = mapped_column(String(100), nullable=True)
    suspend_list: Mapped[str | None] = mapped_column(String(100), nullable=True)
    config_mode: Mapped[str] = mapped_column(String(20), nullable=False, server_default="system")
    bandwidth_up: Mapped[int | None] = mapped_column(Integer, nullable=True, default=0)
    bandwidth_down: Mapped[int | None] = mapped_column(Integer, nullable=True, default=0)
    default_wan_interface: Mapped[str | None] = mapped_column(String(64), nullable=True)
    ping_target: Mapped[str | None] = mapped_column(String(64), nullable=True)

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    # Relaciones PPPoE
    pppoe_profiles = relationship("PPPoEProfile", back_populates="router", cascade="all, delete-orphan")
    pppoe_secrets = relationship("PPPoESecret", back_populates="router", cascade="all, delete-orphan")

    # Relación con Site
    site_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(native_uuid=False), ForeignKey("sites.id"), nullable=True
    )
    site = relationship("Site", back_populates="routers")

    # Nodo ZeroTier vinculado (opcional)
    zerotier_node_id: Mapped[str | None] = mapped_column(String(20), nullable=True)

    # Identidad de red (separación entre IP de gestión API/VPN y red LAN real)
    access_type: Mapped[str | None] = mapped_column(String(20), nullable=True)
    lan_ip: Mapped[str | None] = mapped_column(String(45), nullable=True)
    network_fingerprint: Mapped[dict | None] = mapped_column(
        JSON(none_as_null=True).with_variant(JSONB(none_as_null=True), "postgresql"), nullable=True
    )
    # Configuración personalizada de alertas y verificación de salida a Internet por equipo
    alert_config: Mapped[dict | None] = mapped_column(
        JSON(none_as_null=True).with_variant(JSONB(none_as_null=True), "postgresql"), nullable=True
    )

    @property
    def site_name(self) -> str | None:
        return self.site.name if self.site else None

    @property
    def effective_lan_ip(self) -> str | None:
        from app.services.router.network_fingerprint import effective_lan_ip
        return effective_lan_ip(self)

    @property
    def effective_access_type(self) -> str | None:
        from app.services.router.network_fingerprint import effective_access_type
        return effective_access_type(self)

    def __repr__(self) -> str:
        return f"<Router id={self.id} name={self.name} ip={self.ip}>"
