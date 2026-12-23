"""
Schemas Pydantic v2 para routers.
"""
import ipaddress
import uuid
from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator

SecurityMode = Literal['none_api', 'ppp_api', 'ppp_static_api']
TrafficAccounting = Literal['api', 'traffic_flow', 'queue_accounting', 'none']
SpeedControlType = Literal['pcq_addresslist', 'simple_queues', 'dhcp_lease_dynamic', 'none']
AccessType = Literal['direct', 'zerotier', 'wireguard', 'vpn']


def _normalize_optional_lan_ip(value: str | None) -> str | None:
    if value is None:
        return None
    cleaned = value.strip()
    if not cleaned:
        return None
    ip_part = cleaned.split("/", 1)[0]
    try:
        ipaddress.ip_address(ip_part)
    except ValueError as exc:
        raise ValueError(f'IP LAN inválida: "{value}"') from exc
    return ip_part


class SecurityResourceConfig(BaseModel):
    suspend_list: str = Field(default='suspendidos', min_length=1, max_length=100)
    suspend_firewall_rule: bool = False


class TrafficResourceConfig(BaseModel):
    # Reservado para modos de tráfico que incorporen recursos RouterOS con nombre.
    model_config = {"extra": "forbid"}


class SpeedControlResourceConfig(BaseModel):
    simple_queue_structure: Literal['parented', 'standalone'] = 'parented'
    parent_queue: str = Field(default='Clientes', min_length=1, max_length=100)
    client_address_list: str = Field(default='=clientes', min_length=1, max_length=100)
    client_queue_name_template: str = Field(default='{client_name}', min_length=1, max_length=120)
    dhcp_comment_template: str = Field(default='{plan_name} | {client_name}', min_length=1, max_length=160)
    pcq_upload_type: str = Field(default='pcq_upload', min_length=1, max_length=100)
    pcq_download_type: str = Field(default='pcq_download', min_length=1, max_length=100)
    upload_packet_mark: str = Field(default='pcq_upload', min_length=1, max_length=100)
    download_packet_mark: str = Field(default='pcq_download', min_length=1, max_length=100)
    upload_queue_tree: str = Field(default='pcq_upload', min_length=1, max_length=100)
    download_queue_tree: str = Field(default='pcq_download', min_length=1, max_length=100)
    upload_mangle_comment: str = Field(default='PCQ upload', min_length=1, max_length=160)
    download_mangle_comment: str = Field(default='PCQ download', min_length=1, max_length=160)

    @field_validator('client_queue_name_template', 'dhcp_comment_template')
    @classmethod
    def validate_template(cls, value: str) -> str:
        try:
            rendered = value.format(client_name='Cliente', plan_name='Plan', ip='192.0.2.1')
        except (KeyError, ValueError) as exc:
            raise ValueError('Solo se permiten {client_name}, {plan_name} e {ip}') from exc
        if not rendered.strip():
            raise ValueError('La plantilla no puede quedar vacía')
        return value


class RouterResourceConfig(BaseModel):
    security: SecurityResourceConfig = Field(default_factory=SecurityResourceConfig)
    traffic: TrafficResourceConfig = Field(default_factory=TrafficResourceConfig)
    speed_control: SpeedControlResourceConfig = Field(default_factory=SpeedControlResourceConfig)


