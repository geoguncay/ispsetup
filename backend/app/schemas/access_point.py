"""
Esquemas Pydantic v2 para Dispositivos → APs (PtP y PtMP) y su monitoreo SNMP.
"""
from __future__ import annotations

import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

from app.schemas.map_topology import ApRole, NodeRef

LinkMode = Literal["ptmp", "ptp"]
ApStatusType = Literal["online", "offline", "degraded", "unknown"]
StatsRange = Literal["1h", "24h", "7d", "30d"]
StationLinkStatus = Literal[
    "linked_here",
    "linked_other",
    "linkable",
    "no_match",
    "no_ip",
    "ambiguous",
]
StationIpSource = Literal["static_ip", "equipment", "detected"]


class ApStationClientMatch(BaseModel):
    client_id: uuid.UUID
    full_name: str
    cedula: str
    active: bool
    ip_source: StationIpSource
    current_ap_id: uuid.UUID | None = None
    current_ap_name: str | None = None


class ApStationRead(BaseModel):
    mac: str | None = None
    name: str | None = None
    ip: str | None = None
    signal_dbm: float | None = None
    noise_dbm: float | None = None
    ccq: float | None = None
    ccq_source: Literal["ap", "cpe"] | None = None
    tx_rate_mbps: float | None = None
    rx_rate_mbps: float | None = None
    tx_capacity_mbps: float | None = None
    rx_capacity_mbps: float | None = None
    distance_m: int | None = None
    uptime_seconds: int | None = None
    link_status: StationLinkStatus = "no_ip"
    matched_client: ApStationClientMatch | None = None


class ApStationLinkRequest(BaseModel):
    client_id: uuid.UUID
    station_ip: str = Field(min_length=1, max_length=45)


class ApProbeRequest(BaseModel):
    ip: str = Field(min_length=1, max_length=45)
    snmp_community: str | None = Field(default=None, max_length=64)
    snmp_port: int | None = Field(default=None, ge=1, le=65535)
    ap_id: uuid.UUID | None = None


class ApProbeResponse(BaseModel):
    reachable: bool
    status: ApStatusType = "offline"
    error: str | None = None
    snmp_version: str | None = None
    vendor: str | None = None
    model: str | None = None
    sys_name: str | None = None
    sys_descr: str | None = None
    firmware: str | None = None
    ssid: str | None = None
    mac_address: str | None = None
    frequency_mhz: int | None = None
    channel_width_mhz: int | None = None
    connected_stations: int | None = None
    signal_dbm: float | None = None
    web_https: bool | None = None
    web_port: int | None = None


class ApMonitoringSummary(BaseModel):
    status: ApStatusType = "unknown"
    reachable: bool = False
    vendor_detected: str | None = None
    sys_descr: str | None = None
    sys_name: str | None = None
    firmware: str | None = None
    uptime_seconds: int | None = None
    cpu_load: float | None = None
    signal_dbm: float | None = None
    noise_dbm: float | None = None
    ccq: float | None = None
    tx_rate_mbps: float | None = None
    rx_rate_mbps: float | None = None
    airmax_quality: int | None = None
    airmax_capacity: int | None = None
    frequency_mhz: int | None = None
    channel_width_mhz: int | None = None
    ssid_detected: str | None = None
    mac_detected: str | None = None
    connected_stations: int | None = None
    tx_bps: float | None = None
    rx_bps: float | None = None
    error: str | None = None
    last_ok_at: datetime | None = None
    checked_at: datetime | None = None


class ApPeerSummary(BaseModel):
    id: uuid.UUID
    name: str
    role: ApRole
    ip: str | None = None
    status: ApStatusType = "unknown"


class ApLinkedClientRead(BaseModel):
    id: uuid.UUID
    full_name: str
    cedula: str
    active: bool
    ip: str | None = None
    online: bool | None = None


class AccessPointDeviceCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    link_mode: LinkMode = "ptmp"
    role: ApRole = "ap"
    site_id: uuid.UUID | None = None
    router_id: uuid.UUID | None = None
    ip: str | None = Field(default=None, max_length=45)
    vendor: str | None = Field(default=None, max_length=30)
    model: str | None = Field(default=None, max_length=120)
    ssid: str | None = Field(default=None, max_length=64)
    mac_address: str | None = Field(default=None, max_length=17)
    frequency_mhz: int | None = Field(default=None, ge=1, le=100000)
    channel_width_mhz: int | None = Field(default=None, ge=1, le=1000)
    latitude: float | None = Field(default=None, ge=-90, le=90)
    longitude: float | None = Field(default=None, ge=-180, le=180)
    rotation_deg: int = Field(default=0, ge=0, le=359)
    # Cono de cobertura (PtMP): ancho de haz en grados y radio en metros; None = valores por defecto de la UI
    beamwidth_deg: int | None = Field(default=None, ge=5, le=360)
    coverage_radius_m: int | None = Field(default=None, ge=50, le=100000)
    antenna_height_m: float | None = Field(default=None, ge=0.5, le=500)
    web_port: int | None = Field(default=None, ge=1, le=65535)
    web_https: bool = True
    snmp_enabled: bool = True
    # None/vacío: usa la community global de Ajustes → Integraciones
    snmp_community: str | None = Field(default=None, max_length=64)
    snmp_port: int | None = Field(default=None, ge=1, le=65535)
    notes: str | None = Field(default=None, max_length=2000)
    connect_to: NodeRef | None = None


class AccessPointDeviceUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    link_mode: LinkMode | None = None
    role: ApRole | None = None
    site_id: uuid.UUID | None = None
    router_id: uuid.UUID | None = None
    ip: str | None = Field(default=None, max_length=45)
    vendor: str | None = Field(default=None, max_length=30)
    model: str | None = Field(default=None, max_length=120)
    ssid: str | None = Field(default=None, max_length=64)
    mac_address: str | None = Field(default=None, max_length=17)
    frequency_mhz: int | None = Field(default=None, ge=1, le=100000)
    channel_width_mhz: int | None = Field(default=None, ge=1, le=1000)
    latitude: float | None = Field(default=None, ge=-90, le=90)
    longitude: float | None = Field(default=None, ge=-180, le=180)
    rotation_deg: int | None = Field(default=None, ge=0, le=359)
    beamwidth_deg: int | None = Field(default=None, ge=5, le=360)
    coverage_radius_m: int | None = Field(default=None, ge=50, le=100000)
    antenna_height_m: float | None = Field(default=None, ge=0.5, le=500)
    web_port: int | None = Field(default=None, ge=1, le=65535)
    web_https: bool | None = None
    snmp_enabled: bool | None = None
    # Ausente: conserva la community actual; "" la borra (vuelve a la global).
    snmp_community: str | None = Field(default=None, max_length=64)
    snmp_port: int | None = Field(default=None, ge=1, le=65535)
    notes: str | None = Field(default=None, max_length=2000)
    connect_to: NodeRef | None = None


class PtpDeviceEndCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    ip: str | None = Field(default=None, max_length=45)
    site_id: uuid.UUID | None = None
    router_id: uuid.UUID | None = None
    model: str | None = Field(default=None, max_length=120)
    mac_address: str | None = Field(default=None, max_length=17)
    latitude: float | None = Field(default=None, ge=-90, le=90)
    longitude: float | None = Field(default=None, ge=-180, le=180)
    antenna_height_m: float | None = Field(default=None, ge=0.5, le=500)
    web_port: int | None = Field(default=None, ge=1, le=65535)
    web_https: bool = True


class PtpDeviceCreate(BaseModel):
    ap: PtpDeviceEndCreate
    station: PtpDeviceEndCreate
    vendor: str | None = Field(default=None, max_length=30)
    ssid: str | None = Field(default=None, max_length=64)
    frequency_mhz: int | None = Field(default=None, ge=1, le=100000)
    channel_width_mhz: int | None = Field(default=None, ge=1, le=1000)
    snmp_enabled: bool = True
    snmp_community: str | None = Field(default=None, max_length=64)
    snmp_port: int | None = Field(default=None, ge=1, le=65535)
    notes: str | None = Field(default=None, max_length=2000)
    connect_to: NodeRef | None = None


class AccessPointDeviceRead(BaseModel):
    id: uuid.UUID
    name: str
    link_mode: LinkMode
    role: ApRole
    active: bool
    site_id: uuid.UUID | None = None
    site_name: str | None = None
    router_id: uuid.UUID | None = None
    router_name: str | None = None
    ip: str | None = None
    vendor: str | None = None
    model: str | None = None
    ssid: str | None = None
    mac_address: str | None = None
    frequency_mhz: int | None = None
    channel_width_mhz: int | None = None
    latitude: float | None = None
    longitude: float | None = None
    rotation_deg: int = 0
    beamwidth_deg: int | None = None
    coverage_radius_m: int | None = None
    antenna_height_m: float | None = None
    web_port: int | None = None
    web_https: bool = True
    snmp_enabled: bool = True
    snmp_community_set: bool = False
    snmp_port: int | None = None
    notes: str | None = None
    created_at: datetime
    updated_at: datetime
    status: ApStatusType = "unknown"
    monitoring: ApMonitoringSummary | None = None
    peer: ApPeerSummary | None = None
    connect_to: NodeRef | None = None
    linked_clients_count: int = 0


class AccessPointDeviceDetail(AccessPointDeviceRead):
    stations: list[ApStationRead] = Field(default_factory=list)
    linked_clients: list[ApLinkedClientRead] = Field(default_factory=list)
    availability_24h_pct: float | None = None
    global_snmp_configured: bool = False
    snmp_interval_minutes: int = 5


class ApStationBulkLinkResult(BaseModel):
    linked_count: int
    linked_client_ids: list[uuid.UUID] = Field(default_factory=list)
    skipped_count: int = 0
    detail: AccessPointDeviceDetail


class PtpDeviceRead(BaseModel):
    ap: AccessPointDeviceRead
    station: AccessPointDeviceRead


class ApSnmpSampleRead(BaseModel):
    timestamp: datetime
    reachable: bool
    signal_dbm: float | None = None
    noise_dbm: float | None = None
    ccq: float | None = None
    tx_rate_mbps: float | None = None
    rx_rate_mbps: float | None = None
    connected_stations: int | None = None
    tx_bps: float | None = None
    rx_bps: float | None = None
    cpu_load: float | None = None


class ApOutageRead(BaseModel):
    id: uuid.UUID
    started_at: datetime
    ended_at: datetime | None = None
    duration_seconds: int | None = None
    reason: str | None = None


class ApStatsSummary(BaseModel):
    availability_pct: float | None = None
    avg_signal_dbm: float | None = None
    min_signal_dbm: float | None = None
    avg_ccq: float | None = None
    max_stations: int | None = None
    avg_tx_bps: float | None = None
    avg_rx_bps: float | None = None
    outages_count: int = 0
    total_downtime_seconds: int = 0


class ApStatsResponse(BaseModel):
    range: StatsRange
    summary: ApStatsSummary
    samples: list[ApSnmpSampleRead]
    outages: list[ApOutageRead]
