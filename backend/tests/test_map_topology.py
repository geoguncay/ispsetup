import os
from unittest.mock import AsyncMock

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core import database as db_module
from app.core.database import Base
from app.core.deps import get_db
from app.core.security import hash_password
from app.main import app
from app.models.user import User

engine_test = create_engine(
    "sqlite://",
    connect_args={"check_same_thread": False},
    poolclass=StaticPool,
)
TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine_test)


def override_get_db():
    db = TestingSessionLocal()
    try:
        yield db
    finally:
        db.close()


def make_redis_mock() -> AsyncMock:
    mock = AsyncMock()
    mock.setex = AsyncMock(return_value=True)
    mock.get = AsyncMock(return_value=None)
    mock.delete = AsyncMock(return_value=True)
    return mock


@pytest.fixture(autouse=True)
def setup_db(monkeypatch):
    monkeypatch.setattr(db_module, "engine", engine_test)
    monkeypatch.setattr(db_module, "SessionLocal", TestingSessionLocal)
    monkeypatch.setattr("app.api.auth.sessions_client", make_redis_mock())

    Base.metadata.create_all(bind=engine_test)

    db = TestingSessionLocal()
    # Agregar un administrador
    db.add(User(
        name="Test Admin",
        email="admin@test.com",
        hashed_password=hash_password("adminpass123"),
        role="admin",
        active=True,
    ))
    # Agregar un técnico
    db.add(User(
        name="Test Tecnico",
        email="tecnico@test.com",
        hashed_password=hash_password("tecnicopass123"),
        role="technician",
        active=True,
    ))
    db.commit()
    db.close()

    yield

    Base.metadata.drop_all(bind=engine_test)


@pytest.fixture
def client():
    app.dependency_overrides[get_db] = override_get_db
    with TestClient(app) as c:
        yield c
    app.dependency_overrides.clear()


def _auth(client: TestClient) -> dict:
    login = client.post("/api/auth/login", json={"email": "tecnico@test.com", "password": "tecnicopass123"})
    return {"Authorization": f"Bearer {login.json()['access_token']}"}


def test_access_points_and_links_crud(client: TestClient):
    h = _auth(client)
    ap1 = client.post("/api/map/access-points", json={"name": "AP Norte", "latitude": -0.1, "longitude": -78.4}, headers=h)
    ap2 = client.post("/api/map/access-points", json={"name": "AP Sur", "latitude": -0.2, "longitude": -78.5}, headers=h)
    assert ap1.status_code == 201 and ap2.status_code == 201
    id1, id2 = ap1.json()["id"], ap2.json()["id"]

    rotated = client.put(f"/api/map/access-points/{id1}", json={"rotation_deg": 90}, headers=h)
    assert rotated.json()["rotation_deg"] == 90
    assert client.put(f"/api/map/access-points/{id1}", json={"rotation_deg": 400}, headers=h).status_code == 422
    moved = client.put(f"/api/map/access-points/{id1}", json={"latitude": -0.15}, headers=h)
    assert moved.json()["latitude"] == -0.15 and moved.json()["name"] == "AP Norte"

    link = client.post("/api/map/links", json={
        "kind": "ptp", "source_type": "ap", "source_id": id1, "target_type": "ap", "target_id": id2,
    }, headers=h)
    assert link.status_code == 201

    # Duplicado en sentido inverso y auto-enlace se rechazan
    reverse = client.post("/api/map/links", json={
        "kind": "ap", "source_type": "ap", "source_id": id2, "target_type": "ap", "target_id": id1,
    }, headers=h)
    assert reverse.status_code == 400
    loop = client.post("/api/map/links", json={
        "kind": "ap", "source_type": "ap", "source_id": id1, "target_type": "ap", "target_id": id1,
    }, headers=h)
    assert loop.status_code == 400

    assert client.put(f"/api/map/links/{link.json()['id']}", json={"kind": "ap"}, headers=h).json()["kind"] == "ap"

    # Reconectar un extremo
    ap3 = client.post("/api/map/access-points", json={"name": "AP Este", "latitude": -0.3, "longitude": -78.3}, headers=h).json()["id"]
    moved_link = client.put(f"/api/map/links/{link.json()['id']}", json={"target_type": "ap", "target_id": ap3}, headers=h)
    assert moved_link.status_code == 200 and moved_link.json()["target_id"] == ap3 and moved_link.json()["kind"] == "ap"
    assert client.put(f"/api/map/links/{link.json()['id']}", json={"target_type": "ap"}, headers=h).status_code == 400

    # Borrar un AP elimina sus enlaces
    assert client.delete(f"/api/map/access-points/{id1}", headers=h).status_code == 204
    assert client.get("/api/map/links", headers=h).json() == []


