"""
Esquemas Pydantic v2 para la topología del mapa, lienzo NOC y vistas guardadas.
"""
import uuid
from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, Field

NodeType = Literal["load_balancer", "router", "ap", "client"]
LinkKind = Literal["ptp", "ap", "uplink", "fiber", "ethernet"]
ApRole = Literal["ap", "station"]
ViewMode = Literal["map", "topology", "split"]
MapStyle = Literal["dark", "satellite", "streets", "topo"]


class NodeRef(BaseModel):
    type: NodeType
    id: uuid.UUID


class AccessPointCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)
    ip: str | None = Field(default=None, max_length=45)
    frequency_mhz: int | None = Field(default=None, ge=1, le=100000)
    channel_width_mhz: int | None = Field(default=None, ge=1, le=1000)
    rotation_deg: int | None = Field(default=None, ge=0, le=359)
    beamwidth_deg: int | None = Field(default=None, ge=5, le=360)
    coverage_radius_m: int | None = Field(default=None, ge=50, le=100000)
    antenna_height_m: float | None = Field(default=None, ge=0.5, le=500)
    # Nodo del que cuelga este AP (router, AP o estación); crea el enlace automáticamente.
    connect_to: NodeRef | None = None


class AccessPointUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    latitude: float | None = Field(default=None, ge=-90, le=90)
    longitude: float | None = Field(default=None, ge=-180, le=180)
    ip: str | None = Field(default=None, max_length=45)
    frequency_mhz: int | None = Field(default=None, ge=1, le=100000)
    channel_width_mhz: int | None = Field(default=None, ge=1, le=1000)
    rotation_deg: int | None = Field(default=None, ge=0, le=359)
    beamwidth_deg: int | None = Field(default=None, ge=5, le=360)
    coverage_radius_m: int | None = Field(default=None, ge=50, le=100000)
    antenna_height_m: float | None = Field(default=None, ge=0.5, le=500)


class AccessPointRead(BaseModel):
    model_config = {"from_attributes": True}

    id: uuid.UUID
    name: str
    latitude: float | None = None
    longitude: float | None = None
    role: ApRole = "ap"
    link_mode: Literal["ptmp", "ptp"] = "ptmp"
    ip: str | None = None
    frequency_mhz: int | None = None
    channel_width_mhz: int | None = None
    rotation_deg: int = 0
    beamwidth_deg: int | None = None
    coverage_radius_m: int | None = None
    antenna_height_m: float | None = None
    status: str | None = None


class PtpEnd(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)
    ip: str | None = Field(default=None, max_length=45)
    antenna_height_m: float | None = Field(default=None, ge=0.5, le=500)


class PtpCreate(BaseModel):
    """Enlace PtP: un AP y una antena estación, con su frecuencia."""

    ap: PtpEnd
    station: PtpEnd
    frequency_mhz: int | None = Field(default=None, ge=1, le=100000)
    channel_width_mhz: int | None = Field(default=None, ge=1, le=1000)
    connect_to: NodeRef | None = None


class PtpRead(BaseModel):
    ap: AccessPointRead
    station: AccessPointRead
    link: "LinkRead"


class LocationUpdate(BaseModel):
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)


class ElevationPoint(BaseModel):
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)


class ElevationRequest(BaseModel):
    points: list[ElevationPoint] = Field(min_length=1, max_length=400)


class ElevationResponse(BaseModel):
    elevations: list[float]
    source: Literal["open-meteo", "cache", "fallback"] = "open-meteo"


class LinkCreate(BaseModel):
    kind: LinkKind = "ap"
    source_type: NodeType
    source_id: uuid.UUID
    target_type: NodeType
    target_id: uuid.UUID
    label: str | None = Field(default=None, max_length=80)
    metadata_json: dict[str, Any] | None = None


class LinkUpdate(BaseModel):
    """Cambia el tipo, etiqueta y/o reconecta un extremo (tipo + id van juntos)."""

    kind: LinkKind | None = None
    source_type: NodeType | None = None
    source_id: uuid.UUID | None = None
    target_type: NodeType | None = None
    target_id: uuid.UUID | None = None
    label: str | None = Field(default=None, max_length=80)
    metadata_json: dict[str, Any] | None = None


class LinkRead(BaseModel):
    model_config = {"from_attributes": True}

    id: uuid.UUID
    kind: LinkKind
    source_type: NodeType
    source_id: uuid.UUID
    target_type: NodeType
    target_id: uuid.UUID
    label: str | None = None
    metadata_json: dict[str, Any] | None = None


# ── Snapshot consolidado para Mapa Geográfico + Lienzo de Topología ──────────

class SnapshotSite(BaseModel):
    id: uuid.UUID
    name: str
    latitude: float | None = None
    longitude: float | None = None


