"""
Fase 2 de docs/PLAN_INSTALACION_SERVICIOS.md: cambios de precio y velocidad de planes y servicios con modo de
aplicación (inmediato, al terminar el ciclo, en una fecha, solo clientes nuevos).
"""
import uuid
from datetime import date, datetime, timedelta
from unittest.mock import AsyncMock

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core import database as db_module
from app.core.database import Base
from app.core.deps import get_db
from app.core.security import hash_password
from app.main import app
from app.models.client import Client
from app.models.client import client_custom_services_association as client_services
from app.models.client_plan import ClientPlan
from app.models.custom_service import CustomService
from app.models.plan import Plan
from app.models.plan_change import PlanChange
from app.models.router import Router
from app.models.system_settings import SystemSettings
from app.models.user import User
from app.services import plan_changes, plan_sync
from app.services.billing_cycle import (
    advance_period,
    compute_invoice_amount,
    current_period_bounds,
    generate_invoice_for_client,
)

engine_test = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine_test)


def override_get_db():
    db = TestingSessionLocal()
    try:
        yield db
    finally:
        db.close()


@pytest.fixture(autouse=True)
def setup_db(monkeypatch):
    monkeypatch.setattr(db_module, "engine", engine_test)
    monkeypatch.setattr(db_module, "SessionLocal", TestingSessionLocal)
    redis = AsyncMock()
    redis.get = AsyncMock(return_value=None)
    monkeypatch.setattr("app.api.auth.sessions_client", redis)
    Base.metadata.create_all(bind=engine_test)
    db = TestingSessionLocal()
    db.add(User(name="Admin", email="admin@test.com", hashed_password=hash_password("adminpass123"),
                role="admin", active=True))
    db.add(SystemSettings(fiscal_tax_rate=15, billing_generation_mode="fixed_day", billing_default_payment_day=1))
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


@pytest.fixture
def router_sync(monkeypatch):
    """Registra las sincronizaciones con MikroTik y las corre en línea (sin Celery)."""
    calls = []
    monkeypatch.setattr("app.services.plan_changes.sync_plan_to_routers",
                        lambda db, plan, old_name=None: calls.append(plan.speed_down_kbps) or plan_sync.PlanSyncResult(
                            static_synced=1))
    monkeypatch.setattr("app.services.plan_changes._enqueue",
                        lambda change_id: plan_changes.run_change(TestingSessionLocal(), change_id))
    return calls


def _headers(client: TestClient) -> dict:
    token = client.post("/api/auth/login", json={"email": "admin@test.com", "password": "adminpass123"}).json()
    return {"Authorization": f"Bearer {token['access_token']}"}


def _plan(client, h, **kw) -> dict:
    body = {"name": "Fibra 50M", "price": 20.0, "speed_down_kbps": 50000, "speed_up_kbps": 25000, **kw}
    resp = client.post("/api/plans", headers=h, json=body)
    assert resp.status_code == 201, resp.text
    return resp.json()


def _router(db) -> Router:
    router = db.query(Router).first()
    if router is None:
        router = Router(name="R1", ip="10.0.0.1", api_port=8728, api_username="admin", password_enc="x", active=True)
        db.add(router)
        db.flush()
    return router


def _client(db, plan_id, i=0, estado="activo", **kw) -> Client:
    c = Client(full_name=f"Cliente {i}", cedula=f"17240248{i}8", phone="0999999999", address="Quito",
               router_id=_router(db).id, access_method="pppoe", active=estado == "activo",
               billing_start=datetime(2020, 1, 1), **kw)
    db.add(c)
    db.flush()
    db.add(ClientPlan(cliente_id=c.id, plan_id=uuid.UUID(str(plan_id)), estado=estado))
    db.commit()
    return c


def _periods(db, c) -> tuple[str, str, date]:
    """(periodo actual, periodo siguiente, inicio del siguiente) del cliente."""
    cfg = db.query(SystemSettings).first()
    start, end = current_period_bounds(c, cfg, datetime.now())
    current = start.strftime("%m/%Y")
    return current, advance_period(current), end.date()