def test_create_ptp_with_connection(client: TestClient):
    h = _auth(client)
    base = client.post("/api/map/access-points", json={"name": "Torre", "latitude": 0, "longitude": 0}, headers=h).json()
    res = client.post("/api/map/ptp", json={
        "ap": {"name": "PtP-A", "latitude": 0.1, "longitude": 0.1, "ip": "10.0.0.1"},
        "station": {"name": "PtP-B", "latitude": 0.2, "longitude": 0.2},
        "frequency_mhz": 5800,
        "channel_width_mhz": 40,
        "connect_to": {"type": "ap", "id": base["id"]},
    }, headers=h)
    assert res.status_code == 201
    data = res.json()
    assert data["ap"]["role"] == "ap" and data["station"]["role"] == "station"
    assert data["station"]["frequency_mhz"] == 5800 and data["ap"]["channel_width_mhz"] == 40 and data["link"]["kind"] == "ptp"
    # 3 radios en total y 2 enlaces (PtP + conexión a la torre)
    assert len(client.get("/api/map/access-points", headers=h).json()) == 3
    assert len(client.get("/api/map/links", headers=h).json()) == 2

    bad = client.post("/api/map/access-points", json={
        "name": "X", "latitude": 0, "longitude": 0, "connect_to": {"type": "router", "id": base["id"]},
    }, headers=h)
    assert bad.status_code == 404


def test_move_router_and_client_locations(client: TestClient):
    from app.models.router import Router
    from app.models.client import Client

    db = TestingSessionLocal()
    router = Router(name="R1", ip="10.0.0.1", api_port=8728, api_username="a", password_enc="x")
    db.add(router)
    db.commit()
    rid = str(router.id)
    db.close()

    h = _auth(client)
    # El técnico no puede mover routers (solo admin), pero sí clientes
    assert client.put(f"/api/map/locations/router/{rid}", json={"latitude": 1, "longitude": 2}, headers=h).status_code == 403
    missing = client.put("/api/map/locations/client/00000000-0000-0000-0000-000000000000", json={"latitude": 1, "longitude": 2}, headers=h)
    assert missing.status_code == 404

    login = client.post("/api/auth/login", json={"email": "admin@test.com", "password": "adminpass123"})
    admin = {"Authorization": f"Bearer {login.json()['access_token']}"}
    assert client.put(f"/api/map/locations/router/{rid}", json={"latitude": 1.5, "longitude": 2.5}, headers=admin).status_code == 204
    db = TestingSessionLocal()
    moved = db.get(Router, router.id)
    assert (moved.latitude, moved.longitude) == (1.5, 2.5)
    db.close()


