"""Huella de red de equipos MikroTik (Router y Balanceador).

Separa la dirección IP/host de administración API (`device.ip`, frecuentemente un túnel VPN)
de la identidad real del equipo en la red física (identidad RouterOS, número de serie, MACs,
subredes locales LAN/WAN/tránsito/VPN e interfaz de administración).
"""
from __future__ import annotations

import ipaddress
import logging
from datetime import datetime, timedelta, timezone
from typing import Any

from app.services.router.router_pool import router_pool

logger = logging.getLogger(__name__)

# Tipos de interfaz RouterOS que representan túneles / VPN.
VPN_INTERFACE_TYPES = frozenset({
    "zerotier",
    "wg",
    "wireguard",
    "l2tp-in",
    "l2tp-out",
    "ovpn-in",
    "ovpn-out",
    "sstp-in",
    "sstp-out",
    "pptp-in",
    "pptp-out",
    "eoip",
    "eoipv6",
    "gre-tunnel",
    "gre6-tunnel",
    "ipip-tunnel",
    "ipipv6-tunnel",
    "ipsec",
    "6to4-tunnel",
})

VPN_INTERFACE_PREFIXES = (
    "zerotier",
    "zt",
    "wg",
    "wireguard",
    "l2tp",
    "ovpn",
    "sstp",
    "pptp",
    "eoip",
    "gre",
    "ipip",
    "tailscale",
    "vpn",
    "tun",
)

PHYSICAL_PREFIXES = ("ether", "sfp", "qsfp", "combo", "wlan", "wifi", "lte")

FINGERPRINT_PATHS = {
    "identity": "/system/identity",
    "routerboard": "/system/routerboard",
    "interfaces": "/interface",
    "bridge_ports": "/interface/bridge/port",
    "addresses": "/ip/address",
    "routes": "/ip/route",
    "dhcp_clients": "/ip/dhcp-client",
    "dhcp_servers": "/ip/dhcp-server",
    "pppoe_servers": "/interface/pppoe-server/server",
    "active_users": "/user/active",
}


def _is_true(value: Any) -> bool:
    return value is True or str(value).lower() in ("true", "yes")


def normalize_mac(mac: str | None) -> str | None:
    """Normaliza una MAC a formato AA:BB:CC:DD:EE:FF en mayúsculas; descarta nulas/ceros."""
    if not mac:
        return None
    cleaned = str(mac).strip().upper().replace("-", ":")
    if not cleaned or cleaned == "00:00:00:00:00:00" or len(cleaned) != 17:
        return None
    return cleaned


def is_vpn_interface(name: str | None, iface_type: str | None = None) -> bool:
    """True si la interfaz corresponde a un túnel o VPN (ZeroTier, WireGuard, L2TP, OVPN, etc.)."""
    t = (iface_type or "").strip().lower()
    if t in VPN_INTERFACE_TYPES:
        return True
    n = (name or "").strip().lower()
    if not n:
        return False
    return any(
        n == prefix or n.startswith(prefix) and (len(n) == len(prefix) or not n[len(prefix)].isalpha())
        for prefix in VPN_INTERFACE_PREFIXES
    )


def detect_tunnel_kind(name: str | None, iface_type: str | None = None) -> str | None:
    """Clasifica una interfaz VPN en 'zerotier', 'wireguard' o 'vpn' (o None si no es túnel)."""
    if not is_vpn_interface(name, iface_type):
        return None
    n = (name or "").strip().lower()
    t = (iface_type or "").strip().lower()
    if t == "zerotier" or n.startswith("zerotier") or n.startswith("zt"):
        return "zerotier"
    if t in ("wg", "wireguard") or n.startswith("wireguard") or n.startswith("wg"):
        return "wireguard"
    return "vpn"


def _route_interface(route: dict) -> str | None:
    immediate = str(route.get("immediate-gw") or "")
    if "%" in immediate:
        return immediate.split("%", 1)[1]
    status = str(route.get("gateway-status") or "")
    if " via " in status:
        return status.split(" via ", 1)[1].split()[0].strip(",")
    gateway = str(route.get("gateway") or "")
    return gateway if gateway and not gateway[0].isdigit() else None


