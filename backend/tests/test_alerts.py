"""Alertas (Fase 3.2): historial de eventos, reglas de umbral, canales email/webhook y API."""
import json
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
from app.core.security import encrypt_secret, hash_password
from app.main import app
from app.models.alert import AlertEvent, AlertRule
from app.models.client import Client
from app.models.client_plan import ClientPlan
from app.models.plan import Plan
from app.models.router import Router
from app.models.system_settings import SystemSettings
from app.models.traffic_sample import TrafficSample
from app.models.user import User
from app.services.alerts.thresholds import evaluate_all
from app.services.notifications.alert_engine import evaluate_device_alert
from app.services.notifications.channels import enabled_channels
from app.services.notifications.email import html_to_text, parse_recipients
from app.services.notifications.webhook import send_webhook, sign_body

engine_test = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
Session = sessionmaker(autocommit=False, autoflush=False, bind=engine_test)

NOW = datetime(2026, 12, 15, 15, 0, 0, tzinfo=timezone.utc)


class FakeRedis:
    def __init__(self):
        self.store: dict[str, str] = {}

    async def get(self, key):
        return self.store.get(key)

    async def setex(self, key, _ttl, value):
        self.store[key] = value
        return True

    async def delete(self, key):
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


def _router(db, name="RB-Centro", bw_down=100, bw_up=50) -> Router:
    r = Router(
        name=name, ip="10.0.0.1", api_port=8728, api_username="a", password_enc=encrypt_secret("x"),
        alert_notifications=True, bandwidth_down=bw_down, bandwidth_up=bw_up,
    )
    db.add(r)
    db.flush()
    return r


def _client_with_plan(db, router, cedula, down_mbps=10, up_mbps=5) -> Client:
    plan = Plan(name=f"Plan {cedula}", speed_down_mbps=down_mbps, speed_up_mbps=up_mbps,
                speed_down_kbps=down_mbps * 1000, speed_up_kbps=up_mbps * 1000, price=20)
    db.add(plan)
    c = Client(full_name=f"Cliente {cedula}", cedula=cedula, phone="1", address="x", router_id=router.id,
               access_method="static", active=True)
    db.add(c)
    db.flush()
    db.add(ClientPlan(cliente_id=c.id, plan_id=plan.id, fecha_inicio=NOW - timedelta(days=30), estado="activo"))
    db.flush()
    return c


def _samples(db, router, client, rx_bps, tx_bps, minutes=5, end=NOW, step_s=30):
    t = end - timedelta(minutes=minutes)
    while t <= end:
        db.add(TrafficSample(router_id=router.id, client_id=client.id, interface_name=None,
                             rx_bytes=0, tx_bytes=0, rx_rate=int(rx_bps), tx_rate=int(tx_bps), timestamp=t))
        t += timedelta(seconds=step_s)
    db.commit()


# ── Canales ──────────────────────────────────────────────────────────────────
def test_channel_helpers_and_enabled_channels():
    assert parse_recipients("a@x.com, b@y.com; nope") == ["a@x.com", "b@y.com"]
    assert html_to_text("<b>Hola</b> &amp; <code>x</code>") == "Hola & x"
    assert sign_body("s3cr3t", b"{}").startswith("sha256=")

    cfg = SystemSettings(tg_enabled=True, tg_bot_token_encrypted="x", tg_chat_id="1",
                         alert_email_enabled=True, smtp_host="smtp.x", alert_email_recipients="ops@x.com",
                         webhook_enabled=True, webhook_url="https://hooks.example/abc")
    assert enabled_channels(cfg) == ["telegram", "email", "webhook"]
    assert enabled_channels(cfg, ["webhook"]) == ["webhook"]
    cfg.alert_email_recipients = None
    cfg.webhook_enabled = False
    assert enabled_channels(cfg) == ["telegram"]


