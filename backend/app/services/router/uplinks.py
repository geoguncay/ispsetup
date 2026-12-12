"""Relación "Conectado a" entre equipos (router → balanceador u otro router) para la topología."""
from __future__ import annotations

import ipaddress
import uuid

from sqlalchemy.orm import Session

from app.models.client import Client
from app.models.load_balancer import LoadBalancer
from app.models.router import Router
from app.services.router.network_fingerprint import normalize_mac

UPLINK_TYPES = ("load_balancer", "router")
MAX_CHAIN = 16  # tope defensivo al recorrer la cadena


class UplinkError(ValueError):
    """Vínculo inválido; el mensaje es apto para mostrar al usuario."""


def validate_uplink(db: Session, router: Router, uplink_type: str | None, uplink_id: uuid.UUID | None) -> None:
    """Comprueba que el destino exista, no sea el propio router y no cierre un ciclo."""
    if uplink_type is None and uplink_id is None:
        return
    if uplink_type is None or uplink_id is None:
        raise UplinkError("El tipo y el equipo van juntos.")
    if uplink_type not in UPLINK_TYPES:
        raise UplinkError("Tipo de equipo no válido.")
    if uplink_type == "load_balancer":
        if not db.get(LoadBalancer, uplink_id):
            raise UplinkError("Balanceador no encontrado.")
        return  # un balanceador no cuelga de otro equipo: no puede cerrar un ciclo
    if uplink_id == router.id:
        raise UplinkError("Un router no puede conectarse a sí mismo.")
    current = db.get(Router, uplink_id)
    if not current:
        raise UplinkError("Router no encontrado.")
    for _ in range(MAX_CHAIN):
        if current is None or current.uplink_type != "router":
            return
        if current.uplink_id == router.id:
            raise UplinkError("Esa conexión crearía un ciclo entre routers.")
        current = db.get(Router, current.uplink_id)


def get_upstream(db: Session, router: Router):
    """Equipo del que cuelga el router, o None (también si el vinculado ya no existe)."""
    if not router.uplink_type or not router.uplink_id:
        return None
    model = LoadBalancer if router.uplink_type == "load_balancer" else Router
    return db.get(model, router.uplink_id)


def get_downstream(db: Session, device) -> list[Router]:
    """Routers que declaran colgar de este equipo (un router o un balanceador)."""
    kind = "load_balancer" if isinstance(device, LoadBalancer) else "router"
    return (
        db.query(Router)
        .filter(Router.uplink_type == kind, Router.uplink_id == device.id, Router.active == True)  # noqa: E712
        .order_by(Router.name)
        .all()
    )


def client_counts(db: Session, router: Router) -> dict[str, int]:
    """Clientes activos del router por método de acceso."""
    counts = {"static": 0, "pppoe": 0}
    rows = (
        db.query(Client.access_method)
        .filter(Client.router_id == router.id, Client.active == True)  # noqa: E712
        .all()
    )
    for (method,) in rows:
        counts[method] = counts.get(method, 0) + 1
    return counts


def _device_local_ips(device) -> list[tuple[str, str | None, str | None]]:
    """Devuelve lista de `(ip, interface, lan_name)` conocidas del equipo (fingerprint, LANs y IP base)."""
    entries: list[tuple[str, str | None, str | None]] = []
    seen: set[str] = set()

    def _add(ip_raw: str | None, iface: str | None = None, lan_name: str | None = None) -> None:
        if not ip_raw:
            return
        ip = str(ip_raw).strip().split("/", 1)[0]
        if ip and ip not in seen:
            seen.add(ip)
            entries.append((ip, iface, lan_name))

    # LANs configuradas en balanceadores (tienen nombre amigable)
    net_cfg = getattr(device, "network_config", None) or {}
    for lan in net_cfg.get("lans") or []:
        if not isinstance(lan, dict):
            continue
        iface = lan.get("bridge_name") if lan.get("use_bridge") else (lan.get("interfaces") or [None])[0]
        _add(lan.get("address"), iface, lan.get("name"))

    # Huella de red descubierta de RouterOS
    fp = getattr(device, "network_fingerprint", None) or {}
    for addr in fp.get("addresses") or []:
        if isinstance(addr, dict):
            _add(addr.get("ip") or addr.get("address"), addr.get("interface"), None)

    # IP LAN manual y WANs estáticas (LB)
    _add(getattr(device, "lan_ip", None), None, None)
    for wan in getattr(device, "wan_links", None) or []:
        if isinstance(wan, dict):
            _add(wan.get("address"), wan.get("interface"), wan.get("name"))

    # IP de gestión API (último recurso; útil cuando no es VPN o no hay fingerprint aún)
    _add(getattr(device, "ip", None), None, None)
    return entries


