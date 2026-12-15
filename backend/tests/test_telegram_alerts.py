"""Pruebas de alertas por Telegram Bot, correlación topológica y endpoints de configuración."""
import json
import uuid
from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core import database as db_module
from app.core.database import Base
from app.core.deps import get_db
from app.core.redis import LB_HEALTH_PREFIX
from app.core.security import encrypt_secret, hash_password
from app.main import app
from app.models.client import Client
from app.models.load_balancer import LoadBalancer
from app.models.router import Router
from app.models.system_settings import SystemSettings
from app.models.user import User
from app.services.notifications.alert_engine import evaluate_device_alert
from app.services.notifications.telegram import escape_html, parse_chat_ids

engine_test = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
Session = sessionmaker(autocommit=False, autoflush=False, bind=engine_test)


class FakeRedis:
    def __init__(self):
        self.store: dict[str, str] = {}

    async def get(self, key: str):
        return self.store.get(key)

    async def setex(self, key: str, _ttl: int, value: str):
        self.store[key] = value
        return True

    async def delete(self, key: str):
        return 1 if self.store.pop(key, None) is not None else 0


def _mock_redis() -> AsyncMock:
    mock = AsyncMock()
    mock.get = AsyncMock(return_value=None)
    mock.setex = AsyncMock(return_value=True)
    mock.delete = AsyncMock(return_value=1)
    return mock


@pytest.fixture(autouse=True)
def _db(monkeypatch):
    monkeypatch.setattr(db_module, "engine", engine_test)
    monkeypatch.setattr(db_module, "SessionLocal", Session)
    monkeypatch.setattr("app.api.auth.sessions_client", _mock_redis())
    monkeypatch.setattr("app.core.redis.redis_client", _mock_redis())
    monkeypatch.setattr("app.services.router.health.redis_client", _mock_redis())
    monkeypatch.setattr("app.services.load_balancer.health.redis_client", _mock_redis())
    Base.metadata.create_all(bind=engine_test)
    db = Session()
    db.add(User(name="Admin", email="admin@test.com", hashed_password=hash_password("adminpass123"), role="admin", active=True))
    db.add(SystemSettings(
        tg_enabled=True,
        tg_bot_token_encrypted=encrypt_secret("123456:FAKE_TOKEN"),
        tg_chat_id="-100999888",
        loc_timezone="America/Guayaquil",
    ))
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


def test_telegram_helpers():
    assert escape_html("<RB & Core>") == "&lt;RB &amp; Core&gt;"
    assert parse_chat_ids("-100111, 222333 ; -100444 ") == ["-100111", "222333", "-100444"]


def test_telegram_settings_crud_and_test_endpoint(client):
    headers = _headers(client)

    get_res = client.get("/api/settings/telegram", headers=headers)
    assert get_res.status_code == 200
    assert get_res.json()["tg_enabled"] is True
    assert get_res.json()["tg_bot_token_set"] is True
    assert "tg_bot_token" not in get_res.json()  # nunca expone el token en claro

    put_res = client.put(
        "/api/settings/telegram",
        headers=headers,
        json={
            "tg_chat_id": "-100123456",
            "tg_thread_id": 42,
            "internet_check_targets": ["1.1.1.1", "9.9.9.9"],
            "internet_check_interval_seconds": 90,
        },
    )
    assert put_res.status_code == 200
    body = put_res.json()
    assert body["tg_chat_id"] == "-100123456"
    assert body["tg_thread_id"] == 42
    assert body["internet_check_targets"] == ["1.1.1.1", "9.9.9.9"]
    assert body["internet_check_interval_seconds"] == 90

    with patch("app.services.notifications.telegram.send_telegram_test") as mock_send:
        test_res = client.post("/api/settings/telegram/test", headers=headers, json={})
    assert test_res.status_code == 200
    assert test_res.json()["success"] is True
    mock_send.assert_called_once()