def test_webhook_sends_signed_json():
    captured = {}

    class FakeResp:
        status_code = 200
        text = "ok"

    class FakeClient:
        def __init__(self, *a, **kw):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def post(self, url, content, headers):
            captured.update(url=url, content=content, headers=headers)
            return FakeResp()

    with patch("app.services.notifications.webhook.httpx.Client", FakeClient):
        assert send_webhook("https://hooks.example/x", {"event": "test"}, secret="k") == 200
    assert json.loads(captured["content"]) == {"event": "test"}
    assert captured["headers"]["X-ISPSETUP-Signature"] == sign_body("k", captured["content"])


# ── Historial de conectividad ────────────────────────────────────────────────
@pytest.mark.asyncio
async def test_connectivity_incident_is_recorded_and_resolved():
    db = Session()
    r = _router(db)
    db.commit()
    cache = FakeRedis()
    sent: list[dict] = []

    await evaluate_device_alert(db=db, kind="router", device=r, old_status="online", new_status="degraded",
                                now=NOW, cache=cache, wans_down=["ether1"], dispatch_fn=lambda **kw: sent.append(kw))
    # Escala a offline: mismo evento, ahora crítico
    await evaluate_device_alert(db=db, kind="router", device=r, old_status="degraded", new_status="offline",
                                now=NOW + timedelta(minutes=1), cache=cache, dispatch_fn=lambda **kw: sent.append(kw))
    events = db.query(AlertEvent).all()
    assert len(events) == 1
    ev = events[0]
    assert ev.alert_type == "router_down" and ev.severity == "critical" and ev.notified is True
    assert ev.resolved_at is None

    await evaluate_device_alert(db=db, kind="router", device=r, old_status="offline", new_status="online",
                                now=NOW + timedelta(minutes=3), cache=cache, dispatch_fn=lambda **kw: sent.append(kw))
    db.refresh(ev)
    assert ev.resolved_at is not None
    assert len(sent) == 3  # degradado, caída, recuperación
    db.close()


@pytest.mark.asyncio
async def test_muted_device_still_records_history_without_notifying():
    db = Session()
    r = _router(db)
    r.alert_notifications = False
    db.commit()
    sent: list[dict] = []
    res = await evaluate_device_alert(db=db, kind="router", device=r, old_status="online", new_status="offline",
                                      now=NOW, cache=FakeRedis(), dispatch_fn=lambda **kw: sent.append(kw))
    assert res["reason"] == "device_muted"
    assert sent == []
    assert db.query(AlertEvent).filter(AlertEvent.resolved_at.is_(None)).count() == 1
    db.close()


# ── Reglas de umbral ─────────────────────────────────────────────────────────
def test_client_high_usage_opens_once_notifies_grouped_and_resolves_with_hysteresis():
    db = Session()
    r = _router(db)
    hot = _client_with_plan(db, r, "0101")
    cool = _client_with_plan(db, r, "0202")
    rule = AlertRule(name="Consumo 90%", rule_type="client_high_usage", threshold=90,
                     duration_minutes=5, direction="down", channels=["telegram"])
    db.add(rule)
    db.commit()
    _samples(db, r, hot, rx_bps=9.5e6, tx_bps=1e6)   # 95% de 10 Mbps
    _samples(db, r, cool, rx_bps=2e6, tx_bps=1e6)    # 20%

    notes: list[dict] = []
    summary = evaluate_all(db, NOW, notify=lambda **kw: notes.append(kw))
    assert summary["opened"] == 1
    events = db.query(AlertEvent).filter(AlertEvent.resolved_at.is_(None)).all()
    assert [e.entity_name for e in events] == ["Cliente 0101"]
    assert events[0].notified is True
    assert len(notes) == 1 and notes[0]["channels"] == ["telegram"]
    assert "Cliente 0101" in notes[0]["html_text"] and "95%" in notes[0]["html_text"]

    # Siguiente minuto, sigue alto: no reabre ni renotifica
    _samples(db, r, hot, rx_bps=9.5e6, tx_bps=1e6, minutes=1, end=NOW + timedelta(minutes=1))
    evaluate_all(db, NOW + timedelta(minutes=1), notify=lambda **kw: notes.append(kw))
    assert len(notes) == 1
    assert db.query(AlertEvent).count() == 1

    # Baja a 85%: dentro de la histéresis (umbral 90 - 10), sigue abierta
    db.query(TrafficSample).delete()
    _samples(db, r, hot, rx_bps=8.5e6, tx_bps=1e6, end=NOW + timedelta(minutes=7))
    evaluate_all(db, NOW + timedelta(minutes=7), notify=lambda **kw: notes.append(kw))
    assert db.query(AlertEvent).filter(AlertEvent.resolved_at.is_(None)).count() == 1

    # Baja a 30%: se cierra y avisa la recuperación
    db.query(TrafficSample).delete()
    _samples(db, r, hot, rx_bps=3e6, tx_bps=1e6, end=NOW + timedelta(minutes=13))
    evaluate_all(db, NOW + timedelta(minutes=13), notify=lambda **kw: notes.append(kw))
    assert db.query(AlertEvent).filter(AlertEvent.resolved_at.is_(None)).count() == 0
    assert len(notes) == 2 and "normalizado" in notes[1]["html_text"]
    db.close()