def _interface_containing(ip: str, addresses: list[dict]) -> str | None:
    """Interfaz cuya subred contiene `ip`, eligiendo el prefijo más específico."""
    try:
        target = ipaddress.ip_address(ip.strip())
    except ValueError:
        return None
    best: tuple[int, str] | None = None
    for entry in addresses:
        cidr = entry.get("address") or ""
        iface = entry.get("interface")
        if not cidr or not iface:
            continue
        try:
            net = ipaddress.ip_interface(cidr).network
        except ValueError:
            continue
        if target in net and (best is None or net.prefixlen > best[0]):
            best = (net.prefixlen, iface)
    return best[1] if best else None


def _route_for_ip(ip: str, routes: list[dict]) -> str | None:
    """Interfaz de salida según la ruta activa más específica (excluyendo 0.0.0.0/0 salvo último recurso)."""
    try:
        target = ipaddress.ip_address(ip.strip())
    except ValueError:
        return None
    best_specific: tuple[int, str] | None = None
    default_iface: str | None = None
    for route in routes:
        if _is_true(route.get("disabled")) or not _is_true(route.get("active", True)):
            continue
        dst = str(route.get("dst-address") or "").strip()
        iface = _route_interface(route)
        if not dst or not iface:
            continue
        try:
            net = ipaddress.ip_network(dst, strict=False)
        except ValueError:
            continue
        if target not in net:
            continue
        if net.prefixlen == 0:
            default_iface = default_iface or iface
        elif best_specific is None or net.prefixlen > best_specific[0]:
            best_specific = (net.prefixlen, iface)
    return best_specific[1] if best_specific else default_iface


def find_management_interface(
    device_ip: str,
    api_username: str,
    addresses: list[dict],
    active_users: list[dict],
    routes: list[dict] | None = None,
    interfaces: list[dict] | None = None,
) -> str | None:
    """Interfaz por la que ISPSETUP se conecta al equipo.

    1. Busca `device_ip` directamente en `/ip/address` (cubre LAN, WAN, ZeroTier, WireGuard).
    2. Si no está en el equipo (NAT, hostname o enrutado), busca la IP origen del usuario API
       en `/user/active` dentro de las subredes directas de `/ip/address`.
    3. Si el origen API llega enrutado por una ruta específica/VPN, consulta `/ip/route`.
    4. Si sigue sin resolverse pero hay una sola interfaz VPN activa y `device_ip` es privada
       no local, no adivina falsamente — devuelve None.
    """
    clean_ip = (device_ip or "").strip()
    for entry in addresses:
        addr = str(entry.get("address") or "")
        if addr.split("/")[0] == clean_ip and entry.get("interface"):
            return entry["interface"]

    api_sources = [
        str(u.get("address") or "").strip()
        for u in active_users
        if u.get("name") == api_username and u.get("via") == "api" and u.get("address")
    ]
    for src_ip in api_sources:
        found = _interface_containing(src_ip, addresses)
        if found:
            return found

    if routes:
        for src_ip in api_sources:
            found = _route_for_ip(src_ip, routes)
            if found:
                return found

    return None


def _is_physical(name: str, iface_type: str | None) -> bool:
    return name.lower().startswith(PHYSICAL_PREFIXES) or (iface_type or "").lower() in ("ether", "wlan", "wifi")