@pytest.mark.asyncio
async def test_router_no_internet_and_recovery_alerts_with_duration():
    db = Session()
    r = Router(
        name="RB-Norte", ip="10.147.17.5", lan_ip="192.168.50.1", access_type="zerotier",
        api_port=8728, api_username="a", password_enc=encrypt_secret("x"), alert_notifications=True,
    )
    db.add(r)
    db.flush()
    db.add(Client(full_name="Cliente 1", cedula="0102030405", phone="1", address="x", router_id=r.id, access_method="pppoe", active=True))
    db.commit()

    cache = FakeRedis()
    dispatched: list[dict] = []
    t0 = datetime(2026, 12, 12, 18, 0, 0, tzinfo=timezone.utc)

    # Caída de salida a Internet
    res_down = await evaluate_device_alert(
        db=db, kind="router", device=r, old_status="online", new_status="no_internet",
        now=t0, cache=cache, detail="Sin respuesta a 1.1.1.1 ni 8.8.8.8",
        dispatch_fn=lambda **kw: dispatched.append(kw),
    )
    assert res_down["sent"] is True
    assert len(dispatched) == 1
    assert "Sin salida a Internet" in dispatched[0]["html_text"]
    assert "192.168.50.1" in dispatched[0]["html_text"]
    assert "1 cliente activo" in dispatched[0]["html_text"]

    # Repetición del mismo incidente → no reenvía
    res_dup = await evaluate_device_alert(
        db=db, kind="router", device=r, old_status="no_internet", new_status="no_internet",
        now=t0 + timedelta(seconds=60), cache=cache,
        dispatch_fn=lambda **kw: dispatched.append(kw),
    )
    assert res_dup["sent"] is False and res_dup["reason"] == "duplicate_incident"

    # Recuperación tras 4m 30s
    res_up = await evaluate_device_alert(
        db=db, kind="router", device=r, old_status="no_internet", new_status="online",
        now=t0 + timedelta(minutes=4, seconds=30), cache=cache,
        dispatch_fn=lambda **kw: dispatched.append(kw),
    )
    assert res_up["sent"] is True
    assert len(dispatched) == 2
    assert "Equipo recuperado" in dispatched[1]["html_text"]
    assert "4m 30s" in dispatched[1]["html_text"]
    db.close()


@pytest.mark.asyncio
async def test_topology_correlation_suppresses_downstream_router_and_reports_consolidated_impact():
    db = Session()
    lb = LoadBalancer(
        name="LB-Matriz", ip="10.147.17.1", api_port=8728, api_username="a",
        password_enc=encrypt_secret("x"), alert_notifications=True,
    )
    db.add(lb)
    db.flush()
    child = Router(
        name="RB-Hijo", ip="10.147.17.2", api_port=8728, api_username="a",
        password_enc=encrypt_secret("x"), uplink_type="load_balancer", uplink_id=lb.id,
        alert_notifications=True,
    )
    db.add(child)
    db.flush()
    for i in range(3):
        db.add(Client(full_name=f"C{i}", cedula=f"099999990{i}", phone="1", address="x", router_id=child.id, access_method="static", active=True))
    db.commit()

    cache = FakeRedis()
    now = datetime(2026, 12, 12, 19, 0, 0, tzinfo=timezone.utc)
    # Simular que el balanceador padre ya está en Redis como tunnel_down
    await cache.setex(f"{LB_HEALTH_PREFIX}{lb.id}", 90, json.dumps({"status": "tunnel_down"}))

    dispatched: list[dict] = []
    # 1. Alerta del balanceador padre incluye el impacto consolidado (1 router aguas abajo · 3 clientes activos)
    res_lb = await evaluate_device_alert(
        db=db, kind="load_balancer", device=lb, old_status="online", new_status="tunnel_down",
        now=now, cache=cache, dispatch_fn=lambda **kw: dispatched.append(kw),
    )
    assert res_lb["sent"] is True
    assert "1 router aguas abajo" in dispatched[0]["html_text"]
    assert "3 clientes activos" in dispatched[0]["html_text"]

    # 2. El router hijo cae por culpa del balanceador padre → su alerta individual se suprime
    res_child = await evaluate_device_alert(
        db=db, kind="router", device=child, old_status="online", new_status="tunnel_down",
        now=now + timedelta(seconds=5), cache=cache, dispatch_fn=lambda **kw: dispatched.append(kw),
    )
    assert res_child["sent"] is False
    assert res_child["reason"] == "suppressed_by_upstream"
    assert res_child["upstream"] == "LB-Matriz"
    assert len(dispatched) == 1
    db.close()