def test_short_window_coverage_does_not_fire():
    db = Session()
    r = _router(db)
    c = _client_with_plan(db, r, "0303")
    db.add(AlertRule(name="r", rule_type="client_high_usage", threshold=90, duration_minutes=10,
                     direction="down", channels=["telegram"]))
    db.commit()
    _samples(db, r, c, rx_bps=10e6, tx_bps=0, minutes=2)  # solo 2 de 10 minutos
    assert evaluate_all(db, NOW, notify=lambda **kw: None)["opened"] == 0
    db.close()


def test_link_saturation_sums_clients_against_router_capacity():
    db = Session()
    r = _router(db, bw_down=20, bw_up=10)
    quiet = _router(db, name="RB-Sin-Capacidad", bw_down=0, bw_up=0)
    a = _client_with_plan(db, r, "0404", down_mbps=20)
    b = _client_with_plan(db, r, "0505", down_mbps=20)
    q = _client_with_plan(db, quiet, "0606", down_mbps=20)
    db.add(AlertRule(name="Saturación", rule_type="link_saturation", threshold=80,
                     duration_minutes=5, direction="both", channels=[]))
    db.commit()
    _samples(db, r, a, rx_bps=9e6, tx_bps=1e6)
    _samples(db, r, b, rx_bps=8e6, tx_bps=1e6)   # 17 de 20 Mbps = 85%
    _samples(db, quiet, q, rx_bps=19e6, tx_bps=1e6)

    notes: list[dict] = []
    evaluate_all(db, NOW, notify=lambda **kw: notes.append(kw))
    events = db.query(AlertEvent).all()
    assert len(events) == 1
    assert events[0].entity_name == "RB-Centro" and events[0].alert_type == "link_saturation"
    assert events[0].details["value"] == pytest.approx(85.0)
    assert notes == []  # sin canales: solo historial
    db.close()


def test_disabling_rule_closes_its_open_events():
    db = Session()
    r = _router(db)
    c = _client_with_plan(db, r, "0707")
    rule = AlertRule(name="r", rule_type="client_high_usage", threshold=50, duration_minutes=5,
                     direction="down", channels=[])
    db.add(rule)
    db.commit()
    _samples(db, r, c, rx_bps=9e6, tx_bps=0)
    evaluate_all(db, NOW, notify=lambda **kw: None)
    assert db.query(AlertEvent).filter(AlertEvent.resolved_at.is_(None)).count() == 1
    rule.enabled = False
    db.commit()
    evaluate_all(db, NOW + timedelta(minutes=1), notify=lambda **kw: None)
    assert db.query(AlertEvent).filter(AlertEvent.resolved_at.is_(None)).count() == 0
    db.close()


