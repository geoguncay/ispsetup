"""
Resolución de coordenadas efectivas para dispositivos en los mapas.

Si un balanceador, router o AP no tiene coordenadas propias (`latitude`/`longitude`),
hereda las coordenadas exactas de su `Site` (o las de su router/uplink). La separación
visual cuando varios equipos coinciden en el mismo punto la gestiona el frontend mediante
agrupación por torre, despliegue en abanico (spiderfy) y lista rápida, sin alterar las
distancias reales ni los cálculos RF/Fresnel.
"""
from __future__ import annotations

from collections.abc import Iterable

from app.models.load_balancer import LoadBalancer
from app.models.map_topology import MapAccessPoint
from app.models.router import Router


def _site_coords(site) -> tuple[float, float] | None:
    if site is not None and site.latitude is not None and site.longitude is not None:
        return (float(site.latitude), float(site.longitude))
    return None


def resolve_device_coordinates(
    load_balancers: Iterable[LoadBalancer],
    routers: Iterable[Router],
    access_points: Iterable[MapAccessPoint],
) -> dict[str, tuple[float, float]]:
    """
    Devuelve un mapa `"{tipo}:{id}" -> (lat, lng)` con coordenadas efectivas.
    Los dispositivos con coordenadas propias mantienen su posición exacta;
    los que no tienen coordenadas heredan la ubicación exacta de su sitio o equipo padre.
    """
    lbs = list(load_balancers)
    rts = list(routers)
    aps = list(access_points)

    resolved: dict[str, tuple[float, float]] = {}

    lb_base: dict[str, tuple[float, float]] = {}
    for lb in lbs:
        key = f"load_balancer:{lb.id}"
        pos = (
            (float(lb.latitude), float(lb.longitude))
            if lb.latitude is not None and lb.longitude is not None
            else _site_coords(getattr(lb, "site", None))
        )
        if pos is not None:
            resolved[key] = pos
            lb_base[str(lb.id)] = pos

    router_base: dict[str, tuple[float, float]] = {}
    pending_routers: list[Router] = []
    for r in rts:
        key = f"router:{r.id}"
        pos = (
            (float(r.latitude), float(r.longitude))
            if r.latitude is not None and r.longitude is not None
            else _site_coords(getattr(r, "site", None))
        )
        if pos is not None:
            resolved[key] = pos
            router_base[str(r.id)] = pos
        else:
            pending_routers.append(r)

    # Segundo intento para routers sin sitio: heredar de su uplink si tiene coordenadas
    for r in pending_routers:
        key = f"router:{r.id}"
        uplink_pos: tuple[float, float] | None = None
        if r.uplink_type == "load_balancer" and r.uplink_id:
            uplink_pos = lb_base.get(str(r.uplink_id))
        elif r.uplink_type == "router" and r.uplink_id:
            uplink_pos = router_base.get(str(r.uplink_id))
        if uplink_pos is not None:
            resolved[key] = uplink_pos
            router_base[str(r.id)] = uplink_pos

    for ap in aps:
        key = f"ap:{ap.id}"
        if ap.latitude is not None and ap.longitude is not None:
            resolved[key] = (float(ap.latitude), float(ap.longitude))
            continue
        base_pos = _site_coords(getattr(ap, "site", None))
        if base_pos is None and ap.router_id:
            base_pos = router_base.get(str(ap.router_id))
        if base_pos is not None:
            resolved[key] = base_pos

    return resolved
