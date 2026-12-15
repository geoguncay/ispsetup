"""
Resolución de coordenadas efectivas para dispositivos en los mapas.

Si un balanceador, router o AP no tiene coordenadas propias (`latitude`/`longitude`),
hereda las de su `Site` (o las de su router/uplink) y, cuando varios dispositivos
comparten el mismo punto heredado, los distribuye suavemente en un anillo pequeño
alrededor del sitio para que ninguno quede oculto debajo de otro marcador.
"""
from __future__ import annotations

import math
from typing import Iterable

from app.models.load_balancer import LoadBalancer
from app.models.map_topology import MapAccessPoint
from app.models.router import Router

_METERS_PER_DEG_LAT = 111_320.0
_RING_RADIUS_M = 22.0


def _site_coords(site) -> tuple[float, float] | None:
    if site is not None and site.latitude is not None and site.longitude is not None:
        return (float(site.latitude), float(site.longitude))
    return None


def _offset_on_ring(lat: float, lng: float, index: int, total: int, radius_m: float = _RING_RADIUS_M) -> tuple[float, float]:
    """Desplaza un marcador heredado en un anillo determinístico alrededor del punto base."""
    if total <= 1:
        # Un solo equipo heredado se desplaza levemente para no tapar exactamente al router/sitio
        angle = math.pi / 4
    else:
        angle = (2.0 * math.pi * index) / total
    cos_lat = max(0.1, math.cos(math.radians(lat)))
    d_lat = (radius_m * math.cos(angle)) / _METERS_PER_DEG_LAT
    d_lng = (radius_m * math.sin(angle)) / (_METERS_PER_DEG_LAT * cos_lat)
    return (lat + d_lat, lng + d_lng)


def resolve_device_coordinates(
    load_balancers: Iterable[LoadBalancer],
    routers: Iterable[Router],
    access_points: Iterable[MapAccessPoint],
) -> dict[str, tuple[float, float]]:
    """
    Devuelve un mapa `"{tipo}:{id}" -> (lat, lng)` con coordenadas efectivas.
    Los dispositivos con coordenadas propias mantienen su posición exacta;
    los que no tienen coordenadas heredan de su sitio o equipo padre.
    """
    lbs = list(load_balancers)
    rts = list(routers)
    aps = list(access_points)

    resolved: dict[str, tuple[float, float]] = {}
    fallback_candidates: list[tuple[str, tuple[float, float]]] = []

    lb_base: dict[str, tuple[float, float]] = {}
    for lb in lbs:
        key = f"load_balancer:{lb.id}"
        if lb.latitude is not None and lb.longitude is not None:
            pos = (float(lb.latitude), float(lb.longitude))
            resolved[key] = pos
            lb_base[str(lb.id)] = pos
        else:
            site_pos = _site_coords(getattr(lb, "site", None))
            if site_pos is not None:
                fallback_candidates.append((key, site_pos))
                lb_base[str(lb.id)] = site_pos

    router_base: dict[str, tuple[float, float]] = {}
    pending_routers: list[Router] = []
    for r in rts:
        key = f"router:{r.id}"
        if r.latitude is not None and r.longitude is not None:
            pos = (float(r.latitude), float(r.longitude))
            resolved[key] = pos
            router_base[str(r.id)] = pos
        else:
            site_pos = _site_coords(getattr(r, "site", None))
            if site_pos is not None:
                fallback_candidates.append((key, site_pos))
                router_base[str(r.id)] = site_pos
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
            fallback_candidates.append((key, uplink_pos))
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
            fallback_candidates.append((key, base_pos))

    # Agrupar nodos heredados por punto base (redondeado a ~1m) y distribuirlos en anillo
    buckets: dict[tuple[float, float], list[tuple[str, tuple[float, float]]]] = {}
    for key, base_pos in fallback_candidates:
        bucket_key = (round(base_pos[0], 5), round(base_pos[1], 5))
        buckets.setdefault(bucket_key, []).append((key, base_pos))

    for items in buckets.values():
        items.sort(key=lambda item: item[0])
        total = len(items)
        for idx, (key, (base_lat, base_lng)) in enumerate(items):
            resolved[key] = _offset_on_ring(base_lat, base_lng, idx, total)

    return resolved