# ── API ──────────────────────────────────────────────────────────────────────
def test_rules_crud_events_ack_and_summary(client):
    h = _headers(client)
    db = Session()
    r = _router(db)
    db.commit()
    router_id = str(r.id)
    db.close()

    res = client.post("/api/alerts/rules", headers=h, json={
        "name": "Saturación Centro", "rule_type": "link_saturation", "threshold": 85,
        "duration_minutes": 10, "direction": "down", "router_id": router_id,
        "channels": ["telegram", "telegram", "webhook"],
    })
    assert res.status_code == 201, res.text
    rule = res.json()
    assert rule["router_name"] == "RB-Centro"
    assert rule["channels"] == ["telegram", "webhook"]

    bad = client.post("/api/alerts/rules", headers=h, json={"name": "x", "rule_type": "nope"})
    assert bad.status_code == 422

    upd = client.put(f"/api/alerts/rules/{rule['id']}", headers=h, json={**rule, "threshold": 70})
    assert upd.status_code == 200 and upd.json()["threshold"] == 70
    assert len(client.get("/api/alerts/rules", headers=h).json()) == 1

    db = Session()
    db.add(AlertEvent(alert_type="router_down", severity="critical", entity_type="Router", entity_id=router_id,
                      entity_name="RB-Centro", dedup_key="connectivity:router:x", title="Fuera de línea: RB-Centro",
                      started_at=NOW, last_seen_at=NOW))
    db.add(AlertEvent(alert_type="link_saturation", severity="warning", entity_type="Router", entity_id=router_id,
                      entity_name="RB-Centro", dedup_key="rule:x", title="Viejo", started_at=NOW - timedelta(days=1),
                      last_seen_at=NOW, resolved_at=NOW))
    db.commit()
    db.close()

    active = client.get("/api/alerts/events", headers=h).json()
    assert active["total"] == 1 and active["items"][0]["severity"] == "critical"
    assert client.get("/api/alerts/events?state=resolved", headers=h).json()["total"] == 1
    assert client.get("/api/alerts/events?state=all&search=viejo", headers=h).json()["total"] == 1

    summary = client.get("/api/alerts/summary", headers=h).json()
    assert summary == {"active": 1, "critical": 1, "warning": 0, "unacknowledged": 1, "pending_review": 2}

    ack = client.post(f"/api/alerts/events/{active['items'][0]['id']}/acknowledge", headers=h)
    assert ack.status_code == 200 and ack.json()["acknowledged_by"] == "Admin"
    assert ack.json()["review_status"] == "in_progress"
    assert client.get("/api/alerts/summary", headers=h).json()["unacknowledged"] == 0

    assert client.delete(f"/api/alerts/rules/{rule['id']}", headers=h).status_code == 204
    assert client.get("/api/alerts/rules", headers=h).json() == []


def test_channels_settings_and_test_endpoint(client):
    h = _headers(client)
    res = client.put("/api/alerts/channels", headers=h, json={
        "alert_email_enabled": True, "alert_email_recipients": " noc@isp.ec ",
        "webhook_enabled": True, "webhook_url": "https://hooks.example/abc", "webhook_secret": "k",
    })
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["alert_email_recipients"] == "noc@isp.ec"
    assert body["webhook_secret_set"] is True and "webhook_secret" not in body
    assert body["telegram_ready"] is True and body["smtp_configured"] is False

    assert client.put("/api/alerts/channels", headers=h, json={"webhook_url": "ftp://x"}).status_code == 422

    with patch("app.api.alerts_api.send_via_channel") as mock_send:
        ok = client.post("/api/alerts/channels/test", headers=h, json={"channel": "webhook"})
    assert ok.json()["success"] is True
    assert mock_send.call_args.args[1] == "webhook"

    with patch("app.api.alerts_api.send_via_channel", side_effect=RuntimeError("boom")):
        fail = client.post("/api/alerts/channels/test", headers=h, json={"channel": "email"})
    assert fail.json()["success"] is False and fail.json()["error"] == "boom"

    in_app_test = client.post("/api/alerts/channels/test", headers=h, json={"channel": "ispsetup"})
    assert in_app_test.status_code == 200 and in_app_test.json()["success"] is True


