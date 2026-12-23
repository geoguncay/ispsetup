"""Diagnóstico remoto: ping, traceroute, Torch y estado de IP desde un router MikroTik."""
from unittest.mock import AsyncMock, MagicMock, patch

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
from app.models.audit_log import AuditLog
from app.models.user import User
from app.services.router import diagnostics
from app.services.router.router_pool import RouterConnectionError, router_pool

# --- Unidades ---------------------------------------------------------------------------------

@pytest.mark.parametrize("raw,expected", [
    ("12ms", 12), ("1ms530us", 1.53), ("1s2ms", 1002), ("850us", 0.85), ("", None), (None, None), ("abc", None),
])
def test_parse_duration_ms(raw, expected):
    assert diagnostics.parse_duration_ms(raw) == expected


@pytest.mark.parametrize("value", ["8.8.8.8", "2001:db8::1", "google.com", "sub.dominio.ec"])
def test_validate_target_accepts_ips_and_hostnames(value):
    assert diagnostics.validate_target(value)


@pytest.mark.parametrize("value", ["", "8.8.8.8; /system reboot", "a b", "999.1.1.1x", "localhost", "-x.com"])
def test_validate_target_rejects_garbage(value):
    with pytest.raises(diagnostics.DiagnosticError):
        diagnostics.validate_target(value)


def test_validate_ip_rejects_hostnames():
    with pytest.raises(diagnostics.DiagnosticError):
        diagnostics.validate_ip("google.com")


def test_ping_summarizes_replies_and_timeouts():
    api = MagicMock(return_value=[
        {"seq": "0", "host": "8.8.8.8", "size": "64", "ttl": "117", "time": "12ms"},
        {"seq": "1", "host": "8.8.8.8", "status": "timeout"},
        {"seq": "2", "host": "8.8.8.8", "size": "64", "ttl": "117", "time": "10ms500us"},
        {"sent": "3", "received": "2", "packet-loss": "33"},  # fila de resumen: se ignora
    ])
    result = diagnostics.run_ping(api, "8.8.8.8", count=3)
    api.assert_called_once_with("/ping", address="8.8.8.8", count="3", size="64")
    assert (result["sent"], result["received"], result["loss_percent"]) == (3, 2, 33.3)
    assert (result["min_ms"], result["max_ms"], result["avg_ms"]) == (10.5, 12, 11.25)
    assert result["replies"][1]["status"] == "timeout"


def test_ping_clamps_count_and_size():
    api = MagicMock(return_value=[])
    diagnostics.run_ping(api, "1.1.1.1", count=500, size=99999)
    assert api.call_args.kwargs["count"] == str(diagnostics.MAX_PING_COUNT)
    assert api.call_args.kwargs["size"] == str(diagnostics.MAX_PING_SIZE)


def test_traceroute_uses_last_section():
    api = MagicMock(return_value=[
        {".section": "0", "address": "10.0.0.1", "loss": "0%", "sent": "1", "last": "1ms"},
        {".section": "1", "address": "10.0.0.1", "loss": "0%", "sent": "2", "last": "1ms", "avg": "1ms200us"},
        {".section": "1", "address": "", "loss": "100%", "sent": "2", "status": "timeout"},
        {".section": "1", "address": "8.8.8.8", "loss": "0%", "sent": "2", "last": "15ms", "best": "14ms", "worst": "16ms"},
    ])
    hops = diagnostics.run_traceroute(api, "8.8.8.8")["hops"]
    assert [h["address"] for h in hops] == ["10.0.0.1", None, "8.8.8.8"]
    assert hops[0]["avg_ms"] == 1.2 and hops[1]["loss_percent"] == 100 and hops[2]["worst_ms"] == 16


def test_torch_filters_by_ip_and_averages():
    api = MagicMock(return_value=[
        {".section": "0", "src-address": "10.0.0.5", "dst-address": "1.1.1.1", "ip-protocol": "tcp", "tx": "1000", "rx": "9000"},
        {".section": "0", "src-address": "10.0.0.9", "dst-address": "1.1.1.1", "ip-protocol": "tcp", "tx": "5", "rx": "5"},
        {".section": "1", "src-address": "10.0.0.5", "dst-address": "1.1.1.1", "ip-protocol": "tcp", "tx": "3000", "rx": "1000"},
    ])
    result = diagnostics.run_torch(api, "ether1", seconds=99, ip_filter="10.0.0.5")
    assert api.call_args.kwargs["duration"] == f"{diagnostics.MAX_TORCH_SECONDS}s"
    assert result["total_flows"] == 1
    flow = result["flows"][0]
    assert (flow["tx_bps"], flow["rx_bps"], flow["peak_rx_bps"]) == (2000, 5000, 9000)
    assert result["timeline"] == [{"tx_bps": 1000, "rx_bps": 9000}, {"tx_bps": 3000, "rx_bps": 1000}]


def test_torch_rejects_bad_interface():
    with pytest.raises(diagnostics.DiagnosticError):
        diagnostics.run_torch(MagicMock(), "ether1;/system reboot")


