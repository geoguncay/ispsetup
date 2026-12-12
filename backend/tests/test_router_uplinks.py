import uuid
from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core import database as db_module
from app.core.database import Base
from app.core.deps import get_db
from app.core.security import encrypt_secret, hash_password
from app.main import app
from app.models.client import Client
from app.models.load_balancer import LoadBalancer
from app.models.router import Router
from app.models.user import User

engine_test = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
Session = sessionmaker(autocommit=False, autoflush=False, bind=engine_test)

TOPOLOGY = {"ports": [], "uplinks": [], "bridges": [], "pppoe_servers": [], "vlans": []}


def _redis() -> AsyncMock:
    mock = AsyncMock()
    mock.get = AsyncMock(return_value=None)
    mock.setex = AsyncMock(return_value=True)
    return mock


@pytest.fixture(autouse=True)
def _db(monkeypatch):
    monkeypatch.setattr(db_module, "engine", engine_test)
    monkeypatch.setattr(db_module, "SessionLocal", Session)
    monkeypatch.setattr("app.api.auth.sessions_client", _redis())
    monkeypatch.setattr("app.core.redis.redis_client", _redis())
    monkeypatch.setattr("app.services.router.health.redis_client", _redis())
    monkeypatch.setattr("app.services.load_balancer.health.redis_client", _redis())
    Base.metadata.create_all(bind=engine_test)
    db = Session()
    db.add(User(name="Admin", email="admin@test.com", hashed_password=hash_password("adminpass123"), role="admin", active=True))
    db.add(User(name="Tec", email="tec@test.com", hashed_password=hash_password("tecpass1234"), role="technician", active=True))
    db.commit()
    db.close()
    yield
    Base.metadata.drop_all(bind=engine_test)


@pytest.fixture
def client():
    def override():
        db = Session()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override
    with TestClient(app) as c:
        yield c
    app.dependency_overrides.clear()


def _headers(client, email="admin@test.com", password="adminpass123"):
    token = client.post("/api/auth/login", json={"email": email, "password": password}).json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


def _router(name, **kwargs) -> Router:
    ip = kwargs.pop("ip", f"10.0.0.{abs(hash(name)) % 200 + 1}")
    return Router(
        name=name, ip=ip, api_port=8728, api_username="a",
        password_enc=encrypt_secret("x"), active=True, **kwargs,
    )


def _make(*objects):
    db = Session()
    db.add_all(objects)
    db.commit()
    ids = [str(o.id) for o in objects]
    db.close()
    return ids


def _put(client, headers, router_id, uplink_type, uplink_id):
    return client.put(f"/api/routers/{router_id}/uplink", headers=headers, json={"uplink_type": uplink_type, "uplink_id": uplink_id})


def test_router_can_hang_from_a_load_balancer(client):
    lb = LoadBalancer(name="Balanceador", ip="10.9.9.9", api_port=8728, api_username="a", password_enc=encrypt_secret("x"))
    r = _router("RB-A")
    lb_id, r_id = _make(lb, r)

    response = _put(client, _headers(client), r_id, "load_balancer", lb_id)

    assert response.status_code == 200
    assert (response.json()["uplink_type"], response.json()["uplink_id"]) == ("load_balancer", lb_id)


def test_uplink_can_be_cleared(client):
    r = _router("RB-A", uplink_type="router", uplink_id=uuid.uuid4())
    (r_id,) = _make(r)

    response = _put(client, _headers(client), r_id, None, None)

    assert response.status_code == 200 and response.json()["uplink_type"] is None


@pytest.mark.parametrize("payload, detail", [
    (("router", "self"), "sí mismo"),
    (("router", str(uuid.uuid4())), "Router no encontrado"),
    (("load_balancer", str(uuid.uuid4())), "Balanceador no encontrado"),
    (("load_balancer", None), "van juntos"),
])
def test_invalid_uplinks_are_rejected(client, payload, detail):
    (r_id,) = _make(_router("RB-A"))
    uplink_type, uplink_id = payload
    response = _put(client, _headers(client), r_id, uplink_type, r_id if uplink_id == "self" else uplink_id)

    assert response.status_code == 400 and detail in response.json()["detail"]