class SnapshotLoadBalancer(BaseModel):
    id: uuid.UUID
    name: str
    ip: str
    lan_ip: str | None = None
    hw_model: str | None = None
    algorithm: str = "pcc"
    status: str = "unknown"
    uptime: str | None = None
    latitude: float | None = None
    longitude: float | None = None
    site_id: uuid.UUID | None = None
    site_name: str | None = None
    wan_count: int = 0
    lan_count: int = 0
    wan_links: list[dict[str, Any]] = Field(default_factory=list)
    lan_links: list[dict[str, Any]] = Field(default_factory=list)


class SnapshotRouter(BaseModel):
    id: uuid.UUID
    name: str
    ip: str
    lan_ip: str | None = None
    hw_model: str | None = None
    status: str = "unknown"
    uptime: str | None = None
    ros_version: str | None = None
    latitude: float | None = None
    longitude: float | None = None
    site_id: uuid.UUID | None = None
    site_name: str | None = None
    uplink_type: str | None = None
    uplink_id: uuid.UUID | None = None
    client_count: int = 0
    active_client_count: int = 0
    suspended_client_count: int = 0
    online_client_count: int = 0


class SnapshotAccessPoint(BaseModel):
    id: uuid.UUID
    name: str
    role: ApRole = "ap"
    link_mode: Literal["ptmp", "ptp"] = "ptmp"
    ip: str | None = None
    vendor: str | None = None
    model: str | None = None
    ssid: str | None = None
    frequency_mhz: int | None = None
    channel_width_mhz: int | None = None
    rotation_deg: int = 0
    beamwidth_deg: int | None = None
    coverage_radius_m: int | None = None
    antenna_height_m: float | None = None
    latitude: float | None = None
    longitude: float | None = None
    site_id: uuid.UUID | None = None
    site_name: str | None = None
    router_id: uuid.UUID | None = None
    status: str = "unknown"
    reachable: bool = False
    signal_dbm: float | None = None
    noise_dbm: float | None = None
    ccq: float | None = None
    tx_rate_mbps: float | None = None
    rx_rate_mbps: float | None = None
    tx_bps: float | None = None
    rx_bps: float | None = None
    connected_stations: int | None = None
    uptime_seconds: int | None = None
    cpu_load: float | None = None
    error: str | None = None
    client_count: int = 0


class SnapshotClient(BaseModel):
    id: uuid.UUID
    full_name: str
    cedula: str
    phone: str | None = None
    medium: str = "unspecified"
    access_method: str = "static"
    active: bool = True
    connection_online: bool | None = None
    latency_ms: float | None = None
    scheduled_suspension: datetime | None = None
    scheduled_reactivation: datetime | None = None
    latitude: float | None = None
    longitude: float | None = None
    router_id: uuid.UUID | None = None
    access_point_id: uuid.UUID | None = None
    site_id: uuid.UUID | None = None
    plan_name: str | None = None
    ip: str | None = None


class SnapshotLink(BaseModel):
    id: str
    kind: LinkKind
    source_type: NodeType
    source_id: uuid.UUID
    target_type: NodeType
    target_id: uuid.UUID
    label: str | None = None
    derived: bool = False
    metadata_json: dict[str, Any] | None = None


class SnapshotAlert(BaseModel):
    code: str
    severity: Literal["critical", "warning", "info"]
    node_key: str
    node_name: str
    message: str


class TopologySnapshotRead(BaseModel):
    generated_at: datetime
    sites: list[SnapshotSite]
    load_balancers: list[SnapshotLoadBalancer]
    routers: list[SnapshotRouter]
    access_points: list[SnapshotAccessPoint]
    clients: list[SnapshotClient]
    links: list[SnapshotLink]
    alerts: list[SnapshotAlert]


# ── Vistas y presentaciones guardadas ────────────────────────────────────────

class MapViewCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    description: str | None = None
    is_default: bool = False
    view_mode: ViewMode = "topology"
    map_style: MapStyle = "dark"
    filters: dict[str, Any] | None = None
    viewport: dict[str, Any] | None = None
    node_positions: dict[str, dict[str, float]] | None = None
    included_nodes: list[str] | None = None
    annotations: list[dict[str, Any]] | None = None


class MapViewUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    description: str | None = None
    is_default: bool | None = None
    view_mode: ViewMode | None = None
    map_style: MapStyle | None = None
    filters: dict[str, Any] | None = None
    viewport: dict[str, Any] | None = None
    node_positions: dict[str, dict[str, float]] | None = None
    included_nodes: list[str] | None = None
    annotations: list[dict[str, Any]] | None = None


class MapViewRead(BaseModel):
    model_config = {"from_attributes": True}

    id: uuid.UUID
    name: str
    description: str | None = None
    is_default: bool = False
    view_mode: ViewMode = "topology"
    map_style: MapStyle = "dark"
    filters: dict[str, Any] | None = None
    viewport: dict[str, Any] | None = None
    node_positions: dict[str, dict[str, float]] | None = None
    included_nodes: list[str] | None = None
    annotations: list[dict[str, Any]] | None = None
    created_by_id: uuid.UUID | None = None
    created_at: datetime
    updated_at: datetime


PtpRead.model_rebuild()