def _amount(db, client_id, plan_id, period) -> float:
    db.expire_all()
    c = db.get(Client, client_id)
    plan = db.get(Plan, uuid.UUID(str(plan_id)))
    return compute_invoice_amount(c, plan, db.query(SystemSettings).first(), period)[0]


def _client_plan(db, client_id) -> ClientPlan:
    db.expire_all()
    return db.query(ClientPlan).filter(ClientPlan.cliente_id == client_id).one()


# ── Modos ─────────────────────────────────────────────────────────────────────────────────────


def test_immediate_price_change_applies_to_everyone(client):
    h = _headers(client)
    plan = _plan(client, h)
    db = TestingSessionLocal()
    c = _client(db, plan["id"])
    current, _, _ = _periods(db, c)

    resp = client.put(f"/api/plans/{plan['id']}", headers=h, json={"price": 25, "apply_mode": "immediate"})
    assert resp.status_code == 200 and resp.json()["price"] == 25
    assert _amount(db, c.id, plan["id"], current) == 25
    change = db.query(PlanChange).one()
    assert change.apply_mode == "immediate" and change.status == "applied"
    assert change.old_values == {"price": 20.0} and change.new_values == {"price": 25.0}
    assert change.affected_count == 1 and change.locked_count == 0
    db.close()


def test_without_mode_the_api_keeps_the_immediate_behaviour(client):
    h = _headers(client)
    plan = _plan(client, h)
    db = TestingSessionLocal()
    c = _client(db, plan["id"])
    current, _, _ = _periods(db, c)
    client.put(f"/api/plans/{plan['id']}", headers=h, json={"price": 25})
    assert _amount(db, c.id, plan["id"], current) == 25
    db.close()


def test_next_cycle_keeps_old_price_until_next_period(client):
    h = _headers(client)
    plan = _plan(client, h)
    db = TestingSessionLocal()
    c = _client(db, plan["id"])
    current, following, next_start = _periods(db, c)

    resp = client.put(f"/api/plans/{plan['id']}", headers=h, json={"price": 25, "apply_mode": "next_cycle"})
    assert resp.status_code == 200
    assert resp.json()["price"] == 25                         # clientes nuevos: precio nuevo desde ya

    cp = _client_plan(db, c.id)
    assert float(cp.agreed_price) == 20
    assert cp.price_locked_until.date() == next_start
    assert _amount(db, c.id, plan["id"], current) == 20      # periodo en curso: precio anterior
    assert _amount(db, c.id, plan["id"], following) == 25    # siguiente periodo: precio nuevo

    # Al facturar el periodo siguiente, el precio pactado vencido se borra.
    cfg = db.query(SystemSettings).first()
    invoice = generate_invoice_for_client(db, db.get(Client, c.id), db.get(Plan, uuid.UUID(plan["id"])), cfg,
                                          datetime.now(), period=following)
    db.commit()
    assert float(invoice.amount) == 25
    cp = _client_plan(db, c.id)
    assert cp.agreed_price is None and cp.price_locked_until is None
    db.close()


def test_new_client_after_next_cycle_change_pays_new_price(client):
    h = _headers(client)
    plan = _plan(client, h)
    client.put(f"/api/plans/{plan['id']}", headers=h, json={"price": 25, "apply_mode": "next_cycle"})
    db = TestingSessionLocal()
    c = _client(db, plan["id"], i=5)
    current, _, _ = _periods(db, c)
    assert _amount(db, c.id, plan["id"], current) == 25
    db.close()


