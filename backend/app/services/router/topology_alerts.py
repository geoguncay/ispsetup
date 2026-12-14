"""Alertas de la topología: qué está caído y a cuántos clientes deja sin servicio."""

DOWN_STATUSES = ("offline", "tunnel_down", "no_internet")


def _plural(n: int, one: str, many: str) -> str:
    return f"{n} {one if n == 1 else many}"


def build_alerts(topology: dict, upstream: dict | None, downstream: list[dict], clients_total: int) -> list[dict]:
    """Lista de `{severity: critical|warning|info, code, message}`, de más a menos grave.

    `downstream` trae `clients` (total de clientes activos) por cada router hijo.
    """
    alerts: list[dict] = []
    ports = {p["name"]: p for p in topology.get("ports", [])}
    uplinks = topology.get("uplinks", [])

    # ── Salida a Internet ────────────────────────────────────────────────────
    def uplink_is_up(uplink: dict) -> bool:
        port = ports.get(uplink.get("state_port") or uplink["interface"])
        if port is not None:
            return bool(port["running"] and not port["disabled"])
        # Uplinks sobre interfaces lógicas/VPN (no figuran en `ports` físicos): usar su propio estado.
        if "running" in uplink:
            return bool(uplink["running"] and not uplink.get("disabled"))
        return False

    if not uplinks:
        alerts.append({"severity": "warning", "code": "no_uplink",
                       "message": "No se detectó ninguna salida a Internet (ruta por defecto o cliente DHCP)."})
    else:
        down = [u for u in uplinks if not uplink_is_up(u)]
        if len(down) == len(uplinks):
            alerts.append({"severity": "critical", "code": "uplinks_down",
                           "message": f"Sin salida a Internet: {'la salida' if len(uplinks) == 1 else 'ninguna de las salidas'} "
                                      f"({', '.join(u['interface'] for u in uplinks)}) no tiene enlace. "
                                      f"Afecta a {_plural(clients_total, 'cliente', 'clientes')}."})
        elif down:
            alerts.append({"severity": "warning", "code": "uplink_down",
                           "message": f"{_plural(len(down), 'salida sin enlace', 'salidas sin enlace')} de {len(uplinks)}: "
                                      f"{', '.join(u['interface'] for u in down)}. El tráfico sigue por las demás."})

    # ── Equipo aguas arriba ──────────────────────────────────────────────────
    if upstream and upstream.get("status") in DOWN_STATUSES:
        alerts.append({"severity": "critical", "code": "upstream_down",
                       "message": f"El equipo aguas arriba «{upstream['name']}» está fuera de línea; "
                                  f"este router y sus {_plural(clients_total, 'cliente', 'clientes')} pueden quedar sin salida."})

    # ── Routers aguas abajo ──────────────────────────────────────────────────
    for child in downstream:
        if child.get("status") in DOWN_STATUSES:
            count = child.get("clients", 0)
            alerts.append({"severity": "critical", "code": "downstream_down",
                           "message": f"El router «{child['name']}», que cuelga de este, está fuera de línea: "
                                      f"{_plural(count, 'cliente', 'clientes')} sin servicio."})

    # ── Redes de clientes sin enlace ─────────────────────────────────────────
    for bridge in topology.get("bridges", []):
        if bridge.get("is_uplink") or not (bridge.get("dhcp_server") or bridge.get("pppoe_server")):
            continue
        members = [ports[n] for n in bridge["ports"] if n in ports]
        if members and not any(p["running"] and not p["disabled"] for p in members):
            alerts.append({"severity": "warning", "code": "clients_network_down",
                           "message": f"La red de clientes {bridge['name']} no tiene enlace en ninguno de sus "
                                      f"{_plural(len(members), 'puerto', 'puertos')}."})

    # ── Puertos libres con enlace ────────────────────────────────────────────
    idle = [p["name"] for p in topology.get("ports", []) if p["role"] == "free" and p["running"] and not p["disabled"]]
    if idle:
        alerts.append({"severity": "info", "code": "free_port_linked",
                       "message": f"{_plural(len(idle), 'puerto libre tiene', 'puertos libres tienen')} enlace activo "
                                  f"({', '.join(idle)}): hay un equipo conectado que el router no usa."})

    order = {"critical": 0, "warning": 1, "info": 2}
    return sorted(alerts, key=lambda a: order[a["severity"]])