def test_topology_snapshot_links_sync_and_alerts(client: TestClient):
    from datetime import UTC, datetime
    from app.models.ap_monitoring import AccessPointSnmpStatus
    from app.models.client import Client
    from app.models.load_balancer import LoadBalancer
    from app.models.map_topology import MapAccessPoint
    from app.models.router import Router
    from app.models.site import Site

    db = TestingSessionLocal()
    site = Site(name="Torre Central", latitude=-0.18, longitude=-78.47)
    db.add(site)
    db.flush()

    lb = LoadBalancer(
        name="LB Core", ip="10.10.0.1", api_port=8728, api_username="a", password_enc="x",
        site_id=site.id, latitude=-0.18, longitude=-78.47,
        wan_links=[{"interface": "ether1", "gateway": "1.1.1.1"}],
        lan_links=[{"interface": "ether2", "name": "LAN1"}],
    )
    db.add(lb)
    db.flush()

    r1 = Router(
        name="Router Norte", ip="10.10.1.1", api_port=8728, api_username="a", password_enc="x",
        site_id=site.id, latitude=-0.19, longitude=-78.48,
    )
    db.add(r1)
    db.flush()

    ap1 = MapAccessPoint(
        name="Sector Norte 1", latitude=-0.19, longitude=-78.48, role="ap", link_mode="ptmp",
        site_id=site.id, ip="10.10.2.10", frequency_mhz=5500, channel_width_mhz=40,
        rotation_deg=45, beamwidth_deg=90, coverage_radius_m=2000,
    )
    db.add(ap1)
    db.flush()

    db.add(AccessPointSnmpStatus(
        ap_id=ap1.id, status="online", reachable=True, signal_dbm=-82.0, ccq=92.0,
        connected_stations=5, checked_at=datetime.now(UTC),
    ))

    c1 = Client(
        full_name="Juan Perez", first_name="Juan", last_name="Perez",
        cedula="1712345678", address="Av 1", router_id=r1.id,
        medium="radio", latitude=-0.195, longitude=-78.485,
    )
    db.add(c1)
    db.commit()
    lb_id, r1_id, ap1_id, c1_id = str(lb.id), str(r1.id), str(ap1.id), str(c1.id)
    db.close()

    h = _auth(client)
    login = client.post("/api/auth/login", json={"email": "admin@test.com", "password": "adminpass123"})
    admin = {"Authorization": f"Bearer {login.json()['access_token']}"}

    # Mover LB: técnico 403, admin 204
    assert client.put(f"/api/map/locations/load_balancer/{lb_id}", json={"latitude": -0.17, "longitude": -78.46}, headers=h).status_code == 403
    assert client.put(f"/api/map/locations/load_balancer/{lb_id}", json={"latitude": -0.17, "longitude": -78.46}, headers=admin).status_code == 204

    # Crear enlace LB -> Router y comprobar sincronización de uplink
    l_lb_r = client.post("/api/map/links", json={
        "kind": "uplink", "source_type": "load_balancer", "source_id": lb_id,
        "target_type": "router", "target_id": r1_id, "label": "LAN1",
    }, headers=h)
    assert l_lb_r.status_code == 201

    # Crear enlace Router -> AP y comprobar sincronización de router_id
    l_r_ap = client.post("/api/map/links", json={
        "kind": "ap", "source_type": "router", "source_id": r1_id,
        "target_type": "ap", "target_id": ap1_id,
    }, headers=h)
    assert l_r_ap.status_code == 201

    # Crear enlace AP -> Cliente y comprobar sincronización de access_point_id
    l_ap_c = client.post("/api/map/links", json={
        "kind": "ap", "source_type": "ap", "source_id": ap1_id,
        "target_type": "client", "target_id": c1_id,
    }, headers=h)
    assert l_ap_c.status_code == 201

    # Actualizar apertura y radio de cobertura del AP
    upd_ap = client.put(f"/api/map/access-points/{ap1_id}", json={
        "beamwidth_deg": 120, "coverage_radius_m": 3500,
    }, headers=h)
    assert upd_ap.status_code == 200
    assert upd_ap.json()["beamwidth_deg"] == 120 and upd_ap.json()["coverage_radius_m"] == 3500

    # Snapshot completo
    snap = client.get("/api/map/topology-snapshot", headers=h)
    assert snap.status_code == 200
    data = snap.json()
    assert len(data["sites"]) == 1
    assert len(data["load_balancers"]) == 1
    assert data["load_balancers"][0]["latitude"] == -0.17
    assert len(data["routers"]) == 1
    assert data["routers"][0]["uplink_type"] == "load_balancer"
    assert data["routers"][0]["uplink_id"] == lb_id
    assert data["routers"][0]["client_count"] == 1
    assert len(data["access_points"]) == 1
    assert data["access_points"][0]["router_id"] == r1_id
    assert data["access_points"][0]["signal_dbm"] == -82.0
    assert data["access_points"][0]["beamwidth_deg"] == 120
    assert len(data["clients"]) == 1
    assert data["clients"][0]["access_point_id"] == ap1_id
    # 3 enlaces explícitos y sin duplicados derivados
    assert len(data["links"]) == 3
    assert all(not l["derived"] for l in data["links"])
    # Alerta de señal débil (-82 dBm < -78 dBm)
    assert any(a["code"] == f"ap_weak_signal:{ap1_id}" for a in data["alerts"])

    # Eliminar enlace LB -> Router limpia uplink en Router
    assert client.delete(f"/api/map/links/{l_lb_r.json()['id']}", headers=h).status_code == 204
    snap2 = client.get("/api/map/topology-snapshot", headers=h).json()
    assert snap2["routers"][0]["uplink_type"] is None


