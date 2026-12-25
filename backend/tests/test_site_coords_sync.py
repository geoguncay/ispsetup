"""Al cambiar la ubicación de un sitio, todos sus dispositivos la siguen (los clientes no)."""
from unittest.mock import AsyncMock

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.database import Base
from app.core.deps import get_db
from app.core.security import hash_password
from app.main import app
from app.models.load_balancer import LoadBalancer
from app.models.map_topology import MapAccessPoint
from app.models.router import Router
from app.models.site import Site
from app.models.user import User

engine_test = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine_test)

OLD = (-0.180, -78.470)
NEW = (-0.200, -78.500)


def _override_get_db():
    db = TestingSessionLocal()
    try:
        yield db
    finally:
        db.close()


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr("app.api.auth.sessions_client", AsyncMock())
    Base.metadata.create_all(bind=engine_test)
    db = TestingSessionLocal()
    db.add(User(name="Tecnico", email="tecnico@test.com", hashed_password=hash_password("tecnicopass123"),
                role="technician", active=True))
    db.commit()
    db.close()
    app.dependency_overrides[get_db] = _override_get_db
    with TestClient(app) as c:
        yield c
    app.dependency_overrides.clear()
    Base.metadata.drop_all(bind=engine_test)


def _auth(client: TestClient) -> dict:
    login = client.post("/api/auth/login", json={"email": "tecnico@test.com", "password": "tecnicopass123"})
    return {"Authorization": f"Bearer {login.json()['access_token']}"}


def _seed() -> dict:
    db = TestingSessionLocal()
    try:
        site = Site(name="Torre Sur", latitude=OLD[0], longitude=OLD[1])
        db.add(site)
        db.flush()
        # Heredó la ubicación del sitio: debe seguirlo
        router_same = Router(
            name="Router Sur", ip="10.20.1.1", api_port=8728, api_username="a", password_enc="x",
            site_id=site.id, latitude=OLD[0], longitude=OLD[1],
        )
        # Ubicación propia distinta dentro del mismo sitio: no debe moverse
        router_own = Router(
            name="Router Patio", ip="10.20.1.2", api_port=8728, api_username="a", password_enc="x",
            site_id=site.id, latitude=-0.1805, longitude=-78.4705,
        )
        ap_same = MapAccessPoint(
            name="Sector Sur", latitude=OLD[0], longitude=OLD[1], role="ap", link_mode="ptmp",
            site_id=site.id, ip="10.20.2.10",
        )
        lb_same = LoadBalancer(
            name="LB Sur", ip="10.20.0.1", api_port=8728, api_username="a", password_enc="x",
            site_id=site.id, latitude=OLD[0], longitude=OLD[1],
            wan_links=[{"interface": "ether1", "gateway": "1.1.1.1"}],
            lan_links=[{"interface": "ether2", "name": "LAN1"}],
        )
        # Otro sitio con las mismas coordenadas no debe cambiar
        other_site_ap = MapAccessPoint(
            name="AP Otro Sitio", latitude=OLD[0], longitude=OLD[1], role="ap", link_mode="ptmp",
            ip="10.20.2.11",
        )
        db.add_all([router_same, router_own, ap_same, lb_same, other_site_ap])
        db.commit()
        return {
            "site": site.id,
            "router_same": router_same.id,
            "router_own": router_own.id,
            "ap_same": ap_same.id,
            "lb_same": lb_same.id,
            "other_site_ap": other_site_ap.id,
        }
    finally:
        db.close()


def test_site_move_updates_all_its_devices(client: TestClient):
    ids = _seed()
    h = _auth(client)
    resp = client.put(
        f"/api/sites/{ids['site']}",
        json={"name": "Torre Sur", "latitude": NEW[0], "longitude": NEW[1]},
        headers=h,
    )
    assert resp.status_code == 200, resp.text

    db = TestingSessionLocal()
    try:
        assert (db.get(Router, ids["router_same"]).latitude, db.get(Router, ids["router_same"]).longitude) == NEW
        assert (db.get(MapAccessPoint, ids["ap_same"]).latitude, db.get(MapAccessPoint, ids["ap_same"]).longitude) == NEW
        assert (db.get(LoadBalancer, ids["lb_same"]).latitude, db.get(LoadBalancer, ids["lb_same"]).longitude) == NEW
        # Dispositivo del sitio con ubicación propia distinta: también sigue al sitio
        own = db.get(Router, ids["router_own"])
        assert (own.latitude, own.longitude) == NEW
        # Dispositivo de otro sitio: no se toca
        other = db.get(MapAccessPoint, ids["other_site_ap"])
        assert (other.latitude, other.longitude) == OLD
    finally:
        db.close()


def test_site_update_without_coordinate_change_leaves_devices_alone(client: TestClient):
    ids = _seed()
    h = _auth(client)
    resp = client.put(
        f"/api/sites/{ids['site']}",
        json={"name": "Torre Sur Renombrada", "latitude": OLD[0], "longitude": OLD[1]},
        headers=h,
    )
    assert resp.status_code == 200, resp.text
    db = TestingSessionLocal()
    try:
        ap = db.get(MapAccessPoint, ids["ap_same"])
        assert (ap.latitude, ap.longitude) == OLD
    finally:
        db.close()


def test_device_impact_counts_devices_without_changing_them(client: TestClient):
    ids = _seed()
    h = _auth(client)
    resp = client.get(f"/api/sites/{ids['site']}/device-impact", headers=h)
    assert resp.status_code == 200, resp.text
    # Dos routers, un LB y un AP del sitio; el AP de otro sitio no cuenta
    assert resp.json() == {"load_balancers": 1, "routers": 2, "access_points": 1}
    db = TestingSessionLocal()
    try:
        ap = db.get(MapAccessPoint, ids["ap_same"])
        assert (ap.latitude, ap.longitude) == OLD
    finally:
        db.close()


def test_device_impact_unknown_site_returns_404(client: TestClient):
    h = _auth(client)
    resp = client.get("/api/sites/00000000-0000-0000-0000-000000000000/device-impact", headers=h)
    assert resp.status_code == 404
