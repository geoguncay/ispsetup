"""Tests para la resolución de coordenadas efectivas (propias + respaldo por sitio/uplink)."""
import uuid
from types import SimpleNamespace

from app.services.map_coords import resolve_device_coordinates


def _site(lat: float | None, lng: float | None):
    return SimpleNamespace(id=uuid.uuid4(), latitude=lat, longitude=lng)


def test_explicit_coordinates_are_preserved_without_offset():
    site = _site(-3.17, -78.26)
    ap = SimpleNamespace(id=uuid.uuid4(), latitude=-3.165, longitude=-78.255, site=site, router_id=None)

    coords = resolve_device_coordinates([], [], [ap])
    assert coords[f"ap:{ap.id}"] == (-3.165, -78.255)


def test_devices_without_coords_inherit_site_and_spread_without_overlap():
    site = _site(-3.170086, -78.261302)
    ap1 = SimpleNamespace(id=uuid.uuid4(), latitude=None, longitude=None, site=site, router_id=None)
    ap2 = SimpleNamespace(id=uuid.uuid4(), latitude=None, longitude=None, site=site, router_id=None)
    ap3 = SimpleNamespace(id=uuid.uuid4(), latitude=None, longitude=None, site=site, router_id=None)

    coords = resolve_device_coordinates([], [], [ap1, ap2, ap3])
    positions = [coords[f"ap:{ap.id}"] for ap in (ap1, ap2, ap3)]

    # Todos los equipos obtienen coordenadas válidas cerca del sitio y sin solaparse
    assert len(set(positions)) == 3
    for lat, lng in positions:
        assert abs(lat - site.latitude) < 0.001
        assert abs(lng - site.longitude) < 0.001


def test_ap_without_site_inherits_from_router_or_uplink():
    lb_id = uuid.uuid4()
    r_id = uuid.uuid4()
    ap_id = uuid.uuid4()

    lb = SimpleNamespace(id=lb_id, latitude=-3.17, longitude=-78.26, site=None)
    router = SimpleNamespace(
        id=r_id,
        latitude=None,
        longitude=None,
        site=None,
        uplink_type="load_balancer",
        uplink_id=lb_id,
    )
    ap = SimpleNamespace(id=ap_id, latitude=None, longitude=None, site=None, router_id=r_id)

    coords = resolve_device_coordinates([lb], [router], [ap])
    assert coords[f"load_balancer:{lb_id}"] == (-3.17, -78.26)
    assert f"router:{r_id}" in coords
    assert f"ap:{ap_id}" in coords
    assert coords[f"router:{r_id}"] != coords[f"ap:{ap_id}"]
