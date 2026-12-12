"""Pruebas de huella de red (separación IP de gestión/VPN vs identidad y LAN real)."""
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
from app.models.load_balancer import LoadBalancer
from app.models.router import Router
from app.models.user import User
from app.services.router.network_fingerprint import (
    build_network_fingerprint,
    detect_tunnel_kind,
    devices_share_physical_identity,
    effective_access_type,
    effective_lan_ip,
    find_management_interface,
    is_vpn_interface,
    lan_candidates_from_fingerprint,
)

engine_test = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
Session = sessionmaker(autocommit=False, autoflush=False, bind=engine_test)


def _redis() -> AsyncMock:
    mock = AsyncMock()
    mock.get = AsyncMock(return_value=None)
    mock.setex = AsyncMock(return_value=True)
    mock.delete = AsyncMock(return_value=1)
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


def _headers(client):
    token = client.post("/api/auth/login", json={"email": "admin@test.com", "password": "adminpass123"}).json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


def test_vpn_interface_detection():
    assert is_vpn_interface("zerotier1", "zerotier") is True
    assert is_vpn_interface("wg-mgmt", "wireguard") is True
    assert is_vpn_interface("l2tp-out1", "l2tp-out") is True
    assert is_vpn_interface("ether1", "ether") is False
    assert is_vpn_interface("bridge-clientes", "bridge") is False
    assert detect_tunnel_kind("zerotier1", "zerotier") == "zerotier"
    assert detect_tunnel_kind("wg0", "wireguard") == "wireguard"
    assert detect_tunnel_kind("ovpn-isp", "ovpn-out") == "vpn"
    assert detect_tunnel_kind("ether1", "ether") is None


def test_find_management_interface_via_vpn_route():
    # La IP del router en ISPSETUP es una IP VPN (o NAT) y la sesión API entra enrutada por wg-mgmt
    addresses = [
        {"interface": "ether1", "address": "190.10.1.2/30"},
        {"interface": "bridge1", "address": "192.168.10.1/24"},
        {"interface": "wg-mgmt", "address": "10.99.0.2/24"},
    ]
    active_users = [{"name": "api", "via": "api", "address": "10.200.0.5"}]
    routes = [
        {"dst-address": "0.0.0.0/0", "immediate-gw": "190.10.1.1%ether1", "active": True},
        {"dst-address": "10.200.0.0/24", "immediate-gw": "wg-mgmt", "gateway": "wg-mgmt", "active": True},
    ]
    assert find_management_interface("vpn.isp.local", "api", addresses, active_users, routes=routes) == "wg-mgmt"


def test_build_network_fingerprint_classifies_vpn_wan_lan_and_transit():
    raw = {
        "identity": [{"name": "RB4011-Norte"}],
        "routerboard": [{"serial-number": "SER12345"}],
        "interfaces": [
            {"name": "ether1", "type": "ether", "mac-address": "dc:2c:6e:00:00:01"},
            {"name": "ether2", "type": "ether", "mac-address": "dc:2c:6e:00:00:02"},
            {"name": "ether3", "type": "ether", "mac-address": "dc:2c:6e:00:00:03"},
            {"name": "bridge-clientes", "type": "bridge", "mac-address": "dc:2c:6e:00:00:02"},
            {"name": "zerotier1", "type": "zerotier", "mac-address": "aa:bb:cc:dd:ee:ff"},
        ],
        "bridge_ports": [{"interface": "ether2", "bridge": "bridge-clientes"}],
        "addresses": [
            {"interface": "ether1", "address": "10.10.0.2/24"},
            {"interface": "bridge-clientes", "address": "192.168.50.1/24"},
            {"interface": "ether3", "address": "10.255.0.1/30"},
            {"interface": "zerotier1", "address": "10.147.17.20/24"},
        ],
        "routes": [{"dst-address": "0.0.0.0/0", "immediate-gw": "10.10.0.1%ether1", "active": True}],
        "dhcp_clients": [],
        "dhcp_servers": [{"interface": "bridge-clientes"}],
        "pppoe_servers": [],
        "active_users": [],
    }
    fp = build_network_fingerprint(raw, device_ip="10.147.17.20", api_username="admin")

    assert fp["ros_identity"] == "RB4011-Norte"
    assert fp["serial_number"] == "SER12345"
    # La MAC de zerotier1 se excluye; las físicas se normalizan a mayúsculas y sin duplicados
    assert fp["macs"] == ["DC:2C:6E:00:00:01", "DC:2C:6E:00:00:02", "DC:2C:6E:00:00:03"]
    assert fp["management_interface"] == "zerotier1"
    assert fp["detected_access_type"] == "zerotier"

    kinds = {a["interface"]: a["kind"] for a in fp["addresses"]}
    assert kinds == {
        "ether1": "wan",
        "bridge-clientes": "lan",
        "ether3": "transit",
        "zerotier1": "vpn",
    }

    candidates = lan_candidates_from_fingerprint(fp)
    assert [c["ip"] for c in candidates] == ["192.168.50.1", "10.255.0.1"]


