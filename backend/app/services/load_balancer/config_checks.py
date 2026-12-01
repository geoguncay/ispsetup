"""
Contraste de la configuración del asistente con el estado real del equipo.
Función pura: devuelve errores (impiden aplicar) y advertencias (informan).
"""
import ipaddress

from app.schemas.load_balancer import LoadBalancerConfig
from app.services.load_balancer.network_builder import (
    build_network_plan,
    has_limits,
    is_managed_dhcp_server,
    needs_fasttrack_off,
    vlan_layout,
)


def check_against_device(config: LoadBalancerConfig, state: dict) -> tuple[list[str], list[str]]:
    errors: list[str] = []
    warnings: list[str] = []

    existing = {i["name"] for i in state["interfaces"]}
    addresses: dict[str, list[str]] = {}
    for entry in state["addresses"]:
        addresses.setdefault(entry["interface"], []).append(entry["address"])
    bridge_of = {p["interface"]: p["bridge"] for p in state["bridge_ports"]}
    dhcp_client_interfaces = {c["interface"] for c in state["dhcp_clients"]}

    wan_interfaces = [w.interface for w in config.wan_links]
    lan_ports = list(dict.fromkeys(port for lan in config.lans for port in lan.interfaces))
    # Los puertos de una LAN sin VLAN son los que se modifican (pasan a un bridge o reciben la IP).
    untagged_ports = [port for lan in config.lans if lan.vlan_id is None for port in lan.interfaces]
    for name in wan_interfaces + lan_ports:
        if name not in existing:
            errors.append(f"La interfaz {name} no existe en el equipo")

    for lan in config.lans:
        if lan.use_bridge and lan.bridge_name in existing and lan.bridge_name not in state["bridges"]:
            errors.append(f"{lan.bridge_name} ya existe en el equipo y no es un bridge: usa otro nombre")

    # ── Interfaz de administración: no se puede tocar, o se perdería el acceso ──
    management = state["management_interface"]
    if management is None:
        warnings.append(
            "No se pudo determinar por qué interfaz se conecta ISPSETUP: verifica que los cambios no la afecten"
        )
    else:
        protected = {management} | {port for port, bridge in bridge_of.items() if bridge == management}
        if management in bridge_of:
            protected.add(bridge_of[management])
        # Meter la interfaz de administración en un bridge corta la conexión.
        for lan in config.lans:
            if lan.use_bridge and lan.vlan_id is None:
                current = {p["interface"] for p in state["bridge_ports"] if p["bridge"] == lan.bridge_name}
                for name in sorted(protected & set(lan.interfaces) - current):
                    errors.append(f"{name} se usa para administrar el equipo: no puede formar parte de la LAN")
        for removal in build_network_plan(config, state, "check").removals:
            if removal.interface in protected:
                errors.append(
                    f"{removal.interface} se usa para administrar el equipo: no se puede quitar {removal.label}"
                )
        for wan in config.wan_links:
            if wan.interface not in protected:
                continue
            current = addresses.get(wan.interface, [])
            changes_address = wan.mode == "static" and wan.address and wan.address not in current
            adds_client = wan.mode == "dhcp" and wan.interface not in dhcp_client_interfaces
            if changes_address or adds_client:
                errors.append(
                    f"{wan.interface} se usa para administrar el equipo: no se puede cambiar su direccionamiento"
                )

    # ── Configuración preexistente: se avisa, no se borra ──
    for name in wan_interfaces:
        if name in bridge_of:
            warnings.append(f"La interfaz WAN {name} es puerto del bridge {bridge_of[name]}")
    for lan in config.lans:
        if lan.vlan_id is not None:
            continue
        for name in lan.interfaces:
            current_bridge = bridge_of.get(name)
            managed = any(p["interface"] == name and p["managed"] for p in state["bridge_ports"])
            if current_bridge and current_bridge != lan.effective_interface and not managed:
                errors.append(
                    f"La interfaz {name} ya es puerto del bridge {current_bridge}: quítala de ese bridge "
                    "o usa el bridge como LAN"
                )
    # Un puerto que entra a un bridge deja de atender su propio servidor DHCP.
    for lan in config.lans:
        if not lan.use_bridge or lan.vlan_id is not None:
            continue
        for server in state["dhcp_servers"]:
            if (
                server["interface"] in lan.interfaces
                and not server["disabled"]
                and not is_managed_dhcp_server(server["name"])
            ):
                errors.append(
                    f"{server['interface']} tiene el servidor DHCP {server['name']} y dejaría de funcionar al "
                    f"entrar en el bridge {lan.bridge_name}: desactívalo en el equipo o pásalo al bridge"
                )
    for name in untagged_ports:
        if name in dhcp_client_interfaces:
            warnings.append(f"La interfaz LAN {name} tiene un cliente DHCP configurado")
    for lan in config.lans:
        if lan.use_bridge and lan.vlan_id is None:
            for name in lan.interfaces:
                if addresses.get(name):
                    warnings.append(
                        f"La interfaz {name} tiene IP propia ({', '.join(addresses[name])}) y pasará a un bridge"
                    )

    for wan in config.wan_links:
        current = addresses.get(wan.interface, [])
        if wan.mode == "static" and wan.address and current and wan.address not in current:
            warnings.append(f"{wan.interface} ya tiene la IP {', '.join(current)}")
        if wan.mode == "dhcp" and wan.interface not in dhcp_client_interfaces:
            warnings.append(f"{wan.interface} no tiene cliente DHCP configurado")

    for lan in config.lans:
        interface = lan.effective_interface
        current = addresses.get(interface, [])
        if current and lan.address not in current:
            warnings.append(f"{interface} ya tiene la IP {', '.join(current)}")
        for server in state["dhcp_servers"]:
            if server["interface"] == interface and not server["disabled"] and not is_managed_dhcp_server(server["name"]):
                message = f"Ya existe el servidor DHCP {server['name']} en {interface}"
                if lan.dhcp:
                    errors.append(f"{message}: desactívalo en el equipo o no crees uno nuevo")
                else:
                    warnings.append(message)

    for wan in config.wan_links:
        if wan.mode == "static" and wan.interface in dhcp_client_interfaces:
            warnings.append(f"{wan.interface} tiene un cliente DHCP activo además de la IP fija")
    lan_networks = [str(ipaddress.IPv4Interface(lan.address).network) for lan in config.lans]
    for route in config.routes:
        for network in lan_networks:
            warnings.append(
                f"En el MikroTik {route.gateway} agrega la ruta de regreso: /ip route add "
                f"dst-address={network} gateway=<IP de este equipo hacia él>"
            )

    # ── VLAN ──
    current_vlans = {v["name"]: v for v in state.get("vlans", [])}
    new_bridges = {lan.bridge_name for lan in config.lans if lan.use_bridge}
    for vlan in vlan_layout(config):
        parent_bridge = bridge_of.get(vlan["parent"])
        if parent_bridge and vlan["parent"] not in new_bridges:
            errors.append(
                f"No se puede crear la VLAN {vlan['vlan_id']} sobre {vlan['parent']}: es puerto del bridge "
                f"{parent_bridge}"
            )
        current = current_vlans.get(vlan["name"])
        if current is None and vlan["name"] in existing:
            errors.append(f"Ya existe una interfaz llamada {vlan['name']} en el equipo")
        elif current and not current["managed"] and (current["vlan_id"], current["interface"]) != (
            vlan["vlan_id"], vlan["parent"]
        ):
            errors.append(f"La VLAN {vlan['name']} ya existe en el equipo con otra configuración")
    for lan in config.lans:
        if lan.vlan_id is not None:
            warnings.append(
                f"El switch o punto de acceso debe recibir la VLAN {lan.vlan_id} etiquetada por "
                f"{', '.join(lan.interfaces)}"
            )

    if needs_fasttrack_off(config) and state.get("fasttrack_rules"):
        warnings.append(
            "Se desactivará FastTrack (no se borra): con él activo el balanceo y los límites no funcionan "
            "bien. El equipo usará algo más de CPU"
        )
    if has_limits(config):
        warnings.append("Los límites de una LAN cuentan también el tráfico que va de esa LAN a otras redes")
        if state.get("foreign_queues"):
            warnings.append(
                f"El equipo tiene {state['foreign_queues']} colas simples propias: si van antes, "
                "el límite por LAN puede no aplicarse"
            )

    return errors, warnings