def test_map_views_crud_and_default_exclusivity(client: TestClient):
    h = _auth(client)
    v1 = client.post("/api/map/views", json={
        "name": "Vista Principal NOC",
        "description": "Toda la red",
        "is_default": True,
        "view_mode": "split",
        "map_style": "dark",
        "node_positions": {"router:1": {"x": 120, "y": 240}},
        "filters": {"medium": "all", "show_sectors": True},
    }, headers=h)
    assert v1.status_code == 201
    v1_id = v1.json()["id"]
    assert v1.json()["is_default"] is True

    v2 = client.post("/api/map/views", json={
        "name": "Presentación Torre Norte",
        "is_default": True,
        "view_mode": "topology",
        "map_style": "satellite",
        "included_nodes": ["router:1", "ap:2"],
    }, headers=h)
    assert v2.status_code == 201
    v2_id = v2.json()["id"]

    # v2 pasó a ser la única vista default
    views = client.get("/api/map/views", headers=h).json()
    assert len(views) == 2
    by_id = {v["id"]: v for v in views}
    assert by_id[v2_id]["is_default"] is True
    assert by_id[v1_id]["is_default"] is False

    # Actualizar posiciones y viewport
    upd = client.put(f"/api/map/views/{v2_id}", json={
        "node_positions": {"router:1": {"x": 10, "y": 20}, "ap:2": {"x": 300, "y": 20}},
        "viewport": {"canvas": {"x": 0, "y": 0, "zoom": 1.1}},
    }, headers=h)
    assert upd.status_code == 200
    assert upd.json()["node_positions"]["ap:2"] == {"x": 300, "y": 20}

    assert client.delete(f"/api/map/views/{v1_id}", headers=h).status_code == 204
    assert len(client.get("/api/map/views", headers=h).json()) == 1


def test_elevation_endpoint_and_fallback(client: TestClient, monkeypatch):
    h = _auth(client)
    monkeypatch.setattr(
        "app.api.map_topology_api._fetch_open_meteo_batch",
        lambda coords: [1200.0 + i * 25.0 for i, _ in enumerate(coords)],
    )
    res = client.post(
        "/api/map/elevation",
        json={
            "points": [
                {"latitude": -2.97745, "longitude": -78.426},
                {"latitude": -2.97499, "longitude": -78.42405},
            ]
        },
        headers=h,
    )
    assert res.status_code == 200
    body = res.json()
    assert body["elevations"] == [1200.0, 1225.0]
    assert body["source"] == "open-meteo"


def test_ap_antenna_height_crud_and_snapshot(client: TestClient):
    h = _auth(client)
    create = client.post(
        "/api/map/access-points",
        json={
            "name": "AP Torre Alta",
            "latitude": -2.915,
            "longitude": -78.977,
            "frequency_mhz": 5800,
            "antenna_height_m": 24.5,
        },
        headers=h,
    )
    assert create.status_code == 201, create.text
    ap_id = create.json()["id"]
    assert create.json()["antenna_height_m"] == 24.5

    upd = client.put(
        f"/api/map/access-points/{ap_id}",
        json={"antenna_height_m": 30.0},
        headers=h,
    )
    assert upd.status_code == 200, upd.text
    assert upd.json()["antenna_height_m"] == 30.0

    snap = client.get("/api/map/topology-snapshot", headers=h)
    assert snap.status_code == 200
    found = [a for a in snap.json()["access_points"] if a["id"] == ap_id]
    assert len(found) == 1
    assert found[0]["antenna_height_m"] == 30.0
