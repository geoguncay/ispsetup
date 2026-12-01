"""
Eventos de historial por cambios en la configuración de balanceo (enlaces WAN agregados,
quitados o modificados, cambio de algoritmo). Función pura: compara la configuración
anterior y la nueva y devuelve qué registrar, sin tocar base de datos.
"""

_MODE_LABELS = {"static": "IP fija", "dhcp": "IP dinámica (DHCP)"}
_ALGORITHM_LABELS = {"pcc": "PCC", "failover": "Failover"}

# (interfaz, tipo de evento, detalle) — "" como interfaz = cambio general del balanceador.
ConfigEvent = tuple[str, str, str]


def _mode(link: dict) -> str:
    return link.get("mode") or "static"


def _describe(link: dict) -> str:
    parts = [f"nombre {link['name']}"] if link.get("name") else []
    parts += [_MODE_LABELS.get(_mode(link), _mode(link))]
    if _mode(link) == "static" and link.get("gateway"):
        parts.append(f"gateway {link['gateway']}")
    parts.append(f"peso {link.get('weight', 1)}")
    parts.append(f"prioridad {link.get('priority', 0)}")
    return " · ".join(parts)


def _link_changes(old: dict, new: dict) -> list[str]:
    changes: list[str] = []
    if (old.get("name") or None) != (new.get("name") or None):
        changes.append(f"Nombre: {old.get('name') or 'sin nombre'} → {new.get('name') or 'sin nombre'}")
    if _mode(old) != _mode(new):
        changes.append(f"Tipo de IP: {_MODE_LABELS.get(_mode(old))} → {_MODE_LABELS.get(_mode(new))}")
    if _mode(new) == "static" and (old.get("gateway") or None) != (new.get("gateway") or None):
        changes.append(f"Gateway: {old.get('gateway') or 'dinámico'} → {new.get('gateway')}")
    if old.get("address") != new.get("address"):
        changes.append(f"IP: {old.get('address') or 'sin definir'} → {new.get('address') or 'sin definir'}")
    if old.get("speed_mbps") != new.get("speed_mbps"):
        changes.append(f"Velocidad: {old.get('speed_mbps') or '—'} → {new.get('speed_mbps') or '—'} Mbps")
    if old.get("weight", 1) != new.get("weight", 1):
        changes.append(f"Peso: {old.get('weight', 1)} → {new.get('weight', 1)}")
    if old.get("priority", 0) != new.get("priority", 0):
        changes.append(f"Prioridad: {old.get('priority', 0)} → {new.get('priority', 0)}")
    return changes


def diff_balancing_config(
    old_algorithm: str | None,
    old_links: list[dict] | None,
    new_algorithm: str,
    new_links: list[dict],
) -> list[ConfigEvent]:
    events: list[ConfigEvent] = []

    if old_algorithm and old_algorithm != new_algorithm:
        events.append((
            "", "algorithm_changed",
            f"{_ALGORITHM_LABELS.get(old_algorithm, old_algorithm)} → "
            f"{_ALGORITHM_LABELS.get(new_algorithm, new_algorithm)}",
        ))

    old_by_iface = {link["interface"]: link for link in (old_links or [])}
    new_by_iface = {link["interface"]: link for link in new_links}

    for iface, link in new_by_iface.items():
        if iface not in old_by_iface:
            events.append((iface, "link_added", _describe(link)))
        else:
            changes = _link_changes(old_by_iface[iface], link)
            if changes:
                events.append((iface, "link_updated", "; ".join(changes)))

    for iface, link in old_by_iface.items():
        if iface not in new_by_iface:
            events.append((iface, "link_removed", _describe(link)))

    return events


def diff_lan_config(old_links: list[dict] | None, new_links: list[dict]) -> list[ConfigEvent]:
    """Eventos por LAN agregadas, quitadas o renombradas (comparadas por interfaz)."""
    events: list[ConfigEvent] = []
    old_by_iface = {link["interface"]: link for link in (old_links or [])}
    new_by_iface = {link["interface"]: link for link in new_links}

    for iface, link in new_by_iface.items():
        if iface not in old_by_iface:
            events.append((iface, "lan_added", f"nombre {link['name']}" if link.get("name") else "sin nombre"))
        elif (old_by_iface[iface].get("name") or None) != (link.get("name") or None):
            old_name = old_by_iface[iface].get("name") or "sin nombre"
            events.append((iface, "lan_updated", f"Nombre: {old_name} → {link.get('name') or 'sin nombre'}"))

    for iface, link in old_by_iface.items():
        if iface not in new_by_iface:
            events.append((iface, "lan_removed", f"nombre {link['name']}" if link.get("name") else "sin nombre"))

    return events
