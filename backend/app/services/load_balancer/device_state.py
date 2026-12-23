"""
Lectura del estado actual de un balanceador para el asistente "Balancear".
Solo ejecuta `print`: nunca modifica el equipo.
"""
import ipaddress
import logging

from app.services.router.network_fingerprint import (
    find_management_interface as _shared_find_management_interface,
)
from app.services.router.network_fingerprint import is_vpn_interface
from app.services.router.router_pool import router_pool

logger = logging.getLogger(__name__)

SUPPORTED_MAJOR_VERSION = "7"


def _truthy(value) -> bool:
    return value is True or value == "true"


def _optional(api, path: str) -> list[dict]:
    """Datos accesorios: si el menú no existe o no hay permiso, se devuelve vacío."""
    try:
        return list(api(path))
    except Exception as exc:
        logger.warning("No se pudo consultar %s: %s", path, exc)
        return []


def _yes_no(value) -> str | None:
    if value is None:
        return None
    if isinstance(value, bool):
        return "yes" if value else "no"
    return {"true": "yes", "false": "no"}.get(value, value)


def _managed(item: dict) -> bool:
    """True si lo creó ISPSETUP (lleva su etiqueta en el comentario)."""
    return "ISPSETUP" in (item.get("comment") or "")


def _interface_containing(ip: str, addresses: list[dict]) -> str | None:
    try:
        target = ipaddress.ip_address(ip)
    except ValueError:
        return None
    for entry in addresses:
        try:
            if target in ipaddress.ip_interface(entry["address"]).network:
                return entry["interface"]
        except ValueError:
            continue
    return None


def find_management_interface(
    device_ip: str,
    api_username: str,
    addresses: list[dict],
    active_users: list[dict],
    routes: list[dict] | None = None,
    interfaces: list[dict] | None = None,
) -> str | None:
    """Delega en el detector compartido (soporta IPs directas, NAT y rutas/túneles VPN)."""
    return _shared_find_management_interface(
        device_ip=device_ip,
        api_username=api_username,
        addresses=addresses,
        active_users=active_users,
        routes=routes,
        interfaces=interfaces,
    )


def read_device_state(load_balancer) -> dict:
    with router_pool.connect_to(load_balancer) as api:
        resource = list(api("/system/resource/print"))
        interfaces = list(api("/interface/print"))
        raw_addresses = list(api("/ip/address/print"))
        routes = _optional(api, "/ip/route/print")
        bridges = _optional(api, "/interface/bridge/print")
        bridge_ports = _optional(api, "/interface/bridge/port/print")
        dhcp_clients = _optional(api, "/ip/dhcp-client/print")
        dhcp_servers = _optional(api, "/ip/dhcp-server/print")
        dns = _optional(api, "/ip/dns/print")
        active_users = _optional(api, "/user/active/print")
        pools = _optional(api, "/ip/pool/print")
        dhcp_networks = _optional(api, "/ip/dhcp-server/network/print")
        filter_rules = _optional(api, "/ip/firewall/filter/print")
        vlans = _optional(api, "/interface/vlan/print")
        queues = _optional(api, "/queue/simple/print")

    version = str(resource[0].get("version") or "") if resource else ""
    addresses = [
        {
            "id": a.get(".id"),
            "interface": a.get("interface"),
            "address": a.get("address"),
            "dynamic": _truthy(a.get("dynamic")),
            "managed": _managed(a),
        }
        for a in raw_addresses
        if a.get("interface") and a.get("address") and not _truthy(a.get("disabled"))
    ]
    dns_row = dns[0] if dns else {}
    iface_types = {i.get("name"): i.get("type") for i in interfaces if i.get("name")}
    mgmt_iface = find_management_interface(
        load_balancer.ip, load_balancer.api_username, addresses, active_users, routes=routes, interfaces=interfaces
    )

    return {
        "ros_version": version or None,
        "supported": version.split(".")[0] == SUPPORTED_MAJOR_VERSION,
        "board_name": resource[0].get("board-name") if resource else None,
        "management_interface": mgmt_iface,
        "management_is_vpn": bool(mgmt_iface and is_vpn_interface(mgmt_iface, iface_types.get(mgmt_iface))),
        "interfaces": [
            {
                "name": i.get("name"),
                "type": i.get("type"),
                "running": _truthy(i.get("running")),
                "disabled": _truthy(i.get("disabled")),
            }
            for i in interfaces
        ],
        "addresses": addresses,
        "bridges": [b.get("name") for b in bridges],
        "bridge_items": [{"id": b.get(".id"), "name": b.get("name"), "managed": _managed(b)} for b in bridges],
        "bridge_ports": [
            {"id": p.get(".id"), "bridge": p.get("bridge"), "interface": p.get("interface"), "managed": _managed(p)}
            for p in bridge_ports
        ],
        "dhcp_clients": [
            {
                "id": c.get(".id"),
                "interface": c.get("interface"),
                "gateway": c.get("gateway"),
                "status": c.get("status"),
                "managed": _managed(c),
                # Valores actuales, para poder restaurarlos si hay que revertir.
                "add_default_route": _yes_no(c.get("add-default-route")),
                "use_peer_dns": c.get("use-peer-dns", "true") not in (False, "false", "no"),
                "script": c.get("script") or "",
            }
            for c in dhcp_clients
        ],
        "dhcp_servers": [
            {
                "id": s.get(".id"),
                "name": s.get("name"),
                "interface": s.get("interface"),
                "disabled": _truthy(s.get("disabled")),
                "lease_time": s.get("lease-time"),
            }
            for s in dhcp_servers
        ],
        "pools": [{"id": p.get(".id"), "name": p.get("name"), "ranges": p.get("ranges")} for p in pools],
        "dhcp_networks": [
            {
                "id": n.get(".id"),
                "address": n.get("address"),
                "gateway": n.get("gateway"),
                "dns_server": n.get("dns-server"),
                "managed": _managed(n),
            }
            for n in dhcp_networks
        ],
        "vlans": [
            {
                "id": v.get(".id"), "name": v.get("name"), "vlan_id": int(v.get("vlan-id") or 0),
                "interface": v.get("interface"), "managed": _managed(v),
            }
            for v in vlans
        ],
        # Colas simples que no creó ISPSETUP: pueden tomar el tráfico antes que los límites por LAN.
        "foreign_queues": sum(1 for q in queues if not _managed(q) and not _truthy(q.get("dynamic"))),
        # Reglas FastTrack activas (se desactivan al aplicar PCC).
        "fasttrack_rules": sum(
            1 for r in filter_rules
            if r.get("action") == "fasttrack-connection"
            and not _truthy(r.get("disabled")) and not _truthy(r.get("dynamic"))
        ),
        "dns": {
            "servers": [s for s in str(dns_row.get("servers") or "").split(",") if s],
            "allow_remote_requests": _truthy(dns_row.get("allow-remote-requests")),
        },
    }
