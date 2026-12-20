"""
Modelo SQLAlchemy: LoadBalancer (balanceador de carga MikroTik — RB o CCR)
"""
import uuid
from datetime import datetime

from sqlalchemy import JSON, Boolean, DateTime, Float, ForeignKey, Integer, String, Text, Uuid, func
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base


class LoadBalancer(Base):
    __tablename__ = "load_balancers"

    id: Mapped[uuid.UUID] = mapped_column(
        Uuid(native_uuid=False), primary_key=True, default=uuid.uuid4
    )
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    # Nota: igual que Router, almacena cualquier dirección IP o host alcanzable
    # (LAN, WAN, VPN, ZeroTier, etc.).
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
    alert_notifications: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default="true")
    hw_model: Mapped[str | None] = mapped_column(String(120), nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    latitude: Mapped[float | None] = mapped_column(Float, nullable=True)
    longitude: Mapped[float | None] = mapped_column(Float, nullable=True)

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    # Relación con Site
    site_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(native_uuid=False), ForeignKey("sites.id"), nullable=True
    )
    site = relationship("Site", back_populates="load_balancers")

    # Nodo ZeroTier vinculado (autoriza/consulta estado vía ZeroTier Central).
    zerotier_node_id: Mapped[str | None] = mapped_column(String(20), nullable=True)

    # Identidad de red (separación entre IP de gestión API/VPN y red LAN real)
    access_type: Mapped[str | None] = mapped_column(String(20), nullable=True)
    lan_ip: Mapped[str | None] = mapped_column(String(45), nullable=True)
    default_wan_interface: Mapped[str | None] = mapped_column(String(64), nullable=True)
    ping_target: Mapped[str | None] = mapped_column(String(64), nullable=True)
    bandwidth_up: Mapped[int | None] = mapped_column(Integer, nullable=True, default=0)
    bandwidth_down: Mapped[int | None] = mapped_column(Integer, nullable=True, default=0)
    network_fingerprint: Mapped[dict | None] = mapped_column(
        JSON(none_as_null=True).with_variant(JSONB(none_as_null=True), "postgresql"), nullable=True
    )
    # Configuración personalizada de alertas y verificación de salida a Internet por equipo
    alert_config: Mapped[dict | None] = mapped_column(
        JSON(none_as_null=True).with_variant(JSONB(none_as_null=True), "postgresql"), nullable=True
    )

    # Configuración de balanceo de carga ("pcc" | "failover").
    algorithm: Mapped[str] = mapped_column(
        String(20), nullable=False, default="pcc", server_default="pcc"
    )
    # Lista de enlaces WAN: [{"interface": str, "gateway": str, "weight": int, "priority": int}, ...]
    wan_links: Mapped[list | None] = mapped_column(
        JSON(none_as_null=True).with_variant(JSONB(none_as_null=True), "postgresql"), nullable=True
    )

    # Lista de LAN (interfaces de la red de clientes): [{"interface": str, "name": str | None}, ...]
    # El PCC marca solo el tráfico que entra por estas interfaces (ver script_builder).
    lan_links: Mapped[list | None] = mapped_column(
        JSON(none_as_null=True).with_variant(JSONB(none_as_null=True), "postgresql"), nullable=True
    )

    # Configuración del asistente "Balancear" que no vive en las columnas anteriores:
    # {"lan": {...}, "classifier": str, "failover_interval": int, "routes": [...]}
    network_config: Mapped[dict | None] = mapped_column(
        JSON(none_as_null=True).with_variant(JSONB(none_as_null=True), "postgresql"), nullable=True
    )

    # Último script aplicado (por plantilla o personalizado) — ver LoadBalancerScriptRun para el historial.
    last_script_source: Mapped[str | None] = mapped_column(Text, nullable=True)
    last_script_applied_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_script_status: Mapped[str | None] = mapped_column(String(20), nullable=True)
    # Snapshot {"algorithm", "wan_links"} de la última plantilla aplicada con éxito: permite saber
    # si la configuración guardada tiene cambios sin aplicar, aunque se recargue la página.
    last_applied_config: Mapped[dict | None] = mapped_column(
        JSON(none_as_null=True).with_variant(JSONB(none_as_null=True), "postgresql"), nullable=True
    )

    script_runs = relationship(
        "LoadBalancerScriptRun", back_populates="load_balancer", cascade="all, delete-orphan"
    )
    port_events = relationship(
        "LoadBalancerPortEvent", back_populates="load_balancer", cascade="all, delete-orphan"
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
        return f"<LoadBalancer id={self.id} name={self.name} ip={self.ip}>"