def test_new_clients_only_locks_old_price_until_date(client):
    h = _headers(client)
    plan = _plan(client, h)
    db = TestingSessionLocal()
    c = _client(db, plan["id"])
    current, _, _ = _periods(db, c)
    until = date.today() + timedelta(days=200)

    resp = client.put(f"/api/plans/{plan['id']}", headers=h, json={
        "price": 30, "apply_mode": "new_clients_only", "price_locked_until": until.isoformat(),
    })
    assert resp.status_code == 200
    cp = _client_plan(db, c.id)
    assert float(cp.agreed_price) == 20 and cp.price_locked_until.date() == until
    assert _amount(db, c.id, plan["id"], current) == 20
    change = db.query(PlanChange).one()
    assert change.locked_count == 1 and change.price_locked_until == until
    db.close()


def test_new_clients_only_defaults_to_twelve_months_and_rejects_past_dates(client):
    h = _headers(client)
    plan = _plan(client, h)
    db = TestingSessionLocal()
    c = _client(db, plan["id"])
    past = client.put(f"/api/plans/{plan['id']}", headers=h, json={
        "price": 30, "apply_mode": "new_clients_only", "price_locked_until": date.today().isoformat(),
    })
    assert past.status_code == 422
    client.put(f"/api/plans/{plan['id']}", headers=h, json={"price": 30, "apply_mode": "new_clients_only"})
    assert _client_plan(db, c.id).price_locked_until.date() == plan_changes.default_lock_until()
    db.close()


def test_scheduled_change_waits_for_its_date_and_blocks_another(client, router_sync):
    h = _headers(client)
    plan = _plan(client, h)
    db = TestingSessionLocal()
    _client(db, plan["id"])
    day = date.today() + timedelta(days=10)

    resp = client.put(f"/api/plans/{plan['id']}", headers=h, json={
        "price": 25, "speed_down_kbps": 80000, "description": "Nueva", "apply_mode": "scheduled",
        "effective_at": day.isoformat(),
    })
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data["price"] == 20 and data["speed_down_kbps"] == 50000   # aún no cambia
    assert data["description"] == "Nueva"                              # lo demás sí, en el acto
    assert router_sync == []

    again = client.put(f"/api/plans/{plan['id']}", headers=h, json={"price": 27, "apply_mode": "immediate"})
    assert again.status_code == 409

    assert plan_changes.apply_due_changes(db, today=day - timedelta(days=1)) == 0
    assert plan_changes.apply_due_changes(db, today=day) == 1
    db.expire_all()
    p = db.get(Plan, uuid.UUID(plan["id"]))
    assert float(p.price) == 25 and p.speed_down_kbps == 80000 and p.speed_down_mbps == 80
    assert router_sync == [80000]
    change = db.query(PlanChange).one()
    assert change.status == "applied" and change.old_values == {"price": 20.0, "speed_down_kbps": 50000.0}
    db.close()


def test_scheduled_change_needs_a_future_date(client):
    h = _headers(client)
    plan = _plan(client, h)
    for body in ({"price": 25, "apply_mode": "scheduled"},
                 {"price": 25, "apply_mode": "scheduled", "effective_at": date.today().isoformat()}):
        assert client.put(f"/api/plans/{plan['id']}", headers=h, json=body).status_code == 422


def test_cancel_scheduled_change(client, router_sync):
    h = _headers(client)
    plan = _plan(client, h)
    day = date.today() + timedelta(days=3)
    client.put(f"/api/plans/{plan['id']}", headers=h, json={
        "price": 25, "apply_mode": "scheduled", "effective_at": day.isoformat(),
    })
    changes = client.get("/api/plan-changes", headers=h, params={"target_id": plan["id"], "open_only": True}).json()
    assert len(changes) == 1 and changes[0]["status"] == "scheduled" and changes[0]["target_name"] == "Fibra 50M"

    resp = client.post(f"/api/plan-changes/{changes[0]['id']}/cancel", headers=h)
    assert resp.status_code == 200 and resp.json()["status"] == "cancelled"
    assert client.post(f"/api/plan-changes/{changes[0]['id']}/cancel", headers=h).status_code == 409

    db = TestingSessionLocal()
    assert plan_changes.apply_due_changes(db, today=day) == 0
    assert float(db.get(Plan, uuid.UUID(plan["id"])).price) == 20
    db.close()
    # Ya cancelado, se puede programar otro.
    resp = client.put(f"/api/plans/{plan['id']}", headers=h, json={"price": 22, "apply_mode": "immediate"})
    assert resp.status_code == 200


