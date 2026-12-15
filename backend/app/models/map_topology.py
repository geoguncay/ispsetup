"""
Modelos SQLAlchemy de los puntos de acceso (APs PtP y PtMP) y enlaces del mapa de radio.

Compartidos por el módulo Dispositivos → APs y por Mapas → Radio: un mismo AP vive en
`map_access_points` y, si está activo y tiene coordenadas, se dibuja en el mapa de radio.
"""
import uuid
from datetime import datetime

from sqlalchemy import (
    JSON,
    Boolean,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    String,
    Text,
    UniqueConstraint,
    Uuid,
    false,
    func,
    true,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base

_JSON_COL = JSON(none_as_null=True).with_variant(JSONB(none_as_null=True), "postgresql")


class MapAccessPoint(Base):
    __tablename__ = "map_access_points"

    id: Mapped[uuid.UUID] = mapped_column(
        Uuid(native_uuid=False), primary_key=True, default=uuid.uuid4
    )
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    latitude: Mapped[float | None] = mapped_column(Float, nullable=True)
    longitude: Mapped[float | None] = mapped_column(Float, nullable=True)
    # 'ap' = punto de acceso; 'station' = antena estación (extremo cliente de un PtP)
    role: Mapped[str] = mapped_column(String(10), nullable=False, default="ap", server_default="ap")
    # 'ptmp' = sector / punto a multipunto; 'ptp' = enlace punto a punto
    link_mode: Mapped[str] = mapped_column(String(10), nullable=False, default="ptmp", server_default="ptmp")
    active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default=true())

    # Relaciones de ubicación y red
    site_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(native_uuid=False), ForeignKey("sites.id", ondelete="SET NULL"), nullable=True
    )
    router_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(native_uuid=False), ForeignKey("routers.id", ondelete="SET NULL"), nullable=True
    )

    # Parámetros de radio y equipo
    ip: Mapped[str | None] = mapped_column(String(45), nullable=True, index=True)
    vendor: Mapped[str | None] = mapped_column(String(30), nullable=True)
    model: Mapped[str | None] = mapped_column(String(120), nullable=True)
    ssid: Mapped[str | None] = mapped_column(String(64), nullable=True)
    mac_address: Mapped[str | None] = mapped_column(String(17), nullable=True)
    frequency_mhz: Mapped[int | None] = mapped_column(Integer, nullable=True)
    channel_width_mhz: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # Orientación del icono en el mapa (grados desde el norte, sentido horario); solo PtMP
    rotation_deg: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    # Parámetros opcionales del cono de cobertura sectorial y altura de instalación (grados y metros)
    beamwidth_deg: Mapped[int | None] = mapped_column(Integer, nullable=True)
    coverage_radius_m: Mapped[int | None] = mapped_column(Integer, nullable=True)
    antenna_height_m: Mapped[float | None] = mapped_column(Float, nullable=True)

    # Acceso web rápido
    web_port: Mapped[int | None] = mapped_column(Integer, nullable=True)
    web_https: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default=true())

    # Monitoreo SNMP (si community/port son None, hereda la configuración SNMP global)
    snmp_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default=true())
    snmp_community_encrypted: Mapped[str | None] = mapped_column(Text, nullable=True)
    snmp_port: Mapped[int | None] = mapped_column(Integer, nullable=True)

    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )

    site = relationship("Site")
    router = relationship("Router")
    snmp_status = relationship(
        "AccessPointSnmpStatus", back_populates="access_point", uselist=False, cascade="all, delete-orphan"
    )
    snmp_samples = relationship(
        "AccessPointSnmpSample", back_populates="access_point", cascade="all, delete-orphan"
    )
    outages = relationship(
        "AccessPointOutage", back_populates="access_point", cascade="all, delete-orphan"
    )

    @property
    def site_name(self) -> str | None:
        return self.site.name if self.site else None

    @property
    def router_name(self) -> str | None:
        return self.router.name if self.router else None

    def __repr__(self) -> str:
        return f"<MapAccessPoint id={self.id} name={self.name} mode={self.link_mode}>"


class MapLink(Base):
    """Enlace entre dos nodos del mapa (load_balancer, router, ap o client)."""

    __tablename__ = "map_links"
    __table_args__ = (
        UniqueConstraint("source_type", "source_id", "target_type", "target_id", name="uq_map_link_nodes"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        Uuid(native_uuid=False), primary_key=True, default=uuid.uuid4
    )
    kind: Mapped[str] = mapped_column(String(20), nullable=False, default="ap")
    source_type: Mapped[str] = mapped_column(String(20), nullable=False)
    source_id: Mapped[uuid.UUID] = mapped_column(Uuid(native_uuid=False), nullable=False, index=True)
    target_type: Mapped[str] = mapped_column(String(20), nullable=False)
    target_id: Mapped[uuid.UUID] = mapped_column(Uuid(native_uuid=False), nullable=False, index=True)
    label: Mapped[str | None] = mapped_column(String(80), nullable=True)
    metadata_json: Mapped[dict | None] = mapped_column(_JSON_COL, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class MapView(Base):
    """Vista o presentación guardada del workspace de Mapas y Topología en lienzo."""

    __tablename__ = "map_views"

    id: Mapped[uuid.UUID] = mapped_column(
        Uuid(native_uuid=False), primary_key=True, default=uuid.uuid4
    )
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    is_default: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=false())
    # 'map' | 'topology' | 'split'
    view_mode: Mapped[str] = mapped_column(String(20), nullable=False, default="topology", server_default="topology")
    # 'dark' | 'satellite' | 'streets' | 'topo'
    map_style: Mapped[str] = mapped_column(String(20), nullable=False, default="dark", server_default="dark")
    filters: Mapped[dict | None] = mapped_column(_JSON_COL, nullable=True)
    viewport: Mapped[dict | None] = mapped_column(_JSON_COL, nullable=True)
    node_positions: Mapped[dict | None] = mapped_column(_JSON_COL, nullable=True)
    included_nodes: Mapped[list | None] = mapped_column(_JSON_COL, nullable=True)
    annotations: Mapped[list | None] = mapped_column(_JSON_COL, nullable=True)
    created_by_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(native_uuid=False), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )
