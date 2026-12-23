"""
Capa de red del asistente "Balancear": bridge, IP, DHCP, DNS y clientes DHCP de las WAN.

Es idempotente: lo que ya está como se pide no se vuelve a crear, y solo se elimina lo que
ISPSETUP creó antes y ya no corresponde. Nada ajeno se borra. Función pura: recibe la
configuración y el estado leído del equipo, y devuelve comandos.
"""
import ipaddress
import re
from dataclasses import dataclass, field

from app.schemas.load_balancer import LoadBalancerConfig

TAG = "ISPSETUP"
POOL_NAME = "ispsetup-pool"
DHCP_SERVER_NAME = "ispsetup-dhcp"
QUEUE_NAME = "ispsetup-lan"
PCQ_PREFIX = "ispsetup-pcq"
ROLLBACK_NAME = "ispsetup-rollback"
ROLLBACK_MINUTES = 3
# Marca en las reglas FastTrack que ISPSETUP desactiva. En minúsculas a propósito: la limpieza
# borra las reglas con "ISPSETUP" en el comentario y estas son del equipo.
FASTTRACK_MARK = "ispsetup:fasttrack-off"

Command = tuple[str, dict]


@dataclass
class Removal:
    path: str  # menú, p. ej. "/ip/address"
    item_id: str
    interface: str | None  # para saber si afecta a la interfaz de administración
    label: str


@dataclass
class NetworkPlan:
    run_id: str
    removals: list[Removal] = field(default_factory=list)
    # Clientes DHCP de WAN que faltan: se crean antes de poder conocer su gateway.
    dhcp_client_commands: list[Command] = field(default_factory=list)
    commands: list[Command] = field(default_factory=list)


def _comment(run_id: str, text: str) -> str:
    # El identificador de la ejecución permite revertir solo lo creado en ella.
    return f"{TAG} {text} [{run_id}]"


def _lease(hours: int) -> str:
    days, rest = divmod(hours, 24)
    return f"{days}d{rest:02d}:00:00" if days else f"{rest:02d}:00:00"


def _managed_suffix(name: str | None, base: str) -> str | None:
    """"" para `base`, "-2" para `base-2`...; None si el nombre no es de ISPSETUP."""
    if name == base:
        return ""
    match = re.fullmatch(re.escape(base) + r"(-\d+)", name or "")
    return match.group(1) if match else None


def is_managed_dhcp_server(name: str | None) -> bool:
    return _managed_suffix(name, DHCP_SERVER_NAME) is not None


def _assign_suffixes(lans: list, servers: list[dict]) -> dict[int, str]:
    """
    Sufijo del pool y servidor DHCP de cada LAN (por posición). La LAN que ya tiene un servidor
    de ISPSETUP en su interfaz conserva el nombre, para no cortarle el DHCP al reaplicar.
    """
    existing = {
        s["interface"]: _managed_suffix(s["name"], DHCP_SERVER_NAME)
        for s in servers if is_managed_dhcp_server(s["name"])
    }
    result = {i: existing[lan.effective_interface] for i, lan in enumerate(lans)
              if lan.dhcp and lan.effective_interface in existing}
    candidates = [""] + [f"-{n}" for n in range(2, 2 * len(lans) + 2)]
    for i, lan in enumerate(lans):
        if lan.dhcp and i not in result:
            result[i] = next(c for c in candidates if c not in result.values())
    return result


def vlan_layout(config: LoadBalancerConfig) -> list[dict]:
    """
    Interfaces VLAN que necesita cada LAN con `vlan_id`. Si el puerto pertenece al bridge de
    una LAN sin VLAN, la VLAN se crea sobre ese bridge (RouterOS no la admite sobre un puerto
    esclavo). Sin bridge se llama `vlan<id>`; con bridge, una por puerto y todas dentro de él.
    """
    owner = {
        port: lan.bridge_name
        for lan in config.lans if lan.use_bridge and lan.vlan_id is None
        for port in lan.interfaces
    }
    result = []
    for lan in config.lans:
        if lan.vlan_id is None:
            continue
        for parent in dict.fromkeys(owner.get(port, port) for port in lan.interfaces):
            result.append({
                "name": f"vlan{lan.vlan_id}-{parent}" if lan.use_bridge else lan.effective_interface,
                "vlan_id": lan.vlan_id,
                "parent": parent,
                "bridge": lan.bridge_name if lan.use_bridge else None,
            })
    return result


def has_limits(config: LoadBalancerConfig) -> bool:
    return any(
        lan.download_limit_mbps or lan.upload_limit_mbps
        or lan.client_download_limit_mbps or lan.client_upload_limit_mbps
        for lan in config.lans
    )


def needs_fasttrack_off(config: LoadBalancerConfig) -> bool:
    """FastTrack salta tanto las marcas de PCC como las colas."""
    return config.algorithm == "pcc" or has_limits(config)


def _isolation_commands(config: LoadBalancerConfig) -> list[Command]:
    """Descarta el tráfico entre cada LAN aislada y las demás, en los dos sentidos."""
    pairs: dict[tuple[str, str], None] = {}
    for lan in config.lans:
        if not lan.isolated:
            continue
        for other in config.lans:
            if other is not lan:
                pairs[(lan.effective_interface, other.effective_interface)] = None
                pairs[(other.effective_interface, lan.effective_interface)] = None
    return [
        ("/ip/firewall/filter/add", {
            "chain": "forward", "in-interface": source, "out-interface": target, "action": "drop",
            "comment": f"{TAG} Aislar LAN ({source} a {target})",
        })
        for source, target in pairs
    ]


def _rate(mbps: int | None) -> str:
    return f"{mbps}M" if mbps else "0"  # 0 = sin límite


def _limit_commands(config: LoadBalancerConfig) -> list[Command]:
    """
    Una cola simple por LAN con límite (formato RouterOS subida/descarga). El límite por
    equipo usa PCQ: reparte por IP de origen al subir y por IP de destino al bajar.
    """
    commands: list[Command] = []
    for lan in config.lans:
        per_client = (lan.client_upload_limit_mbps, lan.client_download_limit_mbps)
        if not (lan.upload_limit_mbps or lan.download_limit_mbps or any(per_client)):
            continue
        interface = lan.effective_interface
        queue = {
            "name": f"{QUEUE_NAME}-{interface}",
            "target": str(ipaddress.IPv4Interface(lan.address).network),
            "max-limit": f"{_rate(lan.upload_limit_mbps)}/{_rate(lan.download_limit_mbps)}",
            "comment": f"{TAG} Limite ({interface})",
        }
        if any(per_client):
            types = []
            for mbps, way, classifier in zip(per_client, ("up", "down"), ("src-address", "dst-address"), strict=False):
                if not mbps:
                    types.append("default-small")
                    continue
                name = f"{PCQ_PREFIX}-{way}-{interface}"
                commands.append(("/queue/type/add", {
                    "name": name, "kind": "pcq", "pcq-rate": _rate(mbps), "pcq-classifier": classifier,
                }))
                types.append(name)
            queue["queue"] = "/".join(types)
        commands.append(("/queue/simple/add", queue))
    return commands