class RouterCreate(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    ip: str = Field(
        min_length=7,
        max_length=45,
        description="Dirección IP o host del router (LAN, WAN, ZeroTier, VPN, Tailscale, etc.)",
    )
    api_port: int = Field(default=8728, ge=1, le=65535)
    api_username: str = Field(min_length=1, max_length=120)
    password_api: str = Field(min_length=1, max_length=255, description="Se cifra con Fernet antes de guardar")
    api_timeout: int = Field(default=10, ge=1, le=120)
    api_attempts: int = Field(default=1, ge=1, le=10)
    api_ssl: bool = False
    api_debug: bool = False
    hw_model: str | None = Field(default=None, max_length=120)
    notes: str | None = None
    latitude: float | None = None
    longitude: float | None = None
    active: bool = True
    traffic_monitoring: bool = True
    speed_control: bool = True
    sync_logs: bool = True
    alert_notifications: bool = True
    security_mode: SecurityMode = 'none_api'
    traffic_accounting: TrafficAccounting = 'api'
    speed_control_type: SpeedControlType = 'simple_queues'

    # Nuevos campos de configuración del router y ancho de banda
    parent_queue: str | None = Field(default=None, max_length=100)
    address_list: str | None = Field(default=None, max_length=100)
    suspend_list: str | None = Field(default=None, max_length=100)
    config_mode: Literal['system', 'router'] = 'system'
    bandwidth_up: int | None = Field(default=0, ge=0)
    bandwidth_down: int | None = Field(default=0, ge=0)
    default_wan_interface: str | None = Field(default=None, max_length=64)
    ping_target: str | None = Field(default=None, max_length=64)

    # Campos de Sitios
    site_id: uuid.UUID | None = None
    new_site_name: str | None = Field(default=None, max_length=120)

    # Nodo ZeroTier vinculado (opcional)
    zerotier_node_id: str | None = Field(default=None, max_length=20)

    # Identidad de red (opcional)
    access_type: AccessType | None = None
    lan_ip: str | None = Field(default=None, max_length=45)

    @field_validator('lan_ip')
    @classmethod
    def validate_lan_ip(cls, value: str | None) -> str | None:
        return _normalize_optional_lan_ip(value)


class DeviceAlertConfig(BaseModel):
    """Preferencias de eventos de alerta y verificación de salida a Internet propias de cada equipo."""
    mode: Literal["inherit", "custom"] | None = None
    channels: list[Literal["ispsetup", "telegram", "email", "webhook"]] | None = None
    notify_down: bool = True
    notify_no_internet: bool = True
    notify_wan_degraded: bool = True
    notify_recovery: bool = True
    internet_check_enabled: bool = True
    internet_check_targets: list[str] = Field(default_factory=lambda: ["1.1.1.1", "8.8.8.8"])
    internet_check_interval_seconds: int = Field(default=60, ge=30, le=600)

    @field_validator('channels')
    @classmethod
    def unique_channels(cls, value: list[str] | None) -> list[str] | None:
        if value is None:
            return None
        return list(dict.fromkeys(value))

    @field_validator('internet_check_targets')
    @classmethod
    def validate_targets(cls, value: list[str]) -> list[str]:
        cleaned = [str(t).strip() for t in value if str(t).strip()][:5]
        return cleaned or ["1.1.1.1", "8.8.8.8"]


class DeviceNetworkIdentityUpdate(BaseModel):
    """Ajuste ligero de identidad de red y alertas (no modifica reglas en RouterOS)."""
    lan_ip: str | None = Field(default=None, max_length=45)
    access_type: AccessType | None = None
    alert_notifications: bool | None = None
    alert_config: DeviceAlertConfig | None = None

    @field_validator('lan_ip')
    @classmethod
    def validate_lan_ip(cls, value: str | None) -> str | None:
        return _normalize_optional_lan_ip(value)


class RouterUplinkUpdate(BaseModel):
    """Equipo aguas arriba del router; `null` en ambos campos lo desvincula."""
    uplink_type: Literal["load_balancer", "router"] | None = None
    uplink_id: uuid.UUID | None = None


class RouterUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=2, max_length=120)
    ip: str | None = Field(default=None, min_length=7, max_length=45)
    api_port: int | None = Field(default=None, ge=1, le=65535)
    api_username: str | None = Field(default=None, min_length=1, max_length=120)
    password_api: str | None = Field(default=None, min_length=1, max_length=255)
    api_timeout: int | None = Field(default=None, ge=1, le=120)
    api_attempts: int | None = Field(default=None, ge=1, le=10)
    api_ssl: bool | None = None
    api_debug: bool | None = None
    hw_model: str | None = None
    notes: str | None = None
    latitude: float | None = None
    longitude: float | None = None
    active: bool | None = None
    traffic_monitoring: bool | None = None
    speed_control: bool | None = None
    sync_logs: bool | None = None
    alert_notifications: bool | None = None
    security_mode: SecurityMode | None = None
    traffic_accounting: TrafficAccounting | None = None
    speed_control_type: SpeedControlType | None = None

    # Nuevos campos de configuración del router y ancho de banda
    parent_queue: str | None = None
    address_list: str | None = None
    suspend_list: str | None = None
    config_mode: Literal['system', 'router'] | None = None
    bandwidth_up: int | None = None
    bandwidth_down: int | None = None
    default_wan_interface: str | None = Field(default=None, max_length=64)
    ping_target: str | None = Field(default=None, max_length=64)

    # Campos de Sitios
    site_id: uuid.UUID | None = None
    new_site_name: str | None = Field(default=None, max_length=120)

    # Nodo ZeroTier vinculado (opcional)
    zerotier_node_id: str | None = Field(default=None, max_length=20)

    # Identidad de red (opcional)
    access_type: AccessType | None = None
    lan_ip: str | None = Field(default=None, max_length=45)

    @field_validator('lan_ip')
    @classmethod
    def validate_lan_ip(cls, value: str | None) -> str | None:
        return _normalize_optional_lan_ip(value)