def build_network_fingerprint(
    raw: dict[str, list[dict]],
    *,
    device_ip: str,
    api_username: str,
    zerotier_node_id: str | None = None,
    configured_lan_interfaces: set[str] | None = None,
) -> dict[str, Any]:
    """Construye la huella de red normalizada a partir de tablas RouterOS leídas."""
    identity_rows = raw.get("identity") or []
    ros_identity = (identity_rows[0].get("name") or "").strip() or None if identity_rows else None

    rb_rows = raw.get("routerboard") or []
    serial_number = (rb_rows[0].get("serial-number") or "").strip() or None if rb_rows else None

    interfaces = raw.get("interfaces") or []
    iface_types: dict[str, str | None] = {
        i["name"]: i.get("type") for i in interfaces if i.get("name")
    }

    # MACs de interfaces físicas y bridges (excluye túneles VPN / dinámicas sin MAC real).
    macs_set: set[str] = set()
    for iface in interfaces:
        name = iface.get("name") or ""
        itype = iface.get("type")
        if is_vpn_interface(name, itype):
            continue
        mac = normalize_mac(iface.get("mac-address") or iface.get("default-name-mac"))
        if mac:
            macs_set.add(mac)

    active_addresses = [
        row for row in (raw.get("addresses") or [])
        if row.get("interface") and row.get("address") and not _is_true(row.get("disabled"))
    ]

    # Determinar interfaces WAN (rutas 0.0.0.0/0 activas y clientes DHCP).
    wan_interfaces: set[str] = set()
    for route in raw.get("routes") or []:
        if route.get("dst-address") == "0.0.0.0/0" and not _is_true(route.get("disabled")) and _is_true(route.get("active", True)):
            iface = _route_interface(route)
            if iface and not is_vpn_interface(iface, iface_types.get(iface)):
                wan_interfaces.add(iface)
    for client in raw.get("dhcp_clients") or []:
        if client.get("interface") and not _is_true(client.get("disabled")):
            wan_interfaces.add(client["interface"])

    # Determinar interfaces de clientes (DHCP server, PPPoE server, bridges no-WAN, LANs declaradas).
    bridge_names = {
        row["bridge"]
        for row in (raw.get("bridge_ports") or [])
        if row.get("bridge") and not _is_true(row.get("disabled"))
    }
    bridge_names |= {
        i["name"] for i in interfaces if i.get("name") and (i.get("type") or "").lower() == "bridge"
    }
    dhcp_on = {
        s["interface"] for s in (raw.get("dhcp_servers") or [])
        if s.get("interface") and not _is_true(s.get("disabled"))
    }
    pppoe_on = {
        s["interface"] for s in (raw.get("pppoe_servers") or [])
        if s.get("interface") and not _is_true(s.get("disabled"))
    }
    client_interfaces = (dhcp_on | pppoe_on | (bridge_names - wan_interfaces) | (configured_lan_interfaces or set()))

    management_interface = find_management_interface(
        device_ip=device_ip,
        api_username=api_username,
        addresses=active_addresses,
        active_users=raw.get("active_users") or [],
        routes=raw.get("routes") or [],
        interfaces=interfaces,
    )

    parsed_addresses: list[dict[str, str]] = []
    seen_addr: set[tuple[str, str]] = set()
    for row in active_addresses:
        iface = row["interface"]
        raw_addr = str(row["address"]).strip()
        try:
            iface_ip = ipaddress.ip_interface(raw_addr)
        except ValueError:
            continue
        ip_str = str(iface_ip.ip)
        network_str = str(iface_ip.network)
        key = (iface, raw_addr)
        if key in seen_addr:
            continue
        seen_addr.add(key)

        itype = iface_types.get(iface)
        if is_vpn_interface(iface, itype):
            kind = "vpn"
        elif iface in wan_interfaces:
            kind = "wan"
        elif iface in client_interfaces:
            kind = "lan"
        elif iface_ip.network.prefixlen >= 30 and _is_physical(iface, itype):
            kind = "transit"
        elif _is_physical(iface, itype) and iface not in bridge_names:
            kind = "transit"
        else:
            kind = "lan"

        parsed_addresses.append({
            "address": raw_addr,
            "ip": ip_str,
            "network": network_str,
            "interface": iface,
            "kind": kind,
        })

    # Detectar tipo de acceso
    detected_access_type: str | None = None
    if zerotier_node_id:
        detected_access_type = "zerotier"
    elif management_interface:
        tunnel = detect_tunnel_kind(management_interface, iface_types.get(management_interface))
        detected_access_type = tunnel if tunnel else "direct"

    return {
        "ros_identity": ros_identity,
        "serial_number": serial_number,
        "macs": sorted(macs_set),
        "addresses": parsed_addresses,
        "management_interface": management_interface,
        "detected_access_type": detected_access_type,
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }


def _configured_lan_interfaces(device) -> set[str]:
    result: set[str] = set()
    lan_links = getattr(device, "lan_links", None) or []
    for item in lan_links:
        if isinstance(item, dict) and item.get("interface"):
            result.add(item["interface"])
    net_cfg = getattr(device, "network_config", None) or {}
    for lan in net_cfg.get("lans") or []:
        if not isinstance(lan, dict):
            continue
        if lan.get("use_bridge") and lan.get("bridge_name"):
            result.add(lan["bridge_name"])
        for iface in lan.get("interfaces") or []:
            result.add(iface)
    return result


