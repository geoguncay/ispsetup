"""Topología de un router: puertos físicos, su función (uplink, clientes, libre) y las redes lógicas.

`read_router_topology` lee de RouterOS (solo lectura) y `build_topology` clasifica. Están separadas
para probar la clasificación sin un router.
"""
import logging
import re
from typing import Any

from app.services.router.network_fingerprint import (
    PHYSICAL_PREFIXES,
    build_network_fingerprint,
    detect_tunnel_kind,
    is_vpn_interface,
)
from app.services.router.router_pool import router_pool

logger = logging.getLogger(__name__)

# Rutas de RouterOS que se leen; cada una es opcional (p. ej. un router sin PPPoE no tiene la de servidor).
RAW_PATHS = {
    "identity": "/system/identity",
    "routerboard": "/system/routerboard",
    "interfaces": "/interface",
    "bridge_ports": "/interface/bridge/port",
    "addresses": "/ip/address",
    "routes": "/ip/route",
    "dhcp_clients": "/ip/dhcp-client",
    "dhcp_servers": "/ip/dhcp-server",
    "pppoe_servers": "/interface/pppoe-server/server",
    "pppoe_clients": "/interface/pppoe-client",
    "vlans": "/interface/vlan",
    "neighbors": "/ip/neighbor",
    "active_users": "/user/active",
}


def read_router_topology(router) -> dict:
    """Lee la configuración de interfaces del router y devuelve la topología clasificada."""
    raw: dict[str, list[dict]] = {}
    with router_pool.connect_to(router) as api:
        for key, path in RAW_PATHS.items():
            try:
                raw[key] = [dict(row) for row in api.path(path)]
            except Exception as exc:
                if key == "interfaces":
                    raise  # sin interfaces no hay topología: que falle el endpoint
                logger.debug("Topología %s: no se pudo leer %s: %s", router.name, path, exc)
                raw[key] = []
    return build_topology(
        raw,
        device_ip=getattr(router, "ip", None),
        api_username=getattr(router, "api_username", None),
        zerotier_node_id=getattr(router, "zerotier_node_id", None),
        default_wan_interface=getattr(router, "default_wan_interface", None),
    )


def _is_true(value: Any) -> bool:
    return value is True or str(value).lower() in ("true", "yes")


def _default_route_interface(route: dict) -> str | None:
    """Interfaz de salida de una ruta por defecto: `immediate-gw` ("10.0.0.1%ether1") o `gateway-status`."""
    immediate = str(route.get("immediate-gw") or "")
    if "%" in immediate:
        return immediate.split("%", 1)[1]
    status = str(route.get("gateway-status") or "")
    if " via " in status:
        return status.split(" via ", 1)[1].split()[0].strip(",")
    gateway = str(route.get("gateway") or "")
    return gateway if gateway and not gateway[0].isdigit() else None