def _unique_index(items: list[tuple[str, tuple[str, object]]]) -> dict[str, tuple[str, object]]:
    """Construye un índice omitiendo claves ambiguas que pertenezcan a más de un equipo."""
    owners: dict[str, set[tuple[str, uuid.UUID]]] = {}
    values: dict[str, tuple[str, object]] = {}
    for key, pair in items:
        kind, device = pair
        owners.setdefault(key, set()).add((kind, device.id))
        values[key] = pair
    return {k: v for k, v in values.items() if len(owners[k]) == 1}


def match_neighbors(db: Session, target: Router, topology: dict) -> list[dict]:
    """Cruza los vecinos detectados con los equipos registrados y sugiere conexiones.

    Prioridad de coincidencia (resiliente cuando `device.ip` es una VPN):
      1. MAC física/bridge de `network_fingerprint.macs`
      2. Cualquier IP local unívoca del equipo (fingerprint, LANs configuradas, `lan_ip`, `ip`)
      3. Identidad RouterOS (`network_fingerprint.ros_identity`)
      4. Nombre en ISPSETUP (`device.name`)

    Solo sugiere: nunca cambia nada.
    """
    routers = db.query(Router).filter(Router.active == True, Router.id != target.id).all()  # noqa: E712
    balancers = db.query(LoadBalancer).filter(LoadBalancer.active == True).all()  # noqa: E712
    devices: list[tuple[str, object]] = [("router", r) for r in routers] + [("load_balancer", b) for b in balancers]

    mac_items: list[tuple[str, tuple[str, object]]] = []
    ip_items: list[tuple[str, tuple[str, object]]] = []
    ros_id_items: list[tuple[str, tuple[str, object]]] = []
    name_items: list[tuple[str, tuple[str, object]]] = []

    for kind, device in devices:
        fp = getattr(device, "network_fingerprint", None) or {}
        for mac in fp.get("macs") or []:
            norm = normalize_mac(mac)
            if norm:
                mac_items.append((norm, (kind, device)))
        for ip, _iface, _lan_name in _device_local_ips(device):
            ip_items.append((ip, (kind, device)))
        ros_id = (fp.get("ros_identity") or "").strip().lower()
        if ros_id:
            ros_id_items.append((ros_id, (kind, device)))
        name_key = device.name.strip().lower()
        if name_key:
            name_items.append((name_key, (kind, device)))

    by_mac = _unique_index(mac_items)
    by_ip = _unique_index(ip_items)
    by_ros_id = _unique_index(ros_id_items)
    by_name = _unique_index(name_items)

    ports = {p["name"]: p for p in topology.get("ports", [])}
    wan_interfaces = {n for n, p in ports.items() if p["role"] == "wan"} | {
        u["interface"] for u in topology.get("uplinks", [])
    }
    for bridge in topology.get("bridges", []):
        if bridge.get("is_uplink"):
            wan_interfaces.add(bridge["name"])

    current_up = (target.uplink_type, target.uplink_id)
    enriched = []
    for neighbor in topology.get("neighbors", []):
        found = None
        matched_by: str | None = None

        n_mac = normalize_mac(neighbor.get("mac"))
        n_addr = (neighbor.get("address") or "").strip() or None
        n_ident = (neighbor.get("identity") or "").strip().lower() or None

        if n_mac and n_mac in by_mac:
            found, matched_by = by_mac[n_mac], "mac"
        elif n_addr and n_addr in by_ip:
            found, matched_by = by_ip[n_addr], "local_ip"
        elif n_ident and n_ident in by_ros_id:
            found, matched_by = by_ros_id[n_ident], "ros_identity"
        elif n_ident and n_ident in by_name:
            found, matched_by = by_name[n_ident], "name"

        match = None
        suggestion = None
        if found:
            kind, device = found
            match = {"type": kind, "id": str(device.id), "name": device.name}
            seen_on = set(neighbor["interfaces"])
            physical_seen = seen_on & set(ports)
            if seen_on & wan_interfaces and current_up != (kind, device.id):
                suggestion = "upstream"
            elif (
                kind == "router"
                and physical_seen
                and not (seen_on & wan_interfaces)
                and (device.uplink_type, device.uplink_id) != ("router", target.id)
            ):
                suggestion = "downstream"
        enriched.append({**neighbor, "match": match, "matched_by": matched_by, "suggestion": suggestion})
    return enriched