def read_network_fingerprint(device, api=None) -> dict[str, Any]:
    """Lee RouterOS (solo lectura) y construye la huella de red del equipo."""
    def _collect(conn) -> dict[str, list[dict]]:
        raw: dict[str, list[dict]] = {}
        for key, path in FINGERPRINT_PATHS.items():
            try:
                raw[key] = [dict(row) for row in conn.path(path)]
            except Exception as exc:
                logger.debug("Fingerprint %s: no se pudo leer %s: %s", getattr(device, "name", "?"), path, exc)
                raw[key] = []
        return raw

    if api is not None:
        raw = _collect(api)
    else:
        with router_pool.connect_to(device, bypass_breaker=True) as conn:
            raw = _collect(conn)

    return build_network_fingerprint(
        raw,
        device_ip=device.ip,
        api_username=device.api_username,
        zerotier_node_id=getattr(device, "zerotier_node_id", None),
        configured_lan_interfaces=_configured_lan_interfaces(device),
    )


def effective_lan_ip(device) -> str | None:
    """IP LAN principal del equipo: manual (`lan_ip`) si existe, o inferida automáticamente."""
    manual = (getattr(device, "lan_ip", None) or "").strip()
    if manual:
        return manual.split("/")[0]

    # En balanceadores con LAN configurada por el asistente, priorizar la primera LAN configurada.
    net_cfg = getattr(device, "network_config", None) or {}
    for lan in net_cfg.get("lans") or []:
        addr = (lan.get("address") or "").strip() if isinstance(lan, dict) else ""
        if addr:
            return addr.split("/")[0]

    fp = getattr(device, "network_fingerprint", None) or {}
    addresses = fp.get("addresses") or []
    for kind in ("lan", "transit"):
        for entry in addresses:
            if entry.get("kind") == kind and entry.get("ip"):
                return entry["ip"]
    return None


def effective_access_type(device) -> str | None:
    """Tipo de acceso efectivo ('zerotier' | 'wireguard' | 'vpn' | 'direct' | None)."""
    explicit = getattr(device, "access_type", None)
    if explicit:
        return explicit
    if getattr(device, "zerotier_node_id", None):
        return "zerotier"
    fp = getattr(device, "network_fingerprint", None) or {}
    return fp.get("detected_access_type")


def lan_candidates_from_fingerprint(fp: dict | None) -> list[dict[str, str]]:
    """Lista de candidatas a IP LAN principal (LAN y tránsito) para selectores en la UI."""
    if not fp:
        return []
    candidates: list[dict[str, str]] = []
    seen: set[str] = set()
    for kind in ("lan", "transit"):
        for entry in fp.get("addresses") or []:
            if entry.get("kind") != kind:
                continue
            ip = entry.get("ip")
            if not ip or ip in seen:
                continue
            seen.add(ip)
            candidates.append({
                "ip": ip,
                "address": entry.get("address") or ip,
                "interface": entry.get("interface") or "",
                "kind": kind,
            })
    return candidates


def _comparable(fp: dict | None) -> dict | None:
    if not fp:
        return None
    return {k: v for k, v in fp.items() if k != "updated_at"}


def fingerprint_changed(old: dict | None, new: dict) -> bool:
    return _comparable(old) != _comparable(new)


def should_refresh_fingerprint(device, max_age_minutes: int = 30) -> bool:
    fp = getattr(device, "network_fingerprint", None)
    if not fp or not fp.get("updated_at"):
        return True
    try:
        updated = datetime.fromisoformat(fp["updated_at"])
        if updated.tzinfo is None:
            updated = updated.replace(tzinfo=timezone.utc)
        return datetime.now(timezone.utc) - updated > timedelta(minutes=max_age_minutes)
    except ValueError:
        return True


def save_device_fingerprint(db, device, fp: dict) -> bool:
    """Actualiza la huella del equipo en BD; devuelve True si persistió cambios."""
    changed = fingerprint_changed(device.network_fingerprint, fp)
    need_access_type = not device.access_type and fp.get("detected_access_type")
    if not changed and not need_access_type and not should_refresh_fingerprint(device, max_age_minutes=30):
        return False
    device.network_fingerprint = fp
    if need_access_type:
        device.access_type = fp["detected_access_type"]
    db.commit()
    return True


def devices_share_physical_identity(a, b) -> bool:
    """True si dos registros representan el mismo equipo físico (misma IP, serial o MACs)."""
    if a.ip and b.ip and a.ip == b.ip:
        return True
    fp_a = getattr(a, "network_fingerprint", None) or {}
    fp_b = getattr(b, "network_fingerprint", None) or {}
    serial_a = fp_a.get("serial_number")
    serial_b = fp_b.get("serial_number")
    if serial_a and serial_b and serial_a == serial_b:
        return True
    macs_a = set(fp_a.get("macs") or [])
    macs_b = set(fp_b.get("macs") or [])
    return bool(macs_a and macs_b and (macs_a & macs_b))
