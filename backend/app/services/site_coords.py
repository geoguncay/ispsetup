"""
Propagación de la ubicación de un sitio a sus dispositivos.

Cuando cambian las coordenadas de un sitio, todos los balanceadores, routers y APs asignados
a ese sitio pasan a esa misma ubicación. Los clientes no se mueven.
"""
from __future__ import annotations

from sqlalchemy.orm import Session

from app.models.load_balancer import LoadBalancer
from app.models.map_topology import MapAccessPoint
from app.models.router import Router
from app.models.site import Site
from app.schemas.site import SiteDeviceImpact


def sync_site_device_coords(db: Session, site: Site) -> int:
    """
    Asigna la ubicación actual del sitio a todos sus dispositivos. No se hace commit: lo gestiona
    quien llama. Si el sitio no tiene coordenadas, no hace nada. Devuelve cuántos dispositivos cambiaron.
    """
    if site.latitude is None or site.longitude is None:
        return 0
    updated = 0
    for model in (LoadBalancer, Router, MapAccessPoint):
        devices = db.query(model).filter(model.site_id == site.id).all()
        for device in devices:
            device.latitude = site.latitude
            device.longitude = site.longitude
        updated += len(devices)
    return updated


def count_site_devices(db: Session, site_id) -> SiteDeviceImpact:
    """Cuenta los dispositivos asignados al sitio, por tipo, sin modificarlos."""
    return SiteDeviceImpact(
        load_balancers=db.query(LoadBalancer).filter(LoadBalancer.site_id == site_id).count(),
        routers=db.query(Router).filter(Router.site_id == site_id).count(),
        access_points=db.query(MapAccessPoint).filter(MapAccessPoint.site_id == site_id).count(),
    )