def test_effective_lan_ip_prefers_manual_over_auto():
    r = Router(
        name="RB",
        ip="10.147.17.20",
        api_port=8728,
        api_username="admin",
        password_enc=encrypt_secret("x"),
        network_fingerprint={
            "addresses": [
                {"ip": "10.147.17.20", "interface": "zerotier1", "kind": "vpn"},
                {"ip": "192.168.50.1", "interface": "bridge1", "kind": "lan"},
            ],
            "detected_access_type": "zerotier",
        },
    )
    assert effective_lan_ip(r) == "192.168.50.1"
    assert effective_access_type(r) == "zerotier"

    r.lan_ip = "192.168.99.1"
    assert effective_lan_ip(r) == "192.168.99.1"


def test_devices_share_physical_identity_across_vpn_and_lan_ips():
    a = Router(
        name="RB-LAN", ip="192.168.88.1", api_port=8728, api_username="a", password_enc=encrypt_secret("x"),
        network_fingerprint={"serial_number": "ABC123", "macs": ["DC:2C:6E:00:00:01"]},
    )
    b = Router(
        name="RB-VPN", ip="10.147.17.9", api_port=8728, api_username="a", password_enc=encrypt_secret("x"),
        network_fingerprint={"serial_number": "ABC123", "macs": ["DC:2C:6E:00:00:01"]},
    )
    c = Router(
        name="RB-Otro", ip="10.147.17.10", api_port=8728, api_username="a", password_enc=encrypt_secret("x"),
        network_fingerprint={"serial_number": "XYZ999", "macs": ["DC:2C:6E:99:99:99"]},
    )
    assert devices_share_physical_identity(a, b) is True
    assert devices_share_physical_identity(a, c) is False


def test_router_and_lb_network_identity_endpoints(client):
    db = Session()
    r = Router(name="RB-1", ip="10.147.17.5", api_port=8728, api_username="a", password_enc=encrypt_secret("x"))
    lb = LoadBalancer(name="LB-1", ip="10.147.17.1", api_port=8728, api_username="a", password_enc=encrypt_secret("x"))
    db.add_all([r, lb])
    db.commit()
    r_id, lb_id = str(r.id), str(lb.id)
    db.close()

    headers = _headers(client)

    # Actualizar IP LAN manual y tipo de acceso sin tocar RouterOS
    res_r = client.put(
        f"/api/routers/{r_id}/network-identity",
        headers=headers,
        json={"lan_ip": "192.168.40.1/24", "access_type": "wireguard"},
    )
    assert res_r.status_code == 200
    assert res_r.json()["lan_ip"] == "192.168.40.1"
    assert res_r.json()["effective_lan_ip"] == "192.168.40.1"
    assert res_r.json()["effective_access_type"] == "wireguard"

    # Volver a automático (lan_ip = None)
    res_auto = client.put(
        f"/api/routers/{r_id}/network-identity",
        headers=headers,
        json={"lan_ip": None},
    )
    assert res_auto.status_code == 200
    assert res_auto.json()["lan_ip"] is None

    # Refresh de huella en Balanceador
    fake_fp = {
        "ros_identity": "CCR-Matriz",
        "serial_number": "CCR001",
        "macs": ["AA:BB:CC:DD:EE:01"],
        "addresses": [{"address": "10.10.0.1/24", "ip": "10.10.0.1", "network": "10.10.0.0/24", "interface": "bridge-lan", "kind": "lan"}],
        "management_interface": "zerotier1",
        "detected_access_type": "zerotier",
        "updated_at": "2026-12-12T18:00:00+00:00",
    }
    with patch("app.api.load_balancers_api.read_network_fingerprint", return_value=fake_fp):
        res_lb = client.post(f"/api/load-balancers/{lb_id}/refresh-network", headers=headers)
    assert res_lb.status_code == 200
    body = res_lb.json()
    assert body["effective_lan_ip"] == "10.10.0.1"
    assert body["effective_access_type"] == "zerotier"
    assert body["network_fingerprint"]["ros_identity"] == "CCR-Matriz"