def test_speed_change_syncs_in_background_with_progress(client, router_sync):
    h = _headers(client)
    plan = _plan(client, h)
    db = TestingSessionLocal()
    _client(db, plan["id"])
    resp = client.put(f"/api/plans/{plan['id']}", headers=h, json={
        "speed_down_kbps": 60000, "price": 22, "apply_mode": "next_cycle",
    })
    assert resp.status_code == 200
    # En next_cycle la velocidad se aplica a todos ya (MikroTik comparte el perfil del plan).
    assert router_sync == [60000]
    change = db.query(PlanChange).one()
    assert change.status == "applied" and change.synced_count == 1
    assert change.new_values == {"speed_down_kbps": 60000.0, "price": 22.0}
    db.close()


def test_plan_without_clients_creates_no_change_record(client, router_sync):
    h = _headers(client)
    plan = _plan(client, h)
    client.put(f"/api/plans/{plan['id']}", headers=h, json={"price": 25, "speed_down_kbps": 70000,
                                                             "apply_mode": "next_cycle"})
    db = TestingSessionLocal()
    assert db.query(PlanChange).count() == 0 and router_sync == []
    db.close()


# ── Casos particulares ────────────────────────────────────────────────────────────────────────


def test_suspended_clients_also_keep_old_price(client):
    h = _headers(client)
    plan = _plan(client, h)
    db = TestingSessionLocal()
    c = _client(db, plan["id"], estado="suspendido")
    client.put(f"/api/plans/{plan['id']}", headers=h, json={"price": 25, "apply_mode": "next_cycle"})
    assert float(_client_plan(db, c.id).agreed_price) == 20
    db.close()


def test_client_with_own_agreed_price_is_not_touched(client):
    h = _headers(client)
    plan = _plan(client, h)
    db = TestingSessionLocal()
    c = _client(db, plan["id"])
    cp = _client_plan(db, c.id)
    special_until = datetime.now() + timedelta(days=400)
    cp.agreed_price, cp.price_locked_until = 15, special_until
    db.commit()
    current, _, _ = _periods(db, c)

    client.put(f"/api/plans/{plan['id']}", headers=h, json={"price": 25, "apply_mode": "new_clients_only"})
    cp = _client_plan(db, c.id)
    assert float(cp.agreed_price) == 15 and cp.price_locked_until.date() == special_until.date()
    assert _amount(db, c.id, plan["id"], current) == 15
    assert db.query(PlanChange).one().locked_count == 0
    db.close()


def test_client_with_pending_own_plan_change_keeps_it(client):
    h = _headers(client)
    plan = _plan(client, h)
    other = _plan(client, h, name="Fibra 100M", price=35)
    db = TestingSessionLocal()
    c = _client(db, plan["id"])
    c = db.get(Client, c.id)
    c.pending_plan_id = uuid.UUID(other["id"])
    db.commit()

    client.put(f"/api/plans/{plan['id']}", headers=h, json={"price": 25, "apply_mode": "next_cycle"})
    db.expire_all()
    assert str(db.get(Client, c.id).pending_plan_id) == other["id"]
    assert float(_client_plan(db, c.id).agreed_price) == 20
    db.close()


def test_tax_mode_change_keeps_the_same_total(client):
    h = _headers(client)
    plan = _plan(client, h)                     # $20 con IVA incluido
    db = TestingSessionLocal()
    c = _client(db, plan["id"])
    current, _, _ = _periods(db, c)
    client.put(f"/api/plans/{plan['id']}", headers=h, json={
        "price": 20, "price_includes_tax": False, "apply_mode": "next_cycle",
    })
    cp = _client_plan(db, c.id)
    assert float(cp.agreed_price) == pytest.approx(17.39, abs=0.01)   # base sin IVA del precio anterior
    assert _amount(db, c.id, plan["id"], current) == pytest.approx(20, abs=0.01)
    db.close()