def infer_upstream_from_gateways(db: Session, target: Router, topology: dict) -> dict | None:
    """Infiere el equipo aguas arriba cruzando `uplink.gateway` contra IPs locales conocidas.

    Funciona incluso cuando MNDP/CDP/LLDP está deshabilitado en MikroTik.
    Solo sugiere cuando la IP del gateway pertenece de forma unívoca a un equipo distinto
    al ya configurado en `target.uplink_*`.
    """
    uplinks = topology.get("uplinks") or []
    gateways = [(u.get("interface"), (u.get("gateway") or "").strip()) for u in uplinks if u.get("gateway")]
    if not gateways:
        return None

    routers = db.query(Router).filter(Router.active == True, Router.id != target.id).all()  # noqa: E712
    balancers = db.query(LoadBalancer).filter(LoadBalancer.active == True).all()  # noqa: E712
    devices: list[tuple[str, object]] = [("load_balancer", b) for b in balancers] + [("router", r) for r in routers]

    # Mapear IP → lista de (kind, device, remote_interface, lan_name)
    ip_owners: dict[str, list[tuple[str, object, str | None, str | None]]] = {}
    for kind, device in devices:
        for ip, remote_iface, lan_name in _device_local_ips(device):
            ip_owners.setdefault(ip, []).append((kind, device, remote_iface, lan_name))

    current_up = (target.uplink_type, target.uplink_id)
    for local_iface, gw in gateways:
        matches = ip_owners.get(gw) or []
        unique_devices = {(k, d.id) for k, d, _, _ in matches}
        if len(unique_devices) != 1:
            continue
        kind, device, remote_iface, lan_name = matches[0]
        if current_up == (kind, device.id):
            continue
        return {
            "type": kind,
            "id": str(device.id),
            "name": device.name,
            "gateway": gw,
            "interface": local_iface,
            "remote_interface": remote_iface,
            "lan_name": lan_name,
        }
    return None


def resolve_downstream_link_info(parent_device, child_router: Router) -> dict | None:
    """Identifica por qué LAN/subred del equipo padre se conecta un router hijo (si se puede inferir)."""
    parent_nets: list[tuple[ipaddress.IPv4Network | ipaddress.IPv6Network, str | None, str | None]] = []

    net_cfg = getattr(parent_device, "network_config", None) or {}
    for lan in net_cfg.get("lans") or []:
        if not isinstance(lan, dict) or not lan.get("address"):
            continue
        try:
            net = ipaddress.ip_interface(lan["address"]).network
        except ValueError:
            continue
        iface = lan.get("bridge_name") if lan.get("use_bridge") else (lan.get("interfaces") or [None])[0]
        parent_nets.append((net, iface, lan.get("name")))

    parent_fp = getattr(parent_device, "network_fingerprint", None) or {}
    for addr in parent_fp.get("addresses") or []:
        if not isinstance(addr, dict) or addr.get("kind") == "vpn":
            continue
        cidr = addr.get("address")
        if not cidr:
            continue
        try:
            net = ipaddress.ip_interface(cidr).network
        except ValueError:
            continue
        if not any(existing == net for existing, _, _ in parent_nets):
            parent_nets.append((net, addr.get("interface"), None))

    if not parent_nets:
        return None

    # Buscar IPs WAN o de tránsito del router hijo que caigan dentro de una subred del padre
    child_fp = getattr(child_router, "network_fingerprint", None) or {}
    candidates: list[tuple[str, str | None]] = []
    for preferred_kind in ("wan", "transit", "lan"):
        for addr in child_fp.get("addresses") or []:
            if isinstance(addr, dict) and addr.get("kind") == preferred_kind and addr.get("ip"):
                candidates.append((addr["ip"], addr.get("interface")))
    if child_router.ip:
        candidates.append((child_router.ip, None))

    for ip_str, child_iface in candidates:
        try:
            ip_obj = ipaddress.ip_address(ip_str)
        except ValueError:
            continue
        for net, parent_iface, lan_name in parent_nets:
            if ip_obj in net:
                return {
                    "lan_interface": parent_iface,
                    "lan_name": lan_name,
                    "lan_network": str(net),
                    "child_ip": ip_str,
                    "child_interface": child_iface,
                }
    return None