@pytest.mark.asyncio
async def test_muted_device_does_not_send_alert():
    db = Session()
    r = Router(
        name="RB-Silenciado", ip="10.0.0.5", api_port=8728, api_username="a",
        password_enc=encrypt_secret("x"), alert_notifications=False,
    )
    db.add(r)
    db.commit()

    cache = FakeRedis()
    dispatched: list[dict] = []
    res = await evaluate_device_alert(
        db=db, kind="router", device=r, old_status="online", new_status="offline",
        now=datetime.now(timezone.utc), cache=cache, dispatch_fn=lambda **kw: dispatched.append(kw),
    )
    assert res["sent"] is False and res["reason"] == "device_muted"
    assert dispatched == []
    db.close()


@pytest.mark.asyncio
async def test_per_device_alert_config_overrides_events_and_internet_check(client):
    db = Session()
    r = Router(
        name="RB-Custom", ip="10.0.0.9", api_port=8728, api_username="a",
        password_enc=encrypt_secret("x"), alert_notifications=True,
    )
    lb = LoadBalancer(
        name="LB-Custom", ip="10.0.0.1", api_port=8728, api_username="a",
        password_enc=encrypt_secret("x"), alert_notifications=True,
    )
    db.add_all([r, lb])
    db.commit()
    r_id, lb_id = str(r.id), str(lb.id)
    db.close()

    headers = _headers(client)

    # Personalizar en router: desactivar alerta de sin Internet y usar hosts/intervalo propios
    res_r = client.put(
        f"/api/routers/{r_id}/network-identity",
        headers=headers,
        json={
            "alert_notifications": True,
            "alert_config": {
                "notify_down": True,
                "notify_no_internet": False,
                "notify_recovery": True,
                "internet_check_enabled": True,
                "internet_check_targets": ["9.9.9.9"],
                "internet_check_interval_seconds": 120,
            },
        },
    )
    assert res_r.status_code == 200
    assert res_r.json()["alert_config"]["notify_no_internet"] is False
    assert res_r.json()["alert_config"]["internet_check_targets"] == ["9.9.9.9"]
    assert res_r.json()["alert_config"]["internet_check_interval_seconds"] == 120

    # Personalizar en balanceador: desactivar alerta de WAN degradada
    res_lb = client.put(
        f"/api/load-balancers/{lb_id}/network-identity",
        headers=headers,
        json={
            "alert_config": {
                "notify_down": True,
                "notify_no_internet": True,
                "notify_wan_degraded": False,
                "notify_recovery": True,
                "internet_check_enabled": False,
                "internet_check_targets": ["1.1.1.1"],
                "internet_check_interval_seconds": 60,
            },
        },
    )
    assert res_lb.status_code == 200
    assert res_lb.json()["alert_config"]["notify_wan_degraded"] is False
    assert res_lb.json()["alert_config"]["internet_check_enabled"] is False

    # Verificar que el motor respeta la configuración por equipo
    db = Session()
    r_db = db.get(Router, uuid.UUID(r_id))
    lb_db = db.get(LoadBalancer, uuid.UUID(lb_id))
    cache = FakeRedis()
    dispatched: list[dict] = []

    res_no_inet = await evaluate_device_alert(
        db=db, kind="router", device=r_db, old_status="online", new_status="no_internet",
        now=datetime.now(timezone.utc), cache=cache, dispatch_fn=lambda **kw: dispatched.append(kw),
    )
    assert res_no_inet["sent"] is False and res_no_inet["reason"] == "event_disabled"

    res_degraded = await evaluate_device_alert(
        db=db, kind="load_balancer", device=lb_db, old_status="online", new_status="degraded",
        now=datetime.now(timezone.utc), cache=cache, wans_down=["ether1"],
        dispatch_fn=lambda **kw: dispatched.append(kw),
    )
    assert res_degraded["sent"] is False and res_degraded["reason"] == "event_disabled"
    assert dispatched == []
    db.close()
