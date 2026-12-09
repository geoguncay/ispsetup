"""Relación "Conectado a" entre equipos (router → balanceador u otro router) para la topología."""
import uuid

from sqlalchemy.orm import Session

from app.models.client import Client
from app.models.load_balancer import LoadBalancer
from app.models.router import Router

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


def match_neighbors(db: Session, target: Router, topology: dict) -> list[dict]:
    """Cruza los vecinos detectados con los equipos registrados y sugiere conexiones.

    - `upstream`: un equipo registrado visto en una salida a Internet de este router
      (probablemente es de quien cuelga) y que aún no es el equipo aguas arriba.
    - `downstream`: un router registrado visto en un puerto de clientes que aún no declara
      colgar de este.
    Solo sugiere: nunca cambia nada.
    """
    routers = db.query(Router).filter(Router.active == True, Router.id != target.id).all()  # noqa: E712
    balancers = db.query(LoadBalancer).filter(LoadBalancer.active == True).all()  # noqa: E712
    devices = [("router", r) for r in routers] + [("load_balancer", b) for b in balancers]
    by_ip = {d.ip: (kind, d) for kind, d in devices}
    by_name = {d.name.strip().lower(): (kind, d) for kind, d in devices}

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
        found = by_ip.get(neighbor.get("address")) or by_name.get((neighbor.get("identity") or "").strip().lower())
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
        enriched.append({**neighbor, "match": match, "suggestion": suggestion})
    return enriched
