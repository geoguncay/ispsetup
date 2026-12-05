"""
Tests del monitoreo de interfaces de balanceadores de carga: tarea Celery de
sondeo, snapshot cacheado en Redis (GET .../interfaces) y WebSocket en vivo.
"""
import uuid
from unittest.mock import ANY, AsyncMock, MagicMock, patch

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
from app.models.load_balancer import LoadBalancer
from app.models.load_balancer_interface_sample import LoadBalancerInterfaceSample
from app.models.load_balancer_port_event import LoadBalancerPortEvent
from app.workers.lb_traffic import detect_port_events, ensure_partition_exists, poll_lb_interfaces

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
    mock.publish = AsyncMock(return_value=True)

    pubsub_mock = AsyncMock()
    pubsub_mock.subscribe = AsyncMock(return_value=True)
    pubsub_mock.listen = MagicMock()
    pubsub_mock.unsubscribe = AsyncMock(return_value=True)
    pubsub_mock.close = AsyncMock(return_value=True)

    async def listen_gen():
        yield {"type": "message", "data": '{"test": "data"}'}

    pubsub_mock.listen.return_value = listen_gen()
    mock.pubsub = MagicMock(return_value=pubsub_mock)
    return mock


@pytest.fixture(autouse=True)
def setup_db(monkeypatch):
    monkeypatch.setattr(db_module, "engine", engine_test)
    monkeypatch.setattr(db_module, "SessionLocal", TestingSessionLocal)
    monkeypatch.setattr("app.api.auth.sessions_client", make_redis_mock())
    monkeypatch.setattr("app.api.load_balancers_api.redis_client", make_redis_mock())
    monkeypatch.setattr("app.services.load_balancer.health.redis_client", make_redis_mock())
    monkeypatch.setattr("redis.asyncio.from_url", lambda *args, **kwargs: make_redis_mock())

    Base.metadata.create_all(bind=engine_test)

    db = TestingSessionLocal()
    db.add(User(
        name="Test Admin",
        email="admin@test.com",
        hashed_password=hash_password("adminpass123"),
        role="admin",
        active=True,
    ))
    db.add(LoadBalancer(
        name="LB Monitoreo",
        ip="10.0.0.70",
        api_port=8728,
        api_username="admin",
        password_enc="encrypted",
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


def test_ensure_partition_exists_lb():
    db = TestingSessionLocal()
    res = ensure_partition_exists(db, __import__("datetime").datetime.now())
    assert res == "lb_interface_samples"
    db.close()


@patch("app.workers.lb_traffic.router_pool.connect_to")
def test_poll_lb_interfaces_reports_all_interfaces_including_down(mock_connect_to):
    api_mock = MagicMock()

    def api_side_effect(cmd, *args, **kwargs):
        if cmd == "/interface/print":
            return [
                {"name": "wan1", "running": "true", "disabled": "false", "rx-byte": 1000, "tx-byte": 2000},
                {"name": "wan2", "running": "false", "disabled": "true", "rx-byte": 0, "tx-byte": 0},
            ]
        if cmd == "/ip/address/print":
            return [{"interface": "wan1", "address": "10.0.0.5/24"}]
        if cmd == "/ip/dhcp-client/print":
            return [{"interface": "wan1", "gateway": "10.0.0.1"}]
        return []

    api_mock.side_effect = api_side_effect
    mock_connect_to.return_value.__enter__.return_value = api_mock

    poll_lb_interfaces()

    db = TestingSessionLocal()
    samples = db.query(LoadBalancerInterfaceSample).all()
    db.close()

    # A diferencia del polling de Router, aquí NO se filtran las interfaces
    # caídas/deshabilitadas — deben quedar ambas.
    assert len(samples) == 2
    wan1 = next(s for s in samples if s.interface_name == "wan1")
    wan2 = next(s for s in samples if s.interface_name == "wan2")
    assert wan1.running is True and wan1.disabled is False
    assert wan1.rx_bytes == 1000 and wan1.tx_bytes == 2000
    assert wan2.running is False and wan2.disabled is True


@patch("app.workers.lb_traffic.router_pool.connect_to")
def test_collect_addressing_maps_ip_and_dhcp_gateway_per_interface(_mock):
    from app.workers.lb_traffic import _collect_addressing

    def api(cmd, **_):
        if cmd == "/ip/address/print":
            return [{"interface": "wan1", "address": "10.0.0.5/24"}, {"interface": "wan1", "address": "10.0.0.6/24"}]
        return [{"interface": "wan1", "gateway": "10.0.0.1"}]

    addresses, gateways = _collect_addressing(api)

    assert addresses == {"wan1": "10.0.0.5"}
    assert gateways == {"wan1": "10.0.0.1"}


def test_collect_addressing_survives_api_errors():
    from app.workers.lb_traffic import _collect_addressing

    def api(cmd, **_):
        raise RuntimeError("boom")

    assert _collect_addressing(api) is None


def test_get_interfaces_endpoint_returns_cached_snapshot(client: TestClient, monkeypatch):
    headers = _admin_headers(client)
    db = TestingSessionLocal()
    lb = db.query(LoadBalancer).first()
    lb_id = lb.id
    db.close()

    snapshot = [
        {"name": "wan1", "running": True, "disabled": False, "rx_bytes": 100, "tx_bytes": 200, "rx_rate": 1000, "tx_rate": 2000, "address": None, "gateway": None},
    ]

    async def fake_get(key):
        assert key == f"lb:interfaces:{lb_id}"
        import json
        return json.dumps(snapshot)

    import app.api.load_balancers_api as lb_api
    monkeypatch.setattr(lb_api.redis_client, "get", fake_get)

    response = client.get(f"/api/load-balancers/{lb_id}/interfaces", headers=headers)
    assert response.status_code == 200
    assert response.json() == snapshot


def test_get_interfaces_endpoint_empty_when_not_polled_yet(client: TestClient):
    headers = _admin_headers(client)
    db = TestingSessionLocal()
    lb_id = db.query(LoadBalancer).first().id
    db.close()

    response = client.get(f"/api/load-balancers/{lb_id}/interfaces", headers=headers)
    assert response.status_code == 200
    assert response.json() == []


def test_websocket_lb_traffic_unauthorized(client: TestClient):
    from starlette.websockets import WebSocketDisconnect
    with pytest.raises(WebSocketDisconnect) as exc_info:
        with client.websocket_connect(f"/api/load-balancers/ws/{uuid.uuid4()}") as websocket:
            websocket.receive_json()
    assert exc_info.value.code == 1008


def test_websocket_lb_traffic_authorized(client: TestClient):
    login = client.post(
        "/api/auth/login",
        json={"email": "admin@test.com", "password": "adminpass123"},
    )
    token = login.json()["access_token"]

    db = TestingSessionLocal()
    lb_id = db.query(LoadBalancer).first().id
    db.close()

    with client.websocket_connect(f"/api/load-balancers/ws/{lb_id}?token={token}") as websocket:
        data = websocket.receive_json()
        assert data == {"test": "data"}


# ── Eventos de puertos ───────────────────────────────────────────────────────

class _StateRedis:
    """Redis mínimo con estado (get/setex) para encadenar sondeos consecutivos."""

    def __init__(self):
        self.store: dict[str, str] = {}

    async def get(self, key):
        return self.store.get(key)

    async def setex(self, key, _ttl, value):
        self.store[key] = value


def _sample(name="wan1", running=True, disabled=False):
    return {"interface_name": name, "running": running, "disabled": disabled}


def _poll(redis, lb_id, samples, seconds):
    from datetime import datetime, timedelta, timezone
    import asyncio
    now = datetime(2026, 1, 1, tzinfo=timezone.utc) + timedelta(seconds=seconds)
    return asyncio.run(detect_port_events(lb_id, samples, now, redis))


def test_first_poll_emits_no_events():
    redis, lb_id = _StateRedis(), uuid.uuid4()

    assert _poll(redis, lb_id, [_sample(running=False)], 0) == []


def test_link_down_and_link_up_with_duration():
    redis, lb_id = _StateRedis(), uuid.uuid4()
    _poll(redis, lb_id, [_sample(running=True)], 0)

    down = _poll(redis, lb_id, [_sample(running=False)], 10)
    still_down = _poll(redis, lb_id, [_sample(running=False)], 20)
    up = _poll(redis, lb_id, [_sample(running=True)], 190)

    assert [e.event_type for e in down] == ["link_down"]
    assert still_down == []
    assert [(e.event_type, e.duration_seconds) for e in up] == [("link_up", 180)]


def test_disabling_a_port_is_not_reported_as_link_down():
    redis, lb_id = _StateRedis(), uuid.uuid4()
    _poll(redis, lb_id, [_sample(running=True)], 0)

    disabled = _poll(redis, lb_id, [_sample(running=False, disabled=True)], 10)
    enabled = _poll(redis, lb_id, [_sample(running=True)], 70)

    assert [e.event_type for e in disabled] == ["disabled"]
    assert [(e.event_type, e.duration_seconds) for e in enabled] == [("enabled", 60)]


def test_enabling_a_port_without_link_reports_enabled_then_link_down():
    redis, lb_id = _StateRedis(), uuid.uuid4()
    _poll(redis, lb_id, [_sample(running=False, disabled=True)], 0)

    events = _poll(redis, lb_id, [_sample(running=False)], 30)

    assert [e.event_type for e in events] == ["enabled", "link_down"]


@patch("app.workers.lb_traffic.router_pool.connect_to")
def test_poll_persists_port_events(mock_connect_to):
    states = iter([("true", "false"), ("false", "false")])
    redis = _StateRedis()

    def api_side_effect(cmd, *args, **kwargs):
        if cmd == "/interface/print":
            running, disabled = current
            return [{"name": "wan1", "running": running, "disabled": disabled, "rx-byte": 0, "tx-byte": 0}]
        return []

    api_mock = MagicMock(side_effect=api_side_effect)
    mock_connect_to.return_value.__enter__.return_value = api_mock

    with patch("redis.asyncio.from_url", lambda *a, **k: _AsyncRedisAdapter(redis)):
        for current in states:
            poll_lb_interfaces()

    db = TestingSessionLocal()
    events = db.query(LoadBalancerPortEvent).all()
    db.close()
    assert [(e.interface_name, e.event_type) for e in events] == [("wan1", "link_down")]


class _AsyncRedisAdapter(AsyncMock):
    """AsyncMock de Redis cuyo get/setex delegan en un _StateRedis (más publish/aclose no-op)."""

    def __init__(self, backing):
        super().__init__()
        self.get = backing.get
        self.setex = backing.setex
        self.publish = AsyncMock(return_value=True)
        self.aclose = AsyncMock()


def test_port_events_endpoint_lists_newest_first_and_filters(client: TestClient):
    from datetime import datetime, timedelta, timezone
    headers = _admin_headers(client)
    db = TestingSessionLocal()
    lb_id = db.query(LoadBalancer).first().id
    base = datetime(2026, 1, 1, tzinfo=timezone.utc)
    db.add_all([
        LoadBalancerPortEvent(load_balancer_id=lb_id, interface_name="wan1", event_type="link_down", created_at=base),
        LoadBalancerPortEvent(
            load_balancer_id=lb_id, interface_name="wan1", event_type="link_up",
            duration_seconds=60, created_at=base + timedelta(seconds=60),
        ),
        LoadBalancerPortEvent(load_balancer_id=lb_id, interface_name="wan2", event_type="disabled", created_at=base),
    ])
    db.commit()
    db.close()

    everything = client.get(f"/api/load-balancers/{lb_id}/port-events", headers=headers).json()
    only_wan1 = client.get(f"/api/load-balancers/{lb_id}/port-events?interface=wan1", headers=headers).json()

    assert len(everything) == 3
    assert everything[0]["event_type"] == "link_up" and everything[0]["duration_seconds"] == 60
    assert [e["event_type"] for e in only_wan1] == ["link_up", "link_down"]


def test_port_events_endpoint_404_for_unknown_balancer(client: TestClient):
    response = client.get(f"/api/load-balancers/{uuid.uuid4()}/port-events", headers=_admin_headers(client))

    assert response.status_code == 404


def _addr_sample(address, gateway, name="wan1"):
    return {"interface_name": name, "running": True, "disabled": False, "address": address, "gateway": gateway}


def test_ip_and_gateway_changes_are_reported_with_detail():
    redis, lb_id = _StateRedis(), uuid.uuid4()
    _poll(redis, lb_id, [_addr_sample("10.0.0.5", "10.0.0.1")], 0)   # primer sondeo: sin eventos
    _poll(redis, lb_id, [_addr_sample("10.0.0.5", "10.0.0.1")], 5)

    events = _poll(redis, lb_id, [_addr_sample("10.0.0.9", "10.0.0.254")], 10)

    assert [(e.event_type, e.detail) for e in events] == [
        ("ip_changed", "10.0.0.5 → 10.0.0.9"),
        ("gateway_changed", "10.0.0.1 → 10.0.0.254"),
    ]


def test_unreadable_addressing_does_not_report_ip_changes():
    redis, lb_id = _StateRedis(), uuid.uuid4()
    _poll(redis, lb_id, [_addr_sample("10.0.0.5", "10.0.0.1")], 0)
    _poll(redis, lb_id, [_addr_sample("10.0.0.5", "10.0.0.1")], 5)

    # Sondeo donde no se pudo leer /ip/address: la muestra no trae las claves address/gateway.
    unreadable = _poll(redis, lb_id, [{"interface_name": "wan1", "running": True, "disabled": False}], 10)
    back = _poll(redis, lb_id, [_addr_sample("10.0.0.5", "10.0.0.1")], 15)

    assert unreadable == [] and back == []


def test_losing_the_ip_is_reported_as_sin_ip():
    redis, lb_id = _StateRedis(), uuid.uuid4()
    _poll(redis, lb_id, [_addr_sample("10.0.0.5", "10.0.0.1")], 0)
    _poll(redis, lb_id, [_addr_sample("10.0.0.5", "10.0.0.1")], 5)

    events = _poll(redis, lb_id, [_addr_sample(None, None)], 10)

    assert [(e.event_type, e.detail) for e in events] == [
        ("ip_changed", "10.0.0.5 → sin IP"),
        ("gateway_changed", "10.0.0.1 → sin gateway"),
    ]


def test_saving_balancing_config_records_link_events_with_actor(client: TestClient):
    headers = _admin_headers(client)
    db = TestingSessionLocal()
    lb_id = db.query(LoadBalancer).first().id
    db.close()

    def save(algorithm, links):
        r = client.put(f"/api/load-balancers/{lb_id}/balancing", json={"algorithm": algorithm, "wan_links": links}, headers=headers)
        assert r.status_code == 200, r.text

    save("pcc", [{"interface": "ether1", "gateway": "192.168.1.1"}])
    save("pcc", [{"interface": "ether1", "mode": "dhcp"}, {"interface": "ether2", "gateway": "192.168.2.1", "weight": 2}])
    save("failover", [{"interface": "ether2", "gateway": "192.168.2.1", "weight": 2}])

    events = client.get(f"/api/load-balancers/{lb_id}/port-events?limit=500", headers=headers).json()
    summary = {(e["interface_name"], e["event_type"]) for e in events}

    assert ("ether1", "link_added") in summary
    assert ("ether1", "link_updated") in summary
    assert ("ether2", "link_added") in summary
    assert ("ether1", "link_removed") in summary
    assert ("", "algorithm_changed") in summary
    updated = next(e for e in events if e["event_type"] == "link_updated")
    assert "IP fija → IP dinámica (DHCP)" in updated["detail"]
    assert updated["actor_name"] == "Test Admin"


def test_link_name_is_saved_and_blank_names_become_none(client: TestClient):
    headers = _admin_headers(client)
    db = TestingSessionLocal()
    lb_id = db.query(LoadBalancer).first().id
    db.close()

    r = client.put(f"/api/load-balancers/{lb_id}/balancing", json={"algorithm": "pcc", "wan_links": [
        {"interface": "ether1", "gateway": "192.168.1.1", "name": "  Fibra Claro "},
        {"interface": "ether2", "gateway": "192.168.2.1", "name": "   "},
    ]}, headers=headers)

    assert r.status_code == 200
    assert [l["name"] for l in r.json()["wan_links"]] == ["Fibra Claro", None]


def test_apply_template_stores_applied_config_snapshot(client: TestClient):
    headers = _admin_headers(client)
    db = TestingSessionLocal()
    lb_id = db.query(LoadBalancer).first().id
    db.close()
    client.put(f"/api/load-balancers/{lb_id}/balancing", json={"algorithm": "pcc", "wan_links": [
        {"interface": "ether1", "gateway": "192.168.1.1", "name": "A"},
        {"interface": "ether2", "gateway": "192.168.2.1"},
    ]}, headers=headers)

    client.put(f"/api/load-balancers/{lb_id}/lan", json={"lan_links": [{"interface": "bridge-lan"}]}, headers=headers)

    with patch("app.api.load_balancers_api.apply_built_script"):
        result = client.post(f"/api/load-balancers/{lb_id}/apply-template", headers=headers)
    lb = client.get(f"/api/load-balancers/{lb_id}", headers=headers).json()

    assert result.json()["success"] is True
    assert lb["last_applied_config"]["algorithm"] == "pcc"
    assert [l["interface"] for l in lb["last_applied_config"]["wan_links"]] == ["ether1", "ether2"]
