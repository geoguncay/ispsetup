"""
Schemas Pydantic v2 para balanceadores de carga.
"""
import ipaddress
import math
import re
import uuid
from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator, model_validator

BalancingAlgorithm = Literal['pcc', 'failover']
WanLinkMode = Literal['static', 'dhcp']
PccClassifier = Literal['both-addresses', 'both-addresses-and-ports']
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

# Tope de reglas PCC: la suma de pesos calculados desde las velocidades no debe superarlo.
_MAX_WEIGHT_SUM = 32


def _ipv4(value: str, label: str) -> ipaddress.IPv4Address:
    try:
        return ipaddress.IPv4Address(value.strip())
    except ValueError:
        raise ValueError(f'{label}: "{value}" no es una dirección IPv4 válida') from None


def _ipv4_interface(value: str, label: str) -> ipaddress.IPv4Interface:
    """IP de una interfaz con su máscara (p. ej. 192.168.88.1/24)."""
    try:
        if '/' not in value:
            raise ValueError
        parsed = ipaddress.IPv4Interface(value.strip())
    except ValueError:
        raise ValueError(f'{label}: "{value}" debe tener el formato IP/máscara, p. ej. 192.168.88.1/24') from None
    net = parsed.network
    if net.prefixlen < 31 and parsed.ip in (net.network_address, net.broadcast_address):
        raise ValueError(f'{label}: "{value}" es la dirección de red o de broadcast')
    return parsed


class WanLink(BaseModel):
    interface: str = Field(min_length=1, max_length=64)
    # Nombre opcional para identificar el enlace (p. ej. "Fibra Claro"); no afecta el balanceo.
    name: str | None = Field(default=None, max_length=60)
    # 'static': gateway fijo escrito por el usuario. 'dhcp': el gateway lo entrega el ISP
    # por DHCP y se resuelve desde el cliente DHCP del equipo al aplicar la plantilla.
    mode: WanLinkMode = 'static'
    gateway: str | None = Field(default=None, min_length=7, max_length=45)
    # PCC: proporción relativa de tráfico para este enlace frente a los demás.
    weight: int = Field(default=1, ge=1, le=100)
    # Failover: orden de preferencia (0 = principal, 1 = primer respaldo, ...).
    priority: int = Field(default=0, ge=0, le=100)
    # IP/máscara de la interfaz WAN (solo IP fija). None = se conserva la que tenga el equipo.
    address: str | None = Field(default=None, max_length=18)
    # Velocidad contratada; si todos los enlaces la tienen, el asistente calcula los pesos.
    speed_mbps: int | None = Field(default=None, ge=1, le=100_000)

    @model_validator(mode='after')
    def _check_gateway_for_mode(self) -> 'WanLink':
        self.name = (self.name or '').strip() or None
        if self.mode == 'static' and not self.gateway:
            raise ValueError('El gateway es obligatorio para un enlace con IP fija')
        if self.mode == 'dhcp':
            self.gateway = None
            self.address = None
        self.address = (self.address or '').strip() or None
        if self.address:
            local = _ipv4_interface(self.address, f'IP de {self.interface}')
            gateway = _ipv4(self.gateway, f'Gateway de {self.interface}')
            if gateway not in local.network or gateway == local.ip:
                raise ValueError(f'El gateway de {self.interface} debe ser otra IP de la red {local.network}')
        return self


class LanLink(BaseModel):
    interface: str = Field(min_length=1, max_length=64)
    # Nombre opcional (p. ej. "Red clientes"); solo informativo.
    name: str | None = Field(default=None, max_length=60)

    @model_validator(mode='after')
    def _clean_name(self) -> 'LanLink':
        self.name = (self.name or '').strip() or None
        return self