@pytest.mark.asyncio
async def test_unified_notification_matrix_and_user_bell_filter(client):
    from app.schemas.dashboard import StatusCounts
    from app.services.dashboard import build_alerts, get_clients_summary

    h = _headers(client)

    # 1. Leer matriz completa (19 eventos en 5 categorías)
    prefs = client.get("/api/alerts/preferences", headers=h)
    assert prefs.status_code == 200
    body = prefs.json()
    assert body["in_app_enabled"] is True
    assert body["channels_ready"]["ispsetup"] is True
    assert body["channels_ready"]["telegram"] is True
    codes = {e["code"] for e in body["events"]}
    assert {"router_down", "no_internet", "device_cpu", "link_saturation", "overdue_invoices"}.issubset(codes)

    # 2. Activar regla `device_cpu` desde la matriz solo por `ispsetup`, y dejar `no_internet` solo en `ispsetup` (sin Telegram)
    updated = client.put("/api/alerts/preferences", headers=h, json={
        "in_app_enabled": True,
        "events": [
            {"code": "device_cpu", "enabled": True, "channels": ["ispsetup"], "threshold": 85, "duration_minutes": 10, "notify_recovery": True},
            {"code": "no_internet", "enabled": True, "channels": ["ispsetup"], "notify_recovery": True},
        ],
    })
    assert updated.status_code == 200
    rules = client.get("/api/alerts/rules", headers=h).json()
    cpu_rules = [r for r in rules if r["rule_type"] == "device_cpu" and r["router_id"] is None]
    assert len(cpu_rules) == 1
    assert cpu_rules[0]["threshold"] == 85 and cpu_rules[0]["channels"] == ["ispsetup"]

    # 3. `no_internet` sin canal externo registra el AlertEvent para ISPSETUP pero no envía por Telegram,
    #    a menos que un equipo tenga `mode="custom"` con canal `telegram`.
    db = Session()
    r_inherit = Router(
        name="RB-Global", ip="10.0.0.10", api_port=8728, api_username="a",
        password_enc=encrypt_secret("x"), alert_notifications=True,
        alert_config={"mode": "inherit"},
    )
    r_custom = Router(
        name="RB-Custom", ip="10.0.0.11", api_port=8728, api_username="a",
        password_enc=encrypt_secret("x"), alert_notifications=True,
        alert_config={"mode": "custom", "channels": ["telegram"], "notify_no_internet": True, "notify_recovery": True},
    )
    db.add_all([r_inherit, r_custom])
    db.commit()

    sent: list[dict] = []
    res_inh = await evaluate_device_alert(
        db=db, kind="router", device=r_inherit, old_status="online", new_status="no_internet",
        now=NOW, cache=FakeRedis(), dispatch_fn=lambda **kw: sent.append(kw),
    )
    assert res_inh["sent"] is False
    assert db.query(AlertEvent).filter_by(entity_id=str(r_inherit.id), alert_type="no_internet").count() == 1

    res_cus = await evaluate_device_alert(
        db=db, kind="router", device=r_custom, old_status="online", new_status="no_internet",
        now=NOW, cache=FakeRedis(), dispatch_fn=lambda **kw: sent.append(kw),
    )
    assert res_cus["sent"] is True
    assert sent[-1]["channels"] == ["telegram"]

    # 4. Filtro personal de campana por usuario
    my_res = client.put("/api/alerts/my-preferences", headers=h, json={
        "muted_categories": ["connectivity"],
        "muted_events": [],
    })
    assert my_res.status_code == 200 and my_res.json()["muted_categories"] == ["connectivity"]

    db.expire_all()
    admin_user = db.query(User).filter_by(email="admin@test.com").first()
    r_counts = StatusCounts(total=1, online=0, offline=1, tunnel_down=0, degraded=0, no_internet=0, unknown=0)
    empty_lb = StatusCounts(total=0, online=0, offline=0, tunnel_down=0, degraded=0, no_internet=0, unknown=0)
    c_sum = get_clients_summary(db, NOW)

    # Sin filtro de usuario aparece routers_down; con categoría connectivity silenciada por el usuario no aparece
    assert any(a.code == "routers_down" for a in build_alerts(db, r_counts, empty_lb, c_sum, None, NOW))
    assert not any(a.code == "routers_down" for a in build_alerts(db, r_counts, empty_lb, c_sum, None, NOW, user=admin_user))
    db.close()