def test_cycles_between_routers_are_rejected(client):
    a, b, c = _router("RB-A"), _router("RB-B"), _router("RB-C")
    a_id, b_id, c_id = _make(a, b, c)
    headers = _headers(client)
    assert _put(client, headers, b_id, "router", a_id).status_code == 200  # B cuelga de A
    assert _put(client, headers, c_id, "router", b_id).status_code == 200  # C cuelga de B

    response = _put(client, headers, a_id, "router", c_id)  # A de C cerraría A→C→B→A

    assert response.status_code == 400 and "ciclo" in response.json()["detail"]


def test_only_admins_can_change_the_uplink(client):
    (r_id,) = _make(_router("RB-A"))

    response = _put(client, _headers(client, "tec@test.com", "tecpass1234"), r_id, None, None)

    assert response.status_code == 403


@patch("app.services.router.topology.read_router_topology", return_value=TOPOLOGY)
def test_topology_includes_upstream_downstream_and_client_counts(_read, client):
    parent = _router("RB-Padre")
    (parent_id,) = _make(parent)
    child = _router("RB-Hijo", uplink_type="router", uplink_id=uuid.UUID(parent_id))
    (child_id,) = _make(child)
    db = Session()
    for access in ("static", "static", "pppoe"):
        db.add(Client(
            full_name=f"C {uuid.uuid4().hex[:4]}", cedula=uuid.uuid4().hex[:10], phone="1", address="x",
            router_id=uuid.UUID(parent_id), access_method=access, active=True,
        ))
    db.commit()
    db.close()
    headers = _headers(client)

    as_parent = client.get(f"/api/routers/{parent_id}/topology", headers=headers).json()
    as_child = client.get(f"/api/routers/{child_id}/topology", headers=headers).json()

    assert [d["name"] for d in as_parent["downstream"]] == ["RB-Hijo"]
    assert as_parent["clients"] == {"static": 2, "pppoe": 1}
    assert as_parent["upstream"] is None
    assert as_child["upstream"]["name"] == "RB-Padre" and as_child["upstream"]["type"] == "router"
    assert as_child["downstream"] == []


@patch("app.services.router.topology.read_router_topology", return_value=TOPOLOGY)
def test_topology_ignores_an_upstream_that_no_longer_exists(_read, client):
    r = _router("RB-A", uplink_type="router", uplink_id=uuid.uuid4())
    (r_id,) = _make(r)

    body = client.get(f"/api/routers/{r_id}/topology", headers=_headers(client)).json()

    assert body["upstream"] is None


def _topology_with(neighbors, ports=None):
    ports = ports or [
        {"name": "ether1", "role": "wan", "running": True, "disabled": False},
        {"name": "ether2", "role": "clients", "running": True, "disabled": False},
    ]
    return {**TOPOLOGY, "ports": ports, "neighbors": neighbors,
            "uplinks": [{"interface": "ether1", "state_port": "ether1"}]}


def _seen(address, identity, interfaces):
    return {"interfaces": interfaces, "address": address, "mac": "AA", "identity": identity,
            "platform": "MikroTik", "board": None, "version": None, "kind": "mikrotik"}


def test_neighbor_on_the_uplink_port_suggests_the_registered_device_as_upstream(client):
    lb = LoadBalancer(name="Balanceador", ip="10.9.9.9", api_port=8728, api_username="a", password_enc=encrypt_secret("x"))
    r = _router("RB-A")
    lb_id, r_id = _make(lb, r)

    with patch("app.services.router.topology.read_router_topology", return_value=_topology_with([_seen("10.9.9.9", "x", ["ether1"])])):
        body = client.get(f"/api/routers/{r_id}/topology", headers=_headers(client)).json()

    (neighbor,) = body["neighbors"]
    assert neighbor["match"] == {"type": "load_balancer", "id": lb_id, "name": "Balanceador"}
    assert neighbor["suggestion"] == "upstream"


