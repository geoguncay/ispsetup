"""
Consulta en vivo (bajo demanda, no se sondea cada 5 s) del direccionamiento y del
servidor DHCP de las LAN de un balanceador, más los clientes que más consumen.

Cada lectura es independiente: si una falla (permiso, versión de RouterOS distinta,
servicio no configurado) esa parte queda vacía en vez de romper toda la respuesta.
"""
import ipaddress
import logging

from app.services.router.router_pool import router_pool

logger = logging.getLogger(__name__)

_TOP_CLIENTS = 10


def _safe(api, path: str, **kwargs) -> list[dict]:
    try:
        return list(api(path, **kwargs))
    except Exception as e:
        logger.warning("No se pudo consultar %s: %s", path, e)
        return []


def _truthy(value) -> bool:
    return value is True or value == "true"


def _to_int(value) -> int:
    try:
        return int(value or 0)
    except (TypeError, ValueError):
        return 0


def _ip_to_int(ip: str) -> int | None:
    try:
        a, b, c, d = (int(p) for p in ip.split("."))
        return (a << 24) | (b << 16) | (c << 8) | d
    except Exception:
        return None


def _pool_size(ranges: str | None) -> int:
    """Cantidad de IPs de un pool RouterOS ("192.168.88.10-192.168.88.254,192.168.88.5")."""
    total = 0
    for part in (ranges or "").split(","):
        part = part.strip()
        if not part:
            continue
        if "-" in part:
            start, end = (_ip_to_int(p.strip()) for p in part.split("-", 1))
            if start is not None and end is not None and end >= start:
                total += end - start + 1
        else:
            total += 1
    return total


def _in_networks(ip: str, networks: list) -> bool:
    try:
        address = ipaddress.ip_address(ip)
    except ValueError:
        return False
    return any(address in network for network in networks)


def _top_clients(connections: list[dict]) -> list[dict]:
    """
    Suma por IP de origen la velocidad de las conexiones activas (orig-rate + repl-rate, bps).
    Si el equipo no expone esos campos devuelve [] y la UI oculta la columna.
    """
    by_ip: dict[str, dict] = {}
    for conn in connections:
        src = (conn.get("src-address") or "").rsplit(":", 1)[0]
        if not src or "orig-rate" not in conn:
            continue
        entry = by_ip.setdefault(src, {"address": src, "rate_bps": 0, "connections": 0})
        entry["rate_bps"] += _to_int(conn.get("orig-rate")) + _to_int(conn.get("repl-rate"))
        entry["connections"] += 1
    ranked = sorted(by_ip.values(), key=lambda e: e["rate_bps"], reverse=True)
    return ranked[:_TOP_CLIENTS]


def get_lan_details(load_balancer, lan_interfaces: list[str]) -> list[dict]:
    """
    Para cada interfaz LAN: IP/máscara, servidor DHCP (o None si no hay uno en esa
    interfaz) con su pool, uso y clientes, y los clientes que más consumen.
    """
    with router_pool.connect_to(load_balancer) as api:
        addresses = _safe(api, "/ip/address/print")
        servers = _safe(api, "/ip/dhcp-server/print")
        pools = _safe(api, "/ip/pool/print")
        leases = _safe(api, "/ip/dhcp-server/lease/print")
        connections = _safe(api, "/ip/firewall/connection/print")

    pool_by_name = {p.get("name"): p for p in pools}
    result: list[dict] = []

    for iface in lan_interfaces:
        iface_addresses = [a.get("address") for a in addresses if a.get("interface") == iface and a.get("address")]
        networks = []
        for cidr in iface_addresses:
            try:
                networks.append(ipaddress.ip_interface(cidr).network)
            except ValueError:
                continue
        server = next((s for s in servers if s.get("interface") == iface and not _truthy(s.get("disabled"))), None)

        dhcp = None
        if server:
            pool = pool_by_name.get(server.get("address-pool"), {})
            server_leases = [link for link in leases if link.get("server") == server.get("name")]
            clients = [
                {
                    "address": link.get("address") or link.get("active-address"),
                    "mac": link.get("mac-address") or link.get("active-mac-address"),
                    "hostname": link.get("host-name"),
                    "status": link.get("status"),
                }
                for link in server_leases
            ]
            dhcp = {
                "server": server.get("name"),
                "pool": server.get("address-pool"),
                "pool_ranges": pool.get("ranges"),
                "pool_size": _pool_size(pool.get("ranges")),
                "in_use": sum(1 for c in clients if c["status"] == "bound"),
                "clients": clients,
            }

        lan_connections = [c for c in connections if _in_networks((c.get("src-address") or "").rsplit(":", 1)[0], networks)]

        result.append({
            "interface": iface,
            "addresses": iface_addresses,
            "dhcp": dhcp,
            "top_clients": _top_clients(lan_connections),
        })

    return result