def test_preview_reports_clients_and_monthly_income(client):
    h = _headers(client)
    plan = _plan(client, h)
    db = TestingSessionLocal()
    _client(db, plan["id"], i=1)
    _client(db, plan["id"], i=2, estado="suspendido")
    c3 = _client(db, plan["id"], i=3)
    cp = _client_plan(db, c3.id)
    cp.agreed_price, cp.price_locked_until = 10, datetime.now() + timedelta(days=30)
    db.commit()
    db.close()

    resp = client.post(f"/api/plans/{plan['id']}/change-preview", headers=h, json={"price": 25})
    assert resp.status_code == 200
    data = resp.json()
    assert data["affected"] == 3 and data["with_agreed_price"] == 1
    assert data["monthly_before"] == 50 and data["monthly_after"] == 60
    assert data["price_changed"] is True and data["speed_changed"] is False
    assert data["pending_scheduled"] is False


def test_writes_and_preview_are_admin_only(client):
    h = _headers(client)
    plan = _plan(client, h)
    db = TestingSessionLocal()
    db.add(User(name="Tec", email="tec@test.com", hashed_password=hash_password("tecnicopass123"),
                role="technician", active=True))
    db.commit()
    db.close()
    token = client.post("/api/auth/login", json={"email": "tec@test.com", "password": "tecnicopass123"}).json()
    th = {"Authorization": f"Bearer {token['access_token']}"}
    assert client.post(f"/api/plans/{plan['id']}/change-preview", headers=th, json={"price": 5}).status_code == 403
    assert client.get("/api/plan-changes", headers=th).status_code == 200


# ── Servicios adicionales ─────────────────────────────────────────────────────────────────────


def test_service_next_cycle_keeps_old_unit_price(client):
    h = _headers(client)
    plan = _plan(client, h)
    svc = client.post("/api/custom-services", headers=h, json={"name": "IP fija", "price": 5,
                                                                 "category": "addon"}).json()
    db = TestingSessionLocal()
    c = _client(db, plan["id"])
    db.get(Client, c.id).custom_services.append(db.get(CustomService, uuid.UUID(svc["id"])))
    db.commit()
    current, following, next_start = _periods(db, c)

    resp = client.put(f"/api/custom-services/{svc['id']}", headers=h, json={"price": 8, "apply_mode": "next_cycle"})
    assert resp.status_code == 200 and resp.json()["price"] == 8
    unit, until = db.execute(select(client_services.c.unit_price, client_services.c.price_locked_until)).one()
    assert float(unit) == 5 and until.date() == next_start
    assert _amount(db, c.id, plan["id"], current) == 25        # 20 + 5
    assert _amount(db, c.id, plan["id"], following) == 28      # 20 + 8

    preview = client.post(f"/api/custom-services/{svc['id']}/change-preview", headers=h, json={"price": 10}).json()
    assert preview["affected"] == 1 and preview["with_agreed_price"] == 1
    db.close()


def test_service_scheduled_price_change(client):
    h = _headers(client)
    svc = client.post("/api/custom-services", headers=h, json={"name": "Router", "price": 3,
                                                                 "category": "equipment_rental"}).json()
    day = date.today() + timedelta(days=5)
    resp = client.put(f"/api/custom-services/{svc['id']}", headers=h, json={
        "price": 4, "apply_mode": "scheduled", "effective_at": day.isoformat(),
    })
    assert resp.status_code == 200 and resp.json()["price"] == 3
    db = TestingSessionLocal()
    assert plan_changes.apply_due_changes(db, today=day) == 1
    db.expire_all()
    assert float(db.get(CustomService, uuid.UUID(svc["id"])).price) == 4
    db.close()