def build_network_plan(config: LoadBalancerConfig, state: dict, run_id: str) -> NetworkPlan:
    plan = NetworkPlan(run_id=run_id)
    lans = config.lans
    interfaces = [lan.effective_interface for lan in lans]

    # ── Estado deseado ──
    desired_bridges = {lan.bridge_name for lan in lans if lan.use_bridge}
    untagged_ports = [
        (lan.bridge_name, port) for lan in lans if lan.use_bridge and lan.vlan_id is None for port in lan.interfaces
    ]
    vlans = vlan_layout(config)
    vlan_ports = [(v["bridge"], v["name"]) for v in vlans if v["bridge"]]
    desired_ports = set(untagged_ports) | set(vlan_ports)

    # VLAN de ISPSETUP que sobran o cambiaron; lo que colgaba de ellas se vuelve a crear.
    wanted_vlans = {(v["name"], v["vlan_id"], v["parent"]) for v in vlans}
    current_vlans = state.get("vlans", [])
    stale_vlans = [
        v for v in current_vlans if v["managed"] and (v["name"], v["vlan_id"], v["interface"]) not in wanted_vlans
    ]
    recreated = {v["name"] for v in stale_vlans}
    desired_addresses = {
        (lan.effective_interface, ipaddress.IPv4Interface(lan.address).with_prefixlen) for lan in lans
    }
    desired_addresses |= {(w.interface, w.address) for w in config.wan_links if w.address}
    dhcp_wans = [w.interface for w in config.wan_links if w.mode == "dhcp"]

    # ── Qué de lo ya existente se conserva ──
    suffixes = _assign_suffixes(lans, state["dhcp_servers"])
    pools = {p["name"]: p for p in state["pools"]}
    servers = {s["name"]: s for s in state["dhcp_servers"]}
    managed_networks = [n for n in state["dhcp_networks"] if n["managed"]]
    dhcp: list[dict] = []  # una entrada por LAN con servidor DHCP
    for index, suffix in sorted(suffixes.items()):
        lan = lans[index]
        local = ipaddress.IPv4Interface(lan.address)
        ranges = f"{lan.dhcp.range_start}-{lan.dhcp.range_end}"
        lease = _lease(lan.dhcp.lease_hours)
        pool_name, server_name = f"{POOL_NAME}{suffix}", f"{DHCP_SERVER_NAME}{suffix}"
        pool, server = pools.get(pool_name), servers.get(server_name)
        keep_pool = bool(pool and pool["ranges"] == ranges)
        keep_server = bool(
            server and keep_pool and lan.effective_interface not in recreated
            and server["interface"] == lan.effective_interface and server.get("lease_time") in (None, lease)
        )
        # (red, gateway, DNS que reciben los clientes: el router salvo que la LAN tenga los suyos)
        wanted = (str(local.network), str(local.ip), ",".join(lan.client_dns) or str(local.ip))
        keep_network = next(
            (n for n in managed_networks if (n["address"], n["gateway"], n["dns_server"]) == wanted), None
        )
        dhcp.append({
            "interface": lan.effective_interface, "ranges": ranges, "lease": lease,
            "pool": pool_name, "server": server_name, "keep_pool": keep_pool, "keep_server": keep_server,
            "network": wanted, "keep_network": keep_network,
        })

    # ── Eliminaciones (en orden de dependencias) ──
    kept_servers = {d["server"] for d in dhcp if d["keep_server"]}
    kept_pools = {d["pool"] for d in dhcp if d["keep_pool"]}
    kept_networks = [d["keep_network"] for d in dhcp if d["keep_network"]]
    for server in state["dhcp_servers"]:
        if is_managed_dhcp_server(server["name"]) and server["name"] not in kept_servers:
            plan.removals.append(
                Removal("/ip/dhcp-server", server["id"], server["interface"], f"servidor DHCP {server['name']}")
            )
    for entry in managed_networks:
        if entry not in kept_networks:
            plan.removals.append(Removal("/ip/dhcp-server/network", entry["id"], None, f"red DHCP {entry['address']}"))
    for pool in state["pools"]:
        if _managed_suffix(pool["name"], POOL_NAME) is not None and pool["name"] not in kept_pools:
            plan.removals.append(Removal("/ip/pool", pool["id"], None, f"rango DHCP {pool['name']}"))
    for entry in state["addresses"]:
        if entry["managed"] and (
            (entry["interface"], entry["address"]) not in desired_addresses or entry["interface"] in recreated
        ):
            plan.removals.append(
                Removal("/ip/address", entry["id"], entry["interface"], f"IP {entry['address']} de {entry['interface']}")
            )
    for entry in state["bridge_ports"]:
        if entry["managed"] and (
            (entry["bridge"], entry["interface"]) not in desired_ports or entry["interface"] in recreated
        ):
            plan.removals.append(Removal(
                "/interface/bridge/port", entry["id"], entry["interface"],
                f"puerto {entry['interface']} del bridge {entry['bridge']}",
            ))
    # Antes que los bridges: una VLAN puede estar creada sobre uno de ellos.
    for entry in stale_vlans:
        plan.removals.append(Removal("/interface/vlan", entry["id"], entry["name"], f"VLAN {entry['name']}"))
    for entry in state["bridge_items"]:
        if entry["managed"] and entry["name"] not in desired_bridges:
            plan.removals.append(
                Removal("/interface/bridge", entry["id"], entry["name"], f"bridge {entry['name']}")
            )
    for entry in state["dhcp_clients"]:
        if entry["managed"] and entry["interface"] not in dhcp_wans:
            plan.removals.append(Removal(
                "/ip/dhcp-client", entry["id"], entry["interface"], f"cliente DHCP de {entry['interface']}"
            ))

    # ── Creaciones ──
    existing_clients = {c["interface"] for c in state["dhcp_clients"]}
    for name in dhcp_wans:
        if name not in existing_clients:
            plan.dhcp_client_commands.append(("/ip/dhcp-client/add", {
                "interface": name, "add-default-route": "no", "use-peer-dns": "no",
                "disabled": "no", "comment": _comment(run_id, f"WAN ({name})"),
            }))

    for lan in lans:
        if lan.use_bridge and lan.bridge_name not in state["bridges"]:
            plan.commands.append((
                "/interface/bridge/add", {"name": lan.bridge_name, "comment": _comment(run_id, "LAN")}
            ))
    current_ports = {
        (p["bridge"], p["interface"]) for p in state["bridge_ports"] if p["interface"] not in recreated
    }

    def add_port(bridge: str, port: str) -> None:
        if (bridge, port) not in current_ports:
            plan.commands.append(("/interface/bridge/port/add", {
                "bridge": bridge, "interface": port, "comment": _comment(run_id, "LAN"),
            }))

    for bridge, port in untagged_ports:
        add_port(bridge, port)
    existing_vlans = {v["name"] for v in current_vlans} - recreated
    for vlan in vlans:
        if vlan["name"] not in existing_vlans:
            plan.commands.append(("/interface/vlan/add", {
                "name": vlan["name"], "vlan-id": str(vlan["vlan_id"]), "interface": vlan["parent"],
                "comment": _comment(run_id, "VLAN"),
            }))
    for bridge, port in vlan_ports:
        add_port(bridge, port)

    current_addresses = {(a["interface"], a["address"]) for a in state["addresses"]}
    for iface, address in sorted(desired_addresses, key=lambda item: (item[0] not in interfaces, item)):
        if (iface, address) not in current_addresses or iface in recreated:
            plan.commands.append((
                "/ip/address/add", {"interface": iface, "address": address, "comment": _comment(run_id, "IP")}
            ))

    for item in dhcp:
        if not item["keep_pool"]:
            plan.commands.append(("/ip/pool/add", {"name": item["pool"], "ranges": item["ranges"]}))
        if not item["keep_server"]:
            plan.commands.append(("/ip/dhcp-server/add", {
                "name": item["server"], "interface": item["interface"], "address-pool": item["pool"],
                "lease-time": item["lease"], "disabled": "no",
            }))
        network, gateway, dns_server = item["network"]
        foreign_network = any(n["address"] == network and not n["managed"] for n in state["dhcp_networks"])
        if not item["keep_network"] and not foreign_network:
            plan.commands.append(("/ip/dhcp-server/network/add", {
                "address": network, "gateway": gateway, "dns-server": dns_server,
                "comment": _comment(run_id, "LAN"),
            }))

    plan.commands += _limit_commands(config)
    plan.commands += _isolation_commands(config)

    # El equipo atiende DNS para la LAN: se bloquea desde las WAN antes de habilitarlo,
    # para no quedar como resolutor abierto en internet.
    for index, wan in enumerate(config.wan_links, start=1):
        for protocol in ("udp", "tcp"):
            plan.commands.append(("/ip/firewall/filter/add", {
                "chain": "input", "in-interface": wan.interface, "protocol": protocol, "dst-port": "53",
                "action": "drop", "comment": f"{TAG} DNS bloqueado desde WAN{index}",
            }))
    plan.commands.append((
        "/ip/dns/set", {"servers": ",".join(config.dns_servers), "allow-remote-requests": "yes"}
    ))
    return plan


def _quoted(value: str) -> str:
    return '"' + value.replace("\\", "\\\\").replace('"', '\\"').replace("$", "\\$").replace("\n", "\\n") + '"'


def build_rollback_script(config: LoadBalancerConfig, state: dict, plan: NetworkPlan) -> str:
    """
    Script que el propio equipo ejecuta si ISPSETUP no vuelve a conectar tras aplicar:
    quita el balanceo y lo creado en esta ejecución, y restaura DNS y clientes DHCP.
    No reconstruye una aplicación anterior de ISPSETUP.
    """
    run = f'comment~"{plan.run_id}"'
    lines = [
        f'/tool netwatch remove [find where comment~"{TAG}"]',
        f'/queue simple remove [find where comment~"{TAG}"]',
        f'/queue type remove [find where name~"^{PCQ_PREFIX}"]',
        f'/ip firewall filter remove [find where comment~"{TAG}"]',
        f'/ip firewall mangle remove [find where comment~"{TAG}"]',
        f'/ip firewall nat remove [find where comment~"{TAG}"]',
        f'/ip route remove [find where comment~"{TAG}"]',
        '/routing table remove [find where name~"^ispsetup-"]',
        f'/interface list member remove [find where comment~"{TAG}"]',
        '/interface list remove [find where name="ispsetup-lan"]',
    ]
    def created(path: str) -> list[str]:
        return [params["name"] for command, params in plan.commands if command == path]

    lines += [f'/ip dhcp-server remove [find where name="{name}"]' for name in created("/ip/dhcp-server/add")]
    lines.append(f"/ip dhcp-server network remove [find where {run}]")
    lines += [f'/ip pool remove [find where name="{name}"]' for name in created("/ip/pool/add")]
    # Sin balanceo ya no hace falta tener FastTrack apagado.
    lines.append(f'/ip firewall filter enable [find where comment~"{FASTTRACK_MARK}"]')
    lines += [
        f"/ip address remove [find where {run}]",
        f"/interface bridge port remove [find where {run}]",
        f"/interface vlan remove [find where {run}]",
        f"/interface bridge remove [find where {run}]",
        f"/ip dhcp-client remove [find where {run}]",
    ]
    dhcp_wans = {w.interface for w in config.wan_links if w.mode == "dhcp"}
    for client in state["dhcp_clients"]:
        if client["interface"] in dhcp_wans or TAG in (client.get("script") or ""):
            lines.append(
                f'/ip dhcp-client set [find where interface={_quoted(client["interface"])}] '
                f'add-default-route={client.get("add_default_route") or "yes"} '
                f'use-peer-dns={"yes" if client.get("use_peer_dns", True) else "no"} '
                f'script={_quoted(client.get("script") or "")}'
            )
    dns = state["dns"]
    lines.append(
        f'/ip dns set servers={_quoted(",".join(dns["servers"]))} '
        f'allow-remote-requests={"yes" if dns["allow_remote_requests"] else "no"}'
    )
    lines.append(f'/system scheduler remove [find where name="{ROLLBACK_NAME}"]')
    return "\n".join(lines)