def test_no_suggestion_when_the_neighbor_is_already_the_upstream(client):
    lb = LoadBalancer(name="Balanceador", ip="10.9.9.9", api_port=8728, api_username="a", password_enc=encrypt_secret("x"))
    (lb_id,) = _make(lb)
    r = _router("RB-A", uplink_type="load_balancer", uplink_id=uuid.UUID(lb_id))
    (r_id,) = _make(r)

    with patch("app.services.router.topology.read_router_topology", return_value=_topology_with([_seen("10.9.9.9", "x", ["ether1"])])):
        body = client.get(f"/api/routers/{r_id}/topology", headers=_headers(client)).json()

    assert body["neighbors"][0]["suggestion"] is None


def test_registered_router_on_a_client_port_suggests_downstream_and_matches_by_name(client):
    child = _router("RB-Hijo")
    parent = _router("RB-Padre")
    _make(child)
    (parent_id,) = _make(parent)

    with patch("app.services.router.topology.read_router_topology", return_value=_topology_with([_seen("172.16.0.5", "rb-hijo", ["ether2", "bridge1"])])):
        body = client.get(f"/api/routers/{parent_id}/topology", headers=_headers(client)).json()

    assert body["neighbors"][0]["match"]["name"] == "RB-Hijo"
    assert body["neighbors"][0]["suggestion"] == "downstream"


def test_unregistered_neighbor_is_listed_without_match(client):
    (r_id,) = _make(_router("RB-A"))

    with patch("app.services.router.topology.read_router_topology", return_value=_topology_with([_seen("1.2.3.4", "Desconocido", ["ether2"])])):
        body = client.get(f"/api/routers/{r_id}/topology", headers=_headers(client)).json()

    assert body["neighbors"][0]["match"] is None and body["neighbors"][0]["suggestion"] is None


def test_topology_endpoint_returns_alerts(client):
    (r_id,) = _make(_router("RB-A"))
    topology = _topology_with([], ports=[{"name": "ether1", "role": "wan", "running": False, "disabled": False}])

    with patch("app.services.router.topology.read_router_topology", return_value=topology):
        body = client.get(f"/api/routers/{r_id}/topology", headers=_headers(client)).json()

    assert [a["code"] for a in body["alerts"]] == ["uplinks_down"]


def test_stats_endpoint_validates_period_and_returns_sections(client):
    (r_id,) = _make(_router("RB-A"))
    headers = _headers(client)

    assert client.get(f"/api/routers/{r_id}/stats?period=1y", headers=headers).status_code == 422
    body = client.get(f"/api/routers/{r_id}/stats?period=7d", headers=headers).json()

    assert body["period"] == "7d"
    assert body["availability"]["availability_pct"] is None
    assert body["top"] == {"ready": False, "total_bytes": 0, "clients": []}


def test_commercial_stats_endpoint_returns_every_section(client):
    (r_id,) = _make(_router("RB-A"))
    headers = _headers(client)

    assert client.get(f"/api/routers/{r_id}/stats/commercial?period=1y", headers=headers).status_code == 422
    body = client.get(f"/api/routers/{r_id}/stats/commercial?period=7d", headers=headers).json()

    assert set(body) == {"period", "plan_mix", "pressure", "peak_hours", "inactive"}
    assert body["pressure"]["ready"] is False and body["peak_hours"] == {"ready": False}
    assert body["inactive"]["reliable"] is False


def test_resources_endpoint_validates_period_and_handles_no_samples(client):
    (r_id,) = _make(_router("RB-A"))
    headers = _headers(client)

    assert client.get(f"/api/routers/{r_id}/stats/resources?period=1y", headers=headers).status_code == 422
    body = client.get(f"/api/routers/{r_id}/stats/resources?period=24h", headers=headers).json()

    assert body["current"] is None and body["series"] == []


def test_load_balancer_overview_lists_routers_hanging_from_it(client):
    lb = LoadBalancer(name="Balanceador", ip="10.9.9.9", api_port=8728, api_username="a", password_enc=encrypt_secret("x"))
    (lb_id,) = _make(lb)
    child = _router("RB-Hijo", uplink_type="load_balancer", uplink_id=uuid.UUID(lb_id))
    other = _router("RB-Suelto")
    _make(child, other)
    headers = _headers(client)

    assert client.get(f"/api/load-balancers/{lb_id}/overview?period=1y", headers=headers).status_code == 422
    body = client.get(f"/api/load-balancers/{lb_id}/overview?period=7d", headers=headers).json()

    assert [r["name"] for r in body["routers"]] == ["RB-Hijo"]
    assert body["routers"][0]["clients"] == 0 and body["clients_total"] == 0
    assert body["availability"]["availability_pct"] is None