def weights_from_speeds(speeds: list[int]) -> list[int]:
    """Pesos PCC proporcionales a las velocidades, sin superar el tope de reglas."""
    common = math.gcd(*speeds)
    weights = [s // common for s in speeds]
    if sum(weights) > _MAX_WEIGHT_SUM:
        total = sum(speeds)
        weights = [max(1, round(s * _MAX_WEIGHT_SUM / total)) for s in speeds]
        while sum(weights) > _MAX_WEIGHT_SUM:
            weights[weights.index(max(weights))] -= 1
    return weights


class LanDhcpServer(BaseModel):
    range_start: str
    range_end: str
    lease_hours: int = Field(default=24, ge=1, le=720)


MAX_LANS = 8
_MAX_LIMIT_MBPS = 100_000


class LanNetwork(BaseModel):
    name: str | None = Field(default=None, max_length=64)
    # Puertos de la red de clientes. Con `vlan_id`, puertos por los que la VLAN sale etiquetada.
    interfaces: list[str] = Field(min_length=1, max_length=16)
    use_bridge: bool = True
    bridge_name: str = Field(default='bridge-lan', max_length=64)
    vlan_id: int | None = Field(default=None, ge=1, le=4094)
    address: str  # IP/máscara del balanceador en la LAN
    dhcp: LanDhcpServer | None = None  # None = no crear servidor DHCP
    client_dns: list[str] = Field(default_factory=list, max_length=4)  # vacío = el router
    isolated: bool = False  # sin acceso a las otras LAN, ni ellas a esta
    # Límite total de la LAN y límite por equipo, en Mbps. None = sin límite.
    download_limit_mbps: int | None = Field(default=None, ge=1, le=_MAX_LIMIT_MBPS)
    upload_limit_mbps: int | None = Field(default=None, ge=1, le=_MAX_LIMIT_MBPS)
    client_download_limit_mbps: int | None = Field(default=None, ge=1, le=_MAX_LIMIT_MBPS)
    client_upload_limit_mbps: int | None = Field(default=None, ge=1, le=_MAX_LIMIT_MBPS)

    @property
    def effective_interface(self) -> str:
        """Interfaz donde quedan la IP, el DHCP y las reglas PCC."""
        if self.use_bridge:
            return self.bridge_name
        return f'vlan{self.vlan_id}' if self.vlan_id else self.interfaces[0]

    @model_validator(mode='after')
    def _check(self) -> 'LanNetwork':
        self.name = (self.name or '').strip() or None
        self.interfaces = [i.strip() for i in self.interfaces]
        if any(not i for i in self.interfaces) or len(set(self.interfaces)) != len(self.interfaces):
            raise ValueError('Las interfaces LAN no pueden estar vacías ni repetirse')
        if self.use_bridge:
            self.bridge_name = self.bridge_name.strip()
            if not re.fullmatch(r'[A-Za-z0-9_.\-]+', self.bridge_name):
                raise ValueError('El nombre del bridge solo admite letras, números, punto, guion y guion bajo')
            if self.bridge_name in self.interfaces:
                raise ValueError('El bridge no puede llamarse igual que una de sus interfaces')
        elif len(self.interfaces) > 1:
            raise ValueError('Con más de una interfaz LAN se necesita un bridge')

        local = _ipv4_interface(self.address, 'IP de la LAN')
        self.address = local.with_prefixlen
        self.client_dns = [str(_ipv4(s, 'DNS de los clientes')) for s in self.client_dns]
        if self.dhcp:
            start = _ipv4(self.dhcp.range_start, 'Inicio del rango DHCP')
            end = _ipv4(self.dhcp.range_end, 'Fin del rango DHCP')
            net = local.network
            reserved = (net.network_address, net.broadcast_address)
            if start not in net or end not in net or start in reserved or end in reserved:
                raise ValueError(f'El rango DHCP debe estar dentro de la red {net}')
            if start > end:
                raise ValueError('El inicio del rango DHCP es mayor que el final')
            if start <= local.ip <= end:
                raise ValueError('El rango DHCP no puede incluir la IP del balanceador')
        elif self.client_dns:
            raise ValueError('El DNS de los clientes se entrega por DHCP: activa el servidor DHCP')

        for total, per_client, way in (
            (self.download_limit_mbps, self.client_download_limit_mbps, 'descarga'),
            (self.upload_limit_mbps, self.client_upload_limit_mbps, 'subida'),
        ):
            if total and per_client and per_client > total:
                raise ValueError(f'El límite de {way} por cliente no puede superar el de toda la LAN')
        return self


def _check_lans(lans: list[LanNetwork], wans: list[str]) -> None:
    """Reglas entre las LAN. Un puerto puede llevar varias VLAN, pero una sola LAN sin etiqueta."""
    untagged = [port for lan in lans if lan.vlan_id is None for port in lan.interfaces]
    if len(set(untagged)) != len(untagged):
        raise ValueError('Un puerto no puede estar en dos redes LAN sin VLAN')
    vlans = [lan.vlan_id for lan in lans if lan.vlan_id is not None]
    if len(set(vlans)) != len(vlans):
        raise ValueError('No se puede repetir el ID de VLAN')
    effective = [lan.effective_interface for lan in lans]
    if len(set(effective)) != len(effective):
        raise ValueError('Cada red LAN necesita su propio bridge')
    names = [lan.name.lower() for lan in lans if lan.name]
    if len(set(names)) != len(names):
        raise ValueError('No se puede repetir el nombre de una red LAN')

    ports = {port for lan in lans for port in lan.interfaces}
    shared = sorted(set(wans) & (ports | set(effective)))
    if shared:
        raise ValueError(f'La interfaz {", ".join(shared)} no puede ser WAN y LAN a la vez')
    clash = sorted({lan.bridge_name for lan in lans if lan.use_bridge} & (ports | {f'vlan{v}' for v in vlans}))
    if clash:
        raise ValueError(f'El bridge {", ".join(clash)} coincide con el nombre de otra interfaz')

    networks = [ipaddress.IPv4Interface(lan.address).network for lan in lans]
    for index, network in enumerate(networks):
        for other in networks[index + 1:]:
            if network.overlaps(other):
                raise ValueError(f'Las redes LAN {network} y {other} se solapan')


class StaticRoute(BaseModel):
    """Ruta hacia una red que está detrás de otro MikroTik (sin doble NAT)."""
    destination: str
    gateway: str

    @model_validator(mode='after')
    def _check(self) -> 'StaticRoute':
        try:
            network = ipaddress.IPv4Network(self.destination.strip())
        except ValueError:
            raise ValueError(f'Red de destino no válida: "{self.destination}" (p. ej. 10.20.0.0/24)') from None
        if network.prefixlen == 0:
            raise ValueError('La ruta hacia otro MikroTik no puede ser la ruta por defecto')
        self.destination = str(network)
        self.gateway = str(_ipv4(self.gateway, 'Gateway de la ruta'))
        return self


class LoadBalancerConfig(BaseModel):
    """Configuración completa que recopila el asistente "Balancear"."""
    algorithm: BalancingAlgorithm = 'pcc'
    classifier: PccClassifier = 'both-addresses-and-ports'
    failover_interval: int = Field(default=10, ge=5, le=300)  # segundos
    wan_links: list[WanLink] = Field(min_length=2, max_length=8)
    lans: list[LanNetwork] = Field(min_length=1, max_length=MAX_LANS)
    # DNS que usa el router (en RouterOS es un ajuste único para todo el equipo).
    dns_servers: list[str] = Field(min_length=1, max_length=4)
    routes: list[StaticRoute] = Field(default_factory=list, max_length=32)

    @model_validator(mode='before')
    @classmethod
    def _accept_single_lan(cls, data):
        """Formato anterior: una sola `lan`, con los DNS del router dentro."""
        if not isinstance(data, dict) or 'lan' not in data:
            return data
        data = dict(data)
        lan = data.pop('lan')
        if 'lans' not in data and isinstance(lan, dict):
            lan = dict(lan)
            dns = lan.pop('dns_servers', None)
            data['lans'] = [lan]
            if dns is not None:
                data.setdefault('dns_servers', dns)
        return data

    @model_validator(mode='after')
    def _check(self) -> 'LoadBalancerConfig':
        wans = [w.interface for w in self.wan_links]
        if len(set(wans)) != len(wans):
            raise ValueError('No se puede repetir la misma interfaz en varios enlaces WAN')
        self.dns_servers = [str(_ipv4(s, 'DNS')) for s in self.dns_servers]
        _check_lans(self.lans, wans)

        for lan in self.lans:
            lan_net = ipaddress.IPv4Interface(lan.address).network
            for wan in self.wan_links:
                if wan.address and ipaddress.IPv4Interface(wan.address).network.overlaps(lan_net):
                    raise ValueError(f'La red de {wan.interface} se solapa con la red LAN {lan_net}')

        destinations = [r.destination for r in self.routes]
        if len(set(destinations)) != len(destinations):
            raise ValueError('No se puede repetir la red de destino en las rutas')

        speeds = [w.speed_mbps for w in self.wan_links]
        if all(speeds):
            for link, weight in zip(self.wan_links, weights_from_speeds(speeds), strict=False):
                link.weight = weight
        return self

    def to_network_config(self) -> dict:
        """Lo que se guarda en `LoadBalancer.network_config`."""
        return normalize_network_config(
            self.model_dump(include={"classifier", "failover_interval", "lans", "dns_servers", "routes"})
        )


_LAN_KEYS: dict[str, object] = {
    "name": None, "interfaces": [], "use_bridge": True, "bridge_name": "bridge-lan", "vlan_id": None,
    "address": None, "dhcp": None, "client_dns": [], "isolated": False,
    "download_limit_mbps": None, "upload_limit_mbps": None,
    "client_download_limit_mbps": None, "client_upload_limit_mbps": None,
}


def _canonical_lan(lan: dict) -> dict:
    result = {key: lan.get(key, default) for key, default in _LAN_KEYS.items()}
    if result["dhcp"]:
        result["dhcp"] = {key: result["dhcp"].get(key) for key in ("range_start", "range_end", "lease_hours")}
    return result


def normalize_network_config(config: dict | None) -> dict | None:
    """
    Forma única de `network_config`, también para lo guardado con una sola LAN (clave `lan`).
    El orden de las claves es fijo para que el panel pueda comparar lo guardado con lo aplicado.
    """
    if not config:
        return config
    old = config.get("lan") or {}
    lans = [_canonical_lan(lan) for lan in config.get("lans") or ([old] if old else [])]
    dns = config.get("dns_servers") or old.get("dns_servers") or []
    return {
        "classifier": config.get("classifier"),
        "failover_interval": config.get("failover_interval"),
        "dns_servers": dns,
        "lans": lans,
        "routes": [
            {"destination": r.get("destination"), "gateway": r.get("gateway")} for r in config.get("routes") or []
        ],
    }


class LoadBalancerConfigPreview(BaseModel):
    ros_version: str | None
    script: str  # vacío cuando hay errores
    errors: list[str]
    warnings: list[str]


class LoadBalancerCreate(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    ip: str = Field(
        min_length=7,
        max_length=45,
        description="Dirección IP o host del balanceador (LAN, WAN, ZeroTier, VPN, etc.)",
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
    alert_notifications: bool = True

    # Campos de Sitios
    site_id: uuid.UUID | None = None
    new_site_name: str | None = Field(default=None, max_length=120)

    # Nodo ZeroTier vinculado (opcional)
    zerotier_node_id: str | None = Field(default=None, max_length=20)

    # Identidad de red y capacidad (opcional)
    access_type: AccessType | None = None
    lan_ip: str | None = Field(default=None, max_length=45)
    default_wan_interface: str | None = Field(default=None, max_length=64)
    ping_target: str | None = Field(default=None, max_length=64)
    bandwidth_up: int | None = Field(default=0, ge=0)
    bandwidth_down: int | None = Field(default=0, ge=0)

    @field_validator('lan_ip')
    @classmethod
    def validate_lan_ip(cls, value: str | None) -> str | None:
        return _normalize_optional_lan_ip(value)


class LoadBalancerUpdate(BaseModel):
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
    alert_notifications: bool | None = None

    # Campos de Sitios
    site_id: uuid.UUID | None = None
    new_site_name: str | None = Field(default=None, max_length=120)

    # Nodo ZeroTier vinculado (opcional)
    zerotier_node_id: str | None = Field(default=None, max_length=20)

    # Identidad de red y capacidad (opcional)
    access_type: AccessType | None = None
    lan_ip: str | None = Field(default=None, max_length=45)
    default_wan_interface: str | None = Field(default=None, max_length=64)
    ping_target: str | None = Field(default=None, max_length=64)
    bandwidth_up: int | None = Field(default=None, ge=0)
    bandwidth_down: int | None = Field(default=None, ge=0)

    @field_validator('lan_ip')
    @classmethod
    def validate_lan_ip(cls, value: str | None) -> str | None:
        return _normalize_optional_lan_ip(value)


class LoadBalancerRead(BaseModel):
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
    alert_notifications: bool = True
    hw_model: str | None
    notes: str | None
    latitude: float | None
    longitude: float | None

    site_id: uuid.UUID | None = None
    site_name: str | None = None

    # Nodo ZeroTier vinculado (opcional)
    zerotier_node_id: str | None = None

    # Identidad de red (separación gestión/VPN vs LAN)
    access_type: str | None = None
    lan_ip: str | None = None
    default_wan_interface: str | None = None
    ping_target: str | None = None
    bandwidth_up: int | None = None
    bandwidth_down: int | None = None
    effective_lan_ip: str | None = None
    effective_access_type: str | None = None
    network_fingerprint: dict[str, Any] | None = None
    alert_config: dict[str, Any] | None = None

    # Configuración de balanceo
    algorithm: BalancingAlgorithm = 'pcc'
    wan_links: list[WanLink] | None = None
    lan_links: list[LanLink] | None = None
    network_config: dict | None = None
    # Configuración (algoritmo + enlaces) de la última aplicación exitosa en el equipo.
    last_applied_config: dict | None = None
    last_script_source: str | None = None
    last_script_applied_at: datetime | None = None
    last_script_status: str | None = None

    created_at: datetime
    updated_at: datetime

    # Estado dinámico (desde Redis, no desde BD) — ver services/load_balancer/health.py
    status: str | None = None  # "online" | "degraded" | "no_internet" | "offline" | "tunnel_down" | "unknown"
    uptime: str | None = None
    ros_version: str | None = None
    zerotier_online: bool | None = None
    internet_ok: bool | None = None
    wans_down: list[str] = []
    internet_checked_at: datetime | None = None

    @field_validator('network_config')
    @classmethod
    def _normalize_network(cls, value: dict | None) -> dict | None:
        return normalize_network_config(value)

    @field_validator('last_applied_config')
    @classmethod
    def _normalize_applied(cls, value: dict | None) -> dict | None:
        if not value or not value.get('network_config'):
            return value
        return {**value, 'network_config': normalize_network_config(value['network_config'])}


class LoadBalancerStatus(BaseModel):
    load_balancer_id: uuid.UUID
    # "online"      → RouterOS API responde y salida a Internet operativa
    # "degraded"    → API responde, al menos 1 WAN caída pero otra activa
    # "no_internet" → API responde pero todas las WAN sin salida a Internet
    # "offline"     → RouterOS API no responde (y el túnel ZeroTier está OK, o no hay túnel que consultar)
    # "tunnel_down" → RouterOS API no responde Y el nodo ZeroTier no reporta a ZeroTier Central
    status: str
    ip: str
    uptime: str | None = None
    ros_version: str | None = None
    error: str | None = None
    checked_at: datetime
    zerotier_checked: bool = False
    zerotier_online: bool | None = None
    internet_ok: bool | None = None
    wans_down: list[str] = []
    internet_checked_at: datetime | None = None


class LoadBalancerBalancingUpdate(BaseModel):
    algorithm: BalancingAlgorithm
    # Se permite guardar menos de 2 enlaces (la UI los agrega de a uno con un modal);
    # el mínimo de 2 para poder balancear se exige recién al aplicar la plantilla
    # (ver POST .../apply-template).
    wan_links: list[WanLink] = Field(default_factory=list, max_length=8)


class LoadBalancerLanUpdate(BaseModel):
    lan_links: list[LanLink] = Field(default_factory=list, max_length=16)


class LoadBalancerScriptApplyResult(BaseModel):
    success: bool
    message: str
    source: str
    output: str | None = None


class LoadBalancerInterfaceRead(BaseModel):
    name: str
    running: bool
    disabled: bool
    rx_bytes: int
    tx_bytes: int
    rx_rate: int  # bps
    tx_rate: int  # bps
    address: str | None = None  # IP asignada a la interfaz (sin máscara)
    gateway: str | None = None  # Gateway vigente del cliente DHCP, si la interfaz tiene uno


class StatsPoint(BaseModel):
    timestamp: datetime
    download_bps: int
    upload_bps: int


class InterfaceStats(BaseModel):
    name: str
    role: Literal['wan', 'lan', 'bridge']
    counted_in_total: bool
    label: str | None = None
    download_bytes: int
    upload_bytes: int
    # None = sin datos en el periodo
    download_avg_bps: int | None
    upload_avg_bps: int | None
    download_peak_bps: int | None
    upload_peak_bps: int | None
    download_peak_at: datetime | None
    upload_peak_at: datetime | None
    availability_pct: float | None
    down_seconds: int
    coverage_pct: float
    outages: int
    series: list[StatsPoint]


class BytesTotals(BaseModel):
    download_bytes: int
    upload_bytes: int


class StatsTotals(BaseModel):
    wan: BytesTotals
    lan: BytesTotals


class WanShare(BaseModel):
    interface: str
    label: str | None = None
    weight: int | None = None
    priority: int | None = None
    configured_pct: float | None = None
    actual_pct: float | None = None


class ConsumptionBucket(BaseModel):
    timestamp: datetime
    interfaces: dict[str, BytesTotals]


class ConsumptionStats(BaseModel):
    unit: Literal['hour', 'day']
    buckets: list[ConsumptionBucket]


class Outage(BaseModel):
    interface: str
    started_at: datetime | None
    ended_at: datetime | None
    duration_seconds: int | None


class LoadBalancerStats(BaseModel):
    range: str
    start: datetime
    end: datetime
    bucket_seconds: int
    source: Literal['raw', 'hourly']
    interfaces: list[InterfaceStats]
    totals: StatsTotals
    wan_share: list[WanShare]
    outages: list[Outage]
    consumption: ConsumptionStats


class LoadBalancerScriptRunRead(BaseModel):
    model_config = {"from_attributes": True}

    id: uuid.UUID
    load_balancer_id: uuid.UUID
    origin: Literal['template', 'custom']
    algorithm: str | None = None
    source: str
    success: bool
    output: str | None = None
    executed_by_name: str | None = None
    created_at: datetime


class LoadBalancerPortEventRead(BaseModel):
    model_config = {"from_attributes": True}

    id: uuid.UUID
    load_balancer_id: uuid.UUID
    interface_name: str
    event_type: Literal[
        'link_down', 'link_up', 'disabled', 'enabled', 'ip_changed', 'gateway_changed',
        'link_added', 'link_removed', 'link_updated', 'algorithm_changed',
        'lan_added', 'lan_removed', 'lan_updated',
    ]
    duration_seconds: int | None = None
    detail: str | None = None
    actor_name: str | None = None
    created_at: datetime


class LoadBalancerTestResult(BaseModel):
    success: bool
    message: str
    ros_version: str | None = None
    uptime: str | None = None
    error: str | None = None
    ros_identity: str | None = None
    management_interface: str | None = None
    detected_access_type: str | None = None
    lan_candidates: list[dict[str, Any]] = []


class LoadBalancerTestPayload(BaseModel):
    ip: str
    api_port: int = 8728
    api_username: str
    password_api: str | None = None
    api_timeout: int = Field(default=10, ge=1, le=120)
    api_attempts: int = Field(default=1, ge=1, le=10)
    api_ssl: bool = False
    load_balancer_id: uuid.UUID | None = None
