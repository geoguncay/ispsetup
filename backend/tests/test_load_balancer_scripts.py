"""
Tests de configuración de balanceo, aplicación de plantillas e historial —
mockeando la conexión RouterOS. La ejecución de scripts personalizados fue
retirada de la plataforma (solo por Winbox), así que no hay tests para eso.
"""
from contextlib import contextmanager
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
from app.services.router.router_pool import router_pool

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
    db.add(User(
        name="Test Admin",
        email="admin@test.com",
        hashed_password=hash_password("adminpass123"),
        role="admin",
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


def _admin_headers(client: TestClient) -> dict:
    login = client.post(
        "/api/auth/login",
        json={"email": "admin@test.com", "password": "adminpass123"},
    )
    return {"Authorization": f"Bearer {login.json()['access_token']}"}


def _create_load_balancer(client: TestClient, headers: dict) -> dict:
    response = client.post(
        "/api/load-balancers",
        headers=headers,
        json={
            "name": "LB Scripts",
            "ip": "10.0.0.60",
            "api_username": "admin",
            "password_api": "secret123",
        },
    )
    assert response.status_code == 201
    return response.json()


@contextmanager
def _fake_connect_success(_device):
    def _api_call(_path, **_kwargs):
        return []
    yield _api_call


@contextmanager
def _fake_connect_failure(_device):
    raise Exception("no route to host")
    yield  # pragma: no cover


def test_update_balancing_config(client: TestClient):
    headers = _admin_headers(client)
    lb = _create_load_balancer(client, headers)

    response = client.put(
        f"/api/load-balancers/{lb['id']}/balancing",
        headers=headers,
        json={
            "algorithm": "pcc",
            "wan_links": [
                {"interface": "ether1", "gateway": "192.168.1.1", "weight": 2},
                {"interface": "ether2", "gateway": "192.168.2.1", "weight": 1},
            ],
        },
    )
    assert response.status_code == 200
    body = response.json()
    assert body["algorithm"] == "pcc"
    assert len(body["wan_links"]) == 2
    assert body["wan_links"][0]["interface"] == "ether1"


def test_balancing_config_allows_saving_a_single_link(client: TestClient):
    """
    La UI agrega enlaces WAN de a uno desde un modal, así que guardar la
    configuración con menos de 2 enlaces debe funcionar — el mínimo de 2 se
    exige recién al aplicar la plantilla, no al guardar.
    """
    headers = _admin_headers(client)
    lb = _create_load_balancer(client, headers)

    response = client.put(
        f"/api/load-balancers/{lb['id']}/balancing",
        headers=headers,
        json={"algorithm": "pcc", "wan_links": [{"interface": "ether1", "gateway": "192.168.1.1"}]},
    )
    assert response.status_code == 200
    assert len(response.json()["wan_links"]) == 1


def test_balancing_config_allows_clearing_all_links(client: TestClient):
    headers = _admin_headers(client)
    lb = _create_load_balancer(client, headers)

    response = client.put(
        f"/api/load-balancers/{lb['id']}/balancing",
        headers=headers,
        json={"algorithm": "pcc", "wan_links": []},
    )
    assert response.status_code == 200
    assert response.json()["wan_links"] == []


def test_apply_template_requires_wan_links_configured(client: TestClient):
    headers = _admin_headers(client)
    lb = _create_load_balancer(client, headers)

    response = client.post(f"/api/load-balancers/{lb['id']}/apply-template", headers=headers)
    assert response.status_code == 409


def test_apply_template_requires_at_least_two_links(client: TestClient):
    headers = _admin_headers(client)
    lb = _create_load_balancer(client, headers)
    client.put(
        f"/api/load-balancers/{lb['id']}/balancing",
        headers=headers,
        json={"algorithm": "pcc", "wan_links": [{"interface": "ether1", "gateway": "192.168.1.1"}]},
    )

    response = client.post(f"/api/load-balancers/{lb['id']}/apply-template", headers=headers)
    assert response.status_code == 409


def test_apply_template_success_records_history(client: TestClient, monkeypatch):
    headers = _admin_headers(client)
    lb = _create_load_balancer(client, headers)
    client.put(
        f"/api/load-balancers/{lb['id']}/balancing",
        headers=headers,
        json={
            "algorithm": "failover",
            "wan_links": [
                {"interface": "ether1", "gateway": "192.168.1.1", "priority": 0},
                {"interface": "ether2", "gateway": "192.168.2.1", "priority": 1},
            ],
        },
    )

    monkeypatch.setattr(router_pool, "connect_to", _fake_connect_success)

    response = client.post(f"/api/load-balancers/{lb['id']}/apply-template", headers=headers)
    assert response.status_code == 200
    body = response.json()
    assert body["success"] is True
    assert "FAILOVER" in body["source"]

    history = client.get(f"/api/load-balancers/{lb['id']}/script-runs", headers=headers)
    assert history.status_code == 200
    runs = history.json()
    assert len(runs) == 1
    assert runs[0]["origin"] == "template"
    assert runs[0]["success"] is True
    assert runs[0]["algorithm"] == "failover"


def test_apply_template_failure_records_history(client: TestClient, monkeypatch):
    headers = _admin_headers(client)
    lb = _create_load_balancer(client, headers)
    client.put(
        f"/api/load-balancers/{lb['id']}/balancing",
        headers=headers,
        json={
            "algorithm": "pcc",
            "wan_links": [
                {"interface": "ether1", "gateway": "192.168.1.1"},
                {"interface": "ether2", "gateway": "192.168.2.1"},
            ],
        },
    )

    client.put(f"/api/load-balancers/{lb['id']}/lan", headers=headers, json={"lan_links": [{"interface": "bridge-lan"}]})

    monkeypatch.setattr(router_pool, "connect_to", _fake_connect_failure)

    response = client.post(f"/api/load-balancers/{lb['id']}/apply-template", headers=headers)
    assert response.status_code == 200
    body = response.json()
    assert body["success"] is False
    assert "no route to host" in body["output"]

    history = client.get(f"/api/load-balancers/{lb['id']}/script-runs", headers=headers)
    assert history.json()[0]["success"] is False


# ── LAN ──────────────────────────────────────────────────────────────────────

def test_put_lan_saves_links_and_records_events(client: TestClient):
    headers = _admin_headers(client)
    lb = _create_load_balancer(client, headers)

    response = client.put(
        f"/api/load-balancers/{lb['id']}/lan", headers=headers,
        json={"lan_links": [{"interface": "bridge-lan", "name": "  Red clientes "}, {"interface": "vlan10"}]},
    )

    assert response.status_code == 200
    assert response.json()["lan_links"] == [
        {"interface": "bridge-lan", "name": "Red clientes"},
        {"interface": "vlan10", "name": None},
    ]
    events = client.get(f"/api/load-balancers/{lb['id']}/port-events", headers=headers).json()
    assert {(e["interface_name"], e["event_type"]) for e in events} == {
        ("bridge-lan", "lan_added"), ("vlan10", "lan_added"),
    }
    assert all(e["actor_name"] == "Test Admin" for e in events)


def test_put_lan_rejects_interface_already_used_as_wan(client: TestClient):
    headers = _admin_headers(client)
    lb = _create_load_balancer(client, headers)
    client.put(
        f"/api/load-balancers/{lb['id']}/balancing", headers=headers,
        json={"algorithm": "failover", "wan_links": [{"interface": "ether1", "gateway": "192.168.1.1"}]},
    )

    response = client.put(
        f"/api/load-balancers/{lb['id']}/lan", headers=headers, json={"lan_links": [{"interface": "ether1"}]},
    )

    assert response.status_code == 422
    assert "ya es un enlace WAN" in response.json()["detail"]


def test_put_balancing_rejects_wan_that_is_already_lan(client: TestClient):
    headers = _admin_headers(client)
    lb = _create_load_balancer(client, headers)
    client.put(f"/api/load-balancers/{lb['id']}/lan", headers=headers, json={"lan_links": [{"interface": "bridge-lan"}]})

    response = client.put(
        f"/api/load-balancers/{lb['id']}/balancing", headers=headers,
        json={"algorithm": "failover", "wan_links": [{"interface": "bridge-lan", "gateway": "192.168.1.1"}]},
    )

    assert response.status_code == 422
    assert "ya está definida como LAN" in response.json()["detail"]


def test_put_lan_rejects_duplicates(client: TestClient):
    headers = _admin_headers(client)
    lb = _create_load_balancer(client, headers)

    response = client.put(
        f"/api/load-balancers/{lb['id']}/lan", headers=headers,
        json={"lan_links": [{"interface": "bridge-lan"}, {"interface": "bridge-lan"}]},
    )

    assert response.status_code == 422


def test_apply_pcc_without_lan_is_rejected_with_clear_message(client: TestClient):
    headers = _admin_headers(client)
    lb = _create_load_balancer(client, headers)
    client.put(
        f"/api/load-balancers/{lb['id']}/balancing", headers=headers,
        json={"algorithm": "pcc", "wan_links": [
            {"interface": "ether1", "gateway": "192.168.1.1"}, {"interface": "ether2", "gateway": "192.168.2.1"},
        ]},
    )

    response = client.post(f"/api/load-balancers/{lb['id']}/apply-template", headers=headers)

    assert response.status_code == 422
    assert "al menos una interfaz LAN" in response.json()["detail"]


def test_lan_details_returns_empty_without_lan_and_reads_dhcp_with_lan(client: TestClient, monkeypatch):
    headers = _admin_headers(client)
    lb = _create_load_balancer(client, headers)
    assert client.get(f"/api/load-balancers/{lb['id']}/lan-details", headers=headers).json() == []

    client.put(
        f"/api/load-balancers/{lb['id']}/lan", headers=headers,
        json={"lan_links": [{"interface": "bridge-lan"}, {"interface": "vlan10"}]},
    )

    @contextmanager
    def _connect(_device):
        data = {
            "/ip/address/print": [
                {"interface": "bridge-lan", "address": "192.168.88.1/24"},
                {"interface": "vlan10", "address": "10.10.0.1/24"},
            ],
            "/ip/dhcp-server/print": [
                {"name": "dhcp1", "interface": "bridge-lan", "address-pool": "pool1", "disabled": "false"},
            ],
            "/ip/pool/print": [{"name": "pool1", "ranges": "192.168.88.10-192.168.88.19"}],
            "/ip/dhcp-server/lease/print": [
                {"server": "dhcp1", "address": "192.168.88.10", "mac-address": "AA:BB", "host-name": "pc1", "status": "bound"},
                {"server": "dhcp1", "address": "192.168.88.11", "mac-address": "CC:DD", "status": "waiting"},
            ],
            "/ip/firewall/connection/print": [
                {"src-address": "192.168.88.10:4000", "orig-rate": "8000", "repl-rate": "2000"},
                {"src-address": "192.168.88.10:4001", "orig-rate": "1000", "repl-rate": "0"},
                {"src-address": "192.168.88.11:5000", "orig-rate": "500", "repl-rate": "0"},
                {"src-address": "10.10.0.7:1", "orig-rate": "9999", "repl-rate": "0"},
            ],
        }
        yield lambda path, **_kw: data.get(path, [])

    monkeypatch.setattr(router_pool, "connect_to", _connect)

    details = client.get(f"/api/load-balancers/{lb['id']}/lan-details", headers=headers).json()
    by_iface = {d["interface"]: d for d in details}

    lan = by_iface["bridge-lan"]
    assert lan["addresses"] == ["192.168.88.1/24"]
    assert lan["dhcp"]["pool_size"] == 10 and lan["dhcp"]["in_use"] == 1
    assert [c["address"] for c in lan["dhcp"]["clients"]] == ["192.168.88.10", "192.168.88.11"]
    # El cliente .10 suma sus dos conexiones; el de otra LAN no se mezcla.
    assert lan["top_clients"][0] == {"address": "192.168.88.10", "rate_bps": 11000, "connections": 2}
    assert all(c["address"].startswith("192.168.88.") for c in lan["top_clients"])
    # Sin servidor DHCP en esa interfaz, la sección DHCP no aplica.
    assert by_iface["vlan10"]["dhcp"] is None
    assert by_iface["vlan10"]["top_clients"][0]["address"] == "10.10.0.7"


def test_lan_details_returns_502_when_router_unreachable(client: TestClient, monkeypatch):
    headers = _admin_headers(client)
    lb = _create_load_balancer(client, headers)
    client.put(f"/api/load-balancers/{lb['id']}/lan", headers=headers, json={"lan_links": [{"interface": "bridge-lan"}]})
    monkeypatch.setattr(router_pool, "connect_to", _fake_connect_failure)

    response = client.get(f"/api/load-balancers/{lb['id']}/lan-details", headers=headers)

    assert response.status_code == 502