def test_neighbor_matches_by_mac_and_local_ip_when_device_is_registered_over_vpn(client):
    lb = LoadBalancer(
        name="Balanceador Matriz",
        ip="10.147.17.1",  # IP VPN (ZeroTier)
        api_port=8728,
        api_username="a",
        password_enc=encrypt_secret("x"),
        network_fingerprint={
            "ros_identity": "CCR2004-Core",
            "macs": ["DC:2C:6E:AA:BB:CC"],
            "addresses": [
                {"address": "10.10.0.1/24", "ip": "10.10.0.1", "network": "10.10.0.0/24", "interface": "bridge-lan", "kind": "lan"},
                {"address": "10.147.17.1/24", "ip": "10.147.17.1", "network": "10.147.17.0/24", "interface": "zerotier1", "kind": "vpn"},
            ],
        },
    )
    r = _router("RB-Torre", ip="10.147.17.2")
    lb_id, r_id = _make(lb, r)

    # El vecino en ether1 anuncia su IP LAN (10.10.0.1) y MAC, nunca su IP ZeroTier
    neighbor = {
        "interfaces": ["ether1"], "address": "10.10.0.1", "mac": "dc:2c:6e:aa:bb:cc",
        "identity": "CCR2004-Core", "platform": "MikroTik", "board": None, "version": None, "kind": "mikrotik",
    }
    with patch("app.services.router.topology.read_router_topology", return_value=_topology_with([neighbor])):
        body = client.get(f"/api/routers/{r_id}/topology", headers=_headers(client)).json()

    assert body["neighbors"][0]["match"] == {"type": "load_balancer", "id": lb_id, "name": "Balanceador Matriz"}
    assert body["neighbors"][0]["matched_by"] == "mac"
    assert body["neighbors"][0]["suggestion"] == "upstream"


def test_inferred_upstream_works_from_gateway_even_without_mndp_neighbors(client):
    lb = LoadBalancer(
        name="LB-Principal",
        ip="10.147.17.1",
        api_port=8728,
        api_username="a",
        password_enc=encrypt_secret("x"),
        network_config={"lans": [{"name": "LAN Norte", "interfaces": ["ether2"], "use_bridge": True, "bridge_name": "bridge-lan", "address": "10.20.0.1/24"}]},
    )
    r = _router("RB-Norte", ip="10.147.17.8")
    lb_id, r_id = _make(lb, r)

    topology = {
        **TOPOLOGY,
        "ports": [{"name": "ether1", "role": "wan", "running": True, "disabled": False}],
        "uplinks": [{"interface": "ether1", "gateway": "10.20.0.1", "state_port": "ether1"}],
        "neighbors": [],  # MNDP deshabilitado
    }
    with patch("app.services.router.topology.read_router_topology", return_value=topology):
        body = client.get(f"/api/routers/{r_id}/topology", headers=_headers(client)).json()

    assert body["inferred_upstream"]["id"] == lb_id
    assert body["inferred_upstream"]["type"] == "load_balancer"
    assert body["inferred_upstream"]["gateway"] == "10.20.0.1"
    assert body["inferred_upstream"]["lan_name"] == "LAN Norte"


def test_duplicate_private_ips_across_isolated_routers_do_not_cause_false_matches(client):
    r1 = _router("Sitio-A", ip="10.147.17.10", lan_ip="192.168.88.1")
    r2 = _router("Sitio-B", ip="10.147.17.11", lan_ip="192.168.88.1")
    target = _router("Target", ip="10.147.17.12")
    _, _, target_id = _make(r1, r2, target)

    with patch("app.services.router.topology.read_router_topology", return_value=_topology_with([_seen("192.168.88.1", "Otro", ["ether1"])])):
        body = client.get(f"/api/routers/{target_id}/topology", headers=_headers(client)).json()

    # IP repetida en 2 equipos y MAC/nombre desconocidos → no adivina un match falso
    assert body["neighbors"][0]["match"] is None