def test_ip_status_collects_every_table(monkeypatch):
    tables = {
        "/ip/arp": [{"mac-address": "AA:BB", "interface": "bridge", "complete": "true", "dynamic": "true"}],
        "/ip/dhcp-server/lease": [],
        "/ppp/active": [{"name": "juan", "service": "pppoe", "uptime": "1h"}],
        "/queue/simple": [{"name": "Juan", "max-limit": "10000000/20000000", "rate": "1200/45000", "disabled": "false"}],
        "/ip/firewall/address-list": [{"list": "clientes"}, {"list": "suspendidos"}],
    }
    monkeypatch.setattr(diagnostics, "_find", lambda api, path, key, value: tables[path])
    result = diagnostics.ip_status(MagicMock(), "10.0.0.5")
    assert result["arp"][0]["complete"] is True
    assert result["ppp"][0]["name"] == "juan"
    assert result["queues"][0]["rate"] == {"up_bps": 1200, "down_bps": 45000}
    assert result["address_lists"] == ["clientes", "suspendidos"]


# --- API --------------------------------------------------------------------------------------

engine_test = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine_test)


def override_get_db():
    db = TestingSessionLocal()
    try:
        yield db
    finally:
        db.close()


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(db_module, "engine", engine_test)
    monkeypatch.setattr(db_module, "SessionLocal", TestingSessionLocal)
    redis = AsyncMock()
    redis.get = AsyncMock(return_value=None)
    for target in ("app.api.auth.sessions_client", "app.services.router.health.redis_client"):
        monkeypatch.setattr(target, redis)
    Base.metadata.create_all(bind=engine_test)
    with TestingSessionLocal() as db:
        db.add(User(name="Admin", email="admin@test.com", hashed_password=hash_password("adminpass123"), role="admin", active=True))
        db.commit()
    app.dependency_overrides[get_db] = override_get_db
    with TestClient(app) as c:
        login = c.post("/api/auth/login", json={"email": "admin@test.com", "password": "adminpass123"})
        c.headers["Authorization"] = f"Bearer {login.json()['access_token']}"
        yield c
    app.dependency_overrides.clear()
    Base.metadata.drop_all(bind=engine_test)


def _router(client):
    response = client.post("/api/routers", json={"name": "R1", "ip": "10.0.0.9", "api_username": "admin", "password_api": "x"})
    assert response.status_code == 201, response.text
    return response.json()["id"]


def test_ping_endpoint_runs_and_is_audited(client):
    router_id = _router(client)
    api = MagicMock(return_value=[{"seq": "0", "host": "8.8.8.8", "time": "9ms"}])
    with patch.object(router_pool, "connect_to") as connect_to:
        connect_to.return_value.__enter__.return_value = api
        response = client.post(f"/api/diagnostics/routers/{router_id}/ping", json={"address": "8.8.8.8", "count": 1})
    assert response.status_code == 200, response.text
    assert response.json()["received"] == 1
    with TestingSessionLocal() as db:
        entry = db.query(AuditLog).filter(AuditLog.action == "RUN_ROUTER_DIAGNOSTIC").one()
        assert entry.detail["tool"] == "ping" and entry.detail["target"] == "8.8.8.8"


def test_invalid_address_is_422_and_not_sent(client):
    router_id = _router(client)
    api = MagicMock()
    with patch.object(router_pool, "connect_to") as connect_to:
        connect_to.return_value.__enter__.return_value = api
        response = client.post(f"/api/diagnostics/routers/{router_id}/ping", json={"address": "1.1.1.1 ; reboot"})
    assert response.status_code == 422
    api.assert_not_called()


def test_unreachable_router_is_502(client):
    router_id = _router(client)
    with patch.object(router_pool, "connect_to", side_effect=RouterConnectionError("sin respuesta")):
        response = client.post(f"/api/diagnostics/routers/{router_id}/traceroute", json={"address": "8.8.8.8"})
    assert response.status_code == 502
    assert "sin respuesta" in response.json()["detail"]


def test_count_over_limit_is_rejected(client):
    router_id = _router(client)
    response = client.post(f"/api/diagnostics/routers/{router_id}/ping", json={"address": "8.8.8.8", "count": 500})
    assert response.status_code == 422


def test_unknown_router_is_404(client):
    response = client.post("/api/diagnostics/routers/00000000-0000-0000-0000-000000000000/ping", json={"address": "8.8.8.8"})
    assert response.status_code == 404


def test_parse_rate_mbps_reads_routeros_link_speeds():
    from app.services.router.diagnostics import parse_rate_mbps

    assert parse_rate_mbps("1Gbps") == 1000
    assert parse_rate_mbps("100Mbps") == 100
    assert parse_rate_mbps("2.5Gbps") == 2500
    assert parse_rate_mbps("10Gbps") == 10000
    assert parse_rate_mbps("") is None
    assert parse_rate_mbps(None) is None
    assert parse_rate_mbps("desconocido") is None