def build_topology(
    raw: dict[str, list[dict]],
    *,
    device_ip: str | None = None,
    api_username: str | None = None,
    zerotier_node_id: str | None = None,
    default_wan_interface: str | None = None,
) -> dict:
    interfaces = raw.get("interfaces", [])
    by_name = {i.get("name"): i for i in interfaces if i.get("name")}
    vlan_parent = {v.get("name"): v.get("interface") for v in raw.get("vlans", []) if v.get("name")}
    pppoe_out_parent = {c.get("name"): c.get("interface") for c in raw.get("pppoe_clients", []) if c.get("name")}

    addresses: dict[str, list[str]] = {}
    for row in raw.get("addresses", []):
        if row.get("interface") and not _is_true(row.get("disabled")):
            addresses.setdefault(row["interface"], []).append(row.get("address", ""))

    # ── Huella de red y detección de interfaz de gestión (VPN / directa) ─────
    fingerprint = build_network_fingerprint(
        raw,
        device_ip=device_ip or "",
        api_username=api_username or "",
        zerotier_node_id=zerotier_node_id,
    )
    management_interface = fingerprint.get("management_interface")

    # ── Túneles / interfaces VPN (separados de puertos físicos y WAN) ────────
    tunnels = []
    for name, iface in sorted(by_name.items(), key=lambda kv: _port_order(kv[0])):
        if not is_vpn_interface(name, iface.get("type")):
            continue
        tunnels.append({
            "name": name,
            "type": iface.get("type"),
            "tunnel_kind": detect_tunnel_kind(name, iface.get("type")),
            "running": _is_true(iface.get("running")),
            "disabled": _is_true(iface.get("disabled")),
            "addresses": addresses.get(name, []),
            "is_management": name == management_interface,
        })

    # ── Salidas a Internet (uplinks) ─────────────────────────────────────────
    uplinks: dict[str, dict] = {}
    for route in raw.get("routes", []):
        if route.get("dst-address") != "0.0.0.0/0" or _is_true(route.get("disabled")):
            continue
        if not _is_true(route.get("active", True)):
            continue
        iface = _default_route_interface(route)
        if iface:
            uplinks.setdefault(iface, {"interface": iface, "gateway": route.get("gateway") or None, "via": "static"})
    for client in raw.get("dhcp_clients", []):
        iface = client.get("interface")
        if iface and not _is_true(client.get("disabled")):
            entry = uplinks.setdefault(iface, {"interface": iface, "gateway": None, "via": "dhcp"})
            entry["via"] = "dhcp"
            entry["gateway"] = entry["gateway"] or client.get("gateway")
    for name, parent in pppoe_out_parent.items():
        if name in uplinks:
            uplinks[name]["via"] = "pppoe"
            uplinks[name]["underlying"] = parent
    if default_wan_interface and default_wan_interface in by_name:
        uplinks.setdefault(default_wan_interface, {"interface": default_wan_interface, "gateway": None, "via": "static"})

    # Interfaz física que sostiene cada uplink (VLAN o cliente PPPoE → su interfaz padre).
    def physical_of(name: str | None) -> str | None:
        for _ in range(4):  # cadenas cortas (pppoe sobre vlan sobre ether)
            parent = vlan_parent.get(name) or pppoe_out_parent.get(name)
            if not parent:
                break
            name = parent
        return name

    wan_physical = {physical_of(name) for name in uplinks}

    # ── Bridges y sus puertos ────────────────────────────────────────────────
    bridge_members: dict[str, list[str]] = {}
    port_bridge: dict[str, str] = {}
    for row in raw.get("bridge_ports", []):
        if row.get("interface") and row.get("bridge") and not _is_true(row.get("disabled")):
            bridge_members.setdefault(row["bridge"], []).append(row["interface"])
            port_bridge[row["interface"]] = row["bridge"]
    dhcp_on = {s.get("interface") for s in raw.get("dhcp_servers", []) if not _is_true(s.get("disabled"))}
    pppoe_on = {s.get("interface") for s in raw.get("pppoe_servers", []) if not _is_true(s.get("disabled"))}

    bridges = [
        {
            "name": name,
            "ports": sorted(members),
            "addresses": addresses.get(name, []),
            "dhcp_server": name in dhcp_on,
            "pppoe_server": name in pppoe_on,
            "is_uplink": name in uplinks,
        }
        for name, members in sorted(bridge_members.items())
    ]
    uplink_bridges = {b["name"] for b in bridges if b["is_uplink"]}

    # ── Puertos físicos y su función ─────────────────────────────────────────
    ports = []
    for name, iface in by_name.items():
        if is_vpn_interface(name, iface.get("type")):
            continue
        if not name.lower().startswith(PHYSICAL_PREFIXES) and iface.get("type") not in ("ether", "wlan", "wifi"):
            continue
        bridge = port_bridge.get(name)
        port_addrs = addresses.get(name, [])
        if name in wan_physical or bridge in uplink_bridges:
            role = "wan"
        elif name in pppoe_on:
            role = "pppoe"
        elif bridge:
            role = "clients" if any(
                b["name"] == bridge and (b["dhcp_server"] or b["pppoe_server"] or b["addresses"]) for b in bridges
            ) else "bridge"
        elif name in dhcp_on:
            role = "clients"
        elif port_addrs:
            role = "transit"
        else:
            role = "free"
        ports.append({
            "name": name,
            "type": iface.get("type"),
            "running": _is_true(iface.get("running")),
            "disabled": _is_true(iface.get("disabled")),
            "comment": iface.get("comment") or None,
            "role": role,
            "bridge": bridge,
            "addresses": port_addrs,
        })
    ports.sort(key=lambda p: _port_order(p["name"]))

    uplink_rows = []
    for u in uplinks.values():
        iface_row = by_name.get(u["interface"]) or {}
        state_port = physical_of(u["interface"])
        is_vpn = is_vpn_interface(u["interface"], iface_row.get("type"))
        row = {
            **u,
            "state_port": None if is_vpn else state_port,
            "addresses": addresses.get(u["interface"], []),
            "is_vpn": is_vpn,
        }
        if iface_row:
            row["running"] = _is_true(iface_row.get("running"))
            row["disabled"] = _is_true(iface_row.get("disabled"))
        uplink_rows.append(row)

    mgmt_iface_row = by_name.get(management_interface) if management_interface else None
    management = {
        "host": device_ip,
        "interface": management_interface,
        "is_vpn": bool(
            management_interface and is_vpn_interface(management_interface, (mgmt_iface_row or {}).get("type"))
        ),
        "access_type": fingerprint.get("detected_access_type"),
    }

    return {
        "ports": ports,
        "uplinks": uplink_rows,
        "bridges": bridges,
        "tunnels": tunnels,
        "management": management,
        "pppoe_servers": [
            {"interface": s.get("interface"), "service_name": s.get("service-name") or None}
            for s in raw.get("pppoe_servers", []) if not _is_true(s.get("disabled"))
        ],
        "neighbors": _neighbors(raw.get("neighbors", [])),
        "vlans": [
            {"name": v.get("name"), "vlan_id": v.get("vlan-id"), "interface": v.get("interface"), "addresses": addresses.get(v.get("name"), [])}
            for v in raw.get("vlans", [])
        ],
        "fingerprint": fingerprint,
    }


def _neighbors(rows: list[dict]) -> list[dict]:
    """Equipos que el router ve por descubrimiento de vecinos (MNDP/CDP/LLDP), sin duplicados.

    RouterOS repite cada equipo por interfaz y a veces lista una entrada sin IP ni nombre
    (la MAC del puerto); esas se descartan.
    """
    seen: set[tuple] = set()
    result = []
    for row in rows:
        address = row.get("address4") or row.get("address") or None
        identity = (row.get("identity") or "").strip() or None
        if not address and not identity:
            continue
        interfaces = [i.strip() for i in str(row.get("interface") or "").split(",") if i.strip()]
        key = (row.get("mac-address"), address, tuple(interfaces))
        if key in seen:
            continue
        seen.add(key)
        platform = (row.get("platform") or "").strip() or None
        result.append({
            "interfaces": interfaces,
            "address": address,
            "mac": row.get("mac-address"),
            "identity": identity,
            "platform": platform,
            "board": row.get("board") or None,
            "version": (row.get("version") or "").strip() or None,
            "kind": "mikrotik" if (platform or "").lower() == "mikrotik" else "other",
        })
    return result


def _port_order(name: str) -> tuple[str, int]:
    """Orden natural: ether2 antes que ether10."""
    digits = re.search(r"\d+", name)
    return (re.sub(r"\d+", "", name), int(digits.group()) if digits else 0)