class RouterSettingsUpdate(BaseModel):
    security_mode: SecurityMode
    traffic_accounting: TrafficAccounting
    speed_control_type: SpeedControlType
    resource_config: RouterResourceConfig | None = None


class RouterRead(BaseModel):
    model_config = {"from_attributes": True}

    id: uuid.UUID
    name: str
    ip: str
    api_port: int
    api_username: str
    api_timeout: int = 10
    api_attempts: int = 1
    api_ssl: bool = False
    api_debug: bool = False
    active: bool
    hw_model: str | None
    notes: str | None
    latitude: float | None
    longitude: float | None
    uplink_type: str | None = None
    uplink_id: uuid.UUID | None = None
    traffic_monitoring: bool
    speed_control: bool
    sync_logs: bool
    alert_notifications: bool
    security_mode: SecurityMode
    traffic_accounting: TrafficAccounting
    speed_control_type: SpeedControlType
    settings_configured: bool
    resource_config: RouterResourceConfig | None = None

    # Nuevos campos de configuración del router y ancho de banda
    parent_queue: str | None
    address_list: str | None
    suspend_list: str | None
    config_mode: str
    bandwidth_up: int | None
    bandwidth_down: int | None
    default_wan_interface: str | None = None
    ping_target: str | None = None

    # Campos de Sitios
    site_id: uuid.UUID | None = None
    site_name: str | None = None

    # Nodo ZeroTier vinculado (opcional)
    zerotier_node_id: str | None = None

    # Identidad de red (separación gestión/VPN vs LAN)
    access_type: str | None = None
    lan_ip: str | None = None
    effective_lan_ip: str | None = None
    effective_access_type: str | None = None
    network_fingerprint: dict[str, Any] | None = None
    alert_config: DeviceAlertConfig | None = None

    created_at: datetime
    updated_at: datetime

    # Estado dinámico (desde Redis, no desde BD)
    status: str | None = None          # "online" | "offline" | "tunnel_down" | "degraded" | "no_internet" | "unknown"
    uptime: str | None = None
    ros_version: str | None = None
    # Estado del nodo ZeroTier vinculado en el último health-check (None si no aplica).
    zerotier_online: bool | None = None
    internet_ok: bool | None = None
    internet_checked_at: datetime | None = None


class RouterStatus(BaseModel):
    router_id: uuid.UUID
    # "online"      → RouterOS API responde y salida a Internet operativa
    # "no_internet" → RouterOS API responde pero sin salida real a Internet
    # "offline"     → RouterOS API no responde (y el túnel ZeroTier está OK, o no hay túnel que consultar)
    # "tunnel_down" → RouterOS API no responde Y el nodo ZeroTier no reporta a ZeroTier Central
    status: str
    ip: str
    uptime: str | None = None
    ros_version: str | None = None
    interfaces: list[dict[str, Any]] = []
    error: str | None = None
    checked_at: datetime
    # Resultado del cruce con ZeroTier Central (solo si el Router tiene nodo vinculado
    # y la integración ZeroTier está habilitada y configurada).
    zerotier_checked: bool = False
    zerotier_online: bool | None = None
    internet_ok: bool | None = None
    internet_checked_at: datetime | None = None


class RouterTestResult(BaseModel):
    success: bool
    message: str
    ros_version: str | None = None
    uptime: str | None = None
    error: str | None = None
    ros_identity: str | None = None
    management_interface: str | None = None
    detected_access_type: str | None = None
    lan_candidates: list[dict[str, Any]] = []
    interfaces: list[dict[str, Any]] = []


class RouterTestPayload(BaseModel):
    ip: str
    api_port: int = 8728
    api_username: str
    password_api: str | None = None
    api_timeout: int = Field(default=10, ge=1, le=120)
    api_attempts: int = Field(default=1, ge=1, le=10)
    api_ssl: bool = False
    router_id: uuid.UUID | None = None
