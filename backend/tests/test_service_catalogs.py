"""
Fase 1 de docs/PLAN_INSTALACION_SERVICIOS.md: catálogo ampliado de planes, instalaciones, promociones y
servicios adicionales; tasa de impuesto propia por ítem y sincronización de planes con MikroTik (PPPoE).
"""
from datetime import date, datetime
from unittest.mock import AsyncMock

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
from app.models.client_plan import ClientPlan
from app.models.custom_service import CustomService
from app.models.plan import Plan
from app.models.pppoe_profile import PPPoEProfile
from app.models.pppoe_secret import PPPoESecret
from app.models.promotion import Promotion
from app.models.router import Router
from app.models.system_settings import SystemSettings
from app.models.user import User
from app.services import plan_sync
from app.services.billing_cycle import build_invoice_items, compute_invoice_amount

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
    db.add(User(name="Tecnico", email="tec@test.com", hashed_password=hash_password("tecnicopass123"),
                role="technician", active=True))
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


def _headers(client: TestClient, email="admin@test.com", password="adminpass123") -> dict:
    token = client.post("/api/auth/login", json={"email": email, "password": password}).json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


PLAN = {"name": "Fibra 50M", "price": 25.0, "speed_down_kbps": 50000, "speed_up_kbps": 25000}


# ── Planes ────────────────────────────────────────────────────────────────────────────────────


def test_plan_catalog_fields_defaults_and_values(client):
    h = _headers(client)
    created = client.post("/api/plans", headers=h, json=PLAN).json()
    assert created["status"] == "active"
    assert created["category"] == "residential"
    assert created["medium"] is None and created["tax_rate"] is None and created["highlight"] is False

    inst = client.post("/api/installation-types", headers=h, json={"name": "Instalación fibra", "price": 60}).json()
    resp = client.post("/api/plans", headers=h, json={
        **PLAN, "name": "Empresa 100M", "status": "hidden", "category": "business", "medium": "fiber",
        "commitment_months": 12, "default_installation_type_id": inst["id"], "reconnection_fee": 5,
        "tax_rate": 15, "sri_code": "INT-100", "sort_order": 2, "highlight": True,
    })
    assert resp.status_code == 201, resp.text
    data = resp.json()
    assert data["status"] == "hidden" and data["commitment_months"] == 12
    assert data["default_installation_type_name"] == "Instalación fibra"
    assert data["reconnection_fee"] == 5 and data["tax_rate"] == 15


def test_plan_rejects_invalid_values(client):
    h = _headers(client)
    assert client.post("/api/plans", headers=h, json={**PLAN, "status": "deleted"}).status_code == 422
    assert client.post("/api/plans", headers=h, json={**PLAN, "commitment_months": 0}).status_code == 422
    missing = "00000000-0000-0000-0000-000000000000"
    resp = client.post("/api/plans", headers=h, json={**PLAN, "default_installation_type_id": missing})
    assert resp.status_code == 422


def test_plan_update_status_and_ignores_null_for_required_fields(client):
    h = _headers(client)
    plan_id = client.post("/api/plans", headers=h, json=PLAN).json()["id"]
    resp = client.put(f"/api/plans/{plan_id}", headers=h, json={"status": "discontinued", "category": None})
    assert resp.status_code == 200
    assert resp.json()["status"] == "discontinued"
    assert resp.json()["category"] == "residential"


def test_plan_update_syncs_routers_only_for_network_changes(client, monkeypatch):
    calls = []
    monkeypatch.setattr("app.services.plan_changes.sync_plan_to_routers",
                        lambda db, plan, old_name=None: calls.append(old_name) or plan_sync.PlanSyncResult())
    # Sin Celery: la sincronización corre en línea.
    monkeypatch.setattr("app.services.plan_changes._enqueue", lambda change_id: (_ for _ in ()).throw(RuntimeError()))
    h = _headers(client)
    plan_id = client.post("/api/plans", headers=h, json=PLAN).json()["id"]
    db = TestingSessionLocal()
    _pppoe_setup(db, db.get(Plan, __import__("uuid").UUID(plan_id)))
    db.close()

    client.put(f"/api/plans/{plan_id}", headers=h, json={"price": 30, "status": "hidden", "description": "x"})
    assert calls == []
    client.put(f"/api/plans/{plan_id}", headers=h, json={"speed_down_kbps": 60000})
    client.put(f"/api/plans/{plan_id}", headers=h, json={"name": "Fibra 60M"})
    assert calls == ["Fibra 50M", "Fibra 50M"]


def test_plans_are_listed_by_sort_order_then_price(client):
    h = _headers(client)
    client.post("/api/plans", headers=h, json={**PLAN, "name": "Barato", "price": 10, "sort_order": 5})
    client.post("/api/plans", headers=h, json={**PLAN, "name": "Caro", "price": 90, "sort_order": 1})
    client.post("/api/plans", headers=h, json={**PLAN, "name": "Medio", "price": 40, "sort_order": 1})
    assert [p["name"] for p in client.get("/api/plans", headers=h).json()] == ["Medio", "Caro", "Barato"]


# ── Sincronización de planes con MikroTik ─────────────────────────────────────────────────────


def _pppoe_setup(db, plan: Plan):
    router = Router(name="R1", ip="10.0.0.1", api_port=8728, api_username="admin", password_enc="x", active=True)
    db.add(router)
    db.flush()
    profile = PPPoEProfile(name=plan.name, router_id=router.id)
    db.add(profile)
    db.flush()
    clients = []
    for i, active in enumerate((True, False)):
        c = Client(full_name=f"Cliente {i}", cedula=f"17240248{i}8", phone="0999999999", address="Quito",
                   router_id=router.id, access_method="pppoe", active=active)
        db.add(c)
        db.flush()
        db.add(PPPoESecret(client_id=c.id, ppp_username=f"user{i}", ppp_password=encrypt_secret("pw"),
                           router_id=router.id, profile_id=profile.id))
        db.add(ClientPlan(cliente_id=c.id, plan_id=plan.id, estado="activo" if active else "suspendido"))
        clients.append(c)
    db.commit()
    return router, profile, clients


@pytest.fixture
def mikrotik(monkeypatch):
    calls = {"profile": [], "secret": []}
    monkeypatch.setattr("app.services.router.pppoe.sync_pppoe_profile_in_router",
                        lambda router, plan: calls["profile"].append(plan.name) or plan.name)
    monkeypatch.setattr("app.services.router.pppoe.sync_pppoe_secret_in_router",
                        lambda **kw: calls["secret"].append(kw))
    return calls


def test_plan_sync_updates_pppoe_profile_on_speed_change(mikrotik):
    db = TestingSessionLocal()
    plan = Plan(name="Fibra 50M", speed_down_mbps=50, speed_up_mbps=25, speed_down_kbps=50000,
                speed_up_kbps=25000, price=25)
    db.add(plan)
    db.flush()
    _pppoe_setup(db, plan)

    plan.speed_down_kbps, plan.speed_down_mbps = 80000, 80
    result = plan_sync.sync_plan_to_routers(db, plan, old_name="Fibra 50M")

    assert mikrotik["profile"] == ["Fibra 50M"]          # un perfil por router, no por cliente
    assert mikrotik["secret"] == []                       # mismo perfil: no hace falta tocar los secrets
    assert result.pppoe_routers_synced == 1
    assert db.query(PPPoEProfile).one().speed_down_mbps == 80
    db.close()


def test_plan_sync_moves_pppoe_secrets_when_plan_is_renamed(mikrotik):
    db = TestingSessionLocal()
    plan = Plan(name="Fibra 50M", speed_down_mbps=50, speed_up_mbps=25, speed_down_kbps=50000,
                speed_up_kbps=25000, price=25)
    db.add(plan)
    db.flush()
    _, profile, clients = _pppoe_setup(db, plan)

    plan.name = "Fibra 50 Hogar"
    result = plan_sync.sync_plan_to_routers(db, plan, old_name="Fibra 50M")

    assert mikrotik["profile"] == ["Fibra 50 Hogar"]
    assert {c["profile_name"] for c in mikrotik["secret"]} == {"Fibra 50 Hogar"}
    # El suspendido sigue deshabilitado en el router.
    assert {c["username"]: c["disabled"] for c in mikrotik["secret"]} == {"user0": False, "user1": True}
    assert result.pppoe_secrets_synced == 2
    assert db.query(PPPoEProfile).one().name == "Fibra 50 Hogar"   # se renombra, no se duplica
    db.close()


def test_plan_sync_errors_do_not_stop_other_clients(monkeypatch):
    monkeypatch.setattr("app.services.router.pppoe.sync_pppoe_profile_in_router", lambda router, plan: plan.name)

    def flaky(**kw):
        if kw["username"] == "user0":
            raise RuntimeError("timeout")

    monkeypatch.setattr("app.services.router.pppoe.sync_pppoe_secret_in_router", flaky)
    db = TestingSessionLocal()
    plan = Plan(name="A", speed_down_mbps=5, speed_up_mbps=5, speed_down_kbps=5000, speed_up_kbps=5000, price=10)
    db.add(plan)
    db.flush()
    _pppoe_setup(db, plan)
    plan.name = "B"
    result = plan_sync.sync_plan_to_routers(db, plan, old_name="A")
    assert result.pppoe_secrets_synced == 1 and len(result.errors) == 1
    db.close()


# ── Instalaciones ─────────────────────────────────────────────────────────────────────────────


def test_installation_types_crud_and_rules(client):
    h = _headers(client)
    paid = client.post("/api/installation-types", headers=h, json={"name": "Fibra", "price": 60})
    assert paid.status_code == 201 and paid.json()["mode"] == "paid"
    assert paid.json()["early_termination_mode"] == "prorated"

    # Gratis sin permanencia: no.
    resp = client.post("/api/installation-types", headers=h,
                       json={"name": "Gratis", "mode": "free_commitment", "price": 60})
    assert resp.status_code == 422
    # Cargo fijo sin valor: no.
    resp = client.post("/api/installation-types", headers=h, json={
        "name": "Gratis", "mode": "free_commitment", "price": 60, "commitment_months": 12,
        "early_termination_mode": "fixed",
    })
    assert resp.status_code == 422
    free = client.post("/api/installation-types", headers=h, json={
        "name": "Gratis 12m", "mode": "free_commitment", "price": 60, "commitment_months": 12,
    })
    assert free.status_code == 201

    # Editar sin dejarla inválida.
    resp = client.put(f"/api/installation-types/{free.json()['id']}", headers=h, json={"commitment_months": None})
    assert resp.status_code == 422
    resp = client.put(f"/api/installation-types/{free.json()['id']}", headers=h, json={"price": 80})
    assert resp.status_code == 200 and resp.json()["price"] == 80

    assert client.post("/api/installation-types", headers=h, json={"name": "Fibra", "price": 1}).status_code == 409
    assert len(client.get("/api/installation-types", headers=h).json()) == 2


def test_installation_type_delete_clears_plan_default(client):
    h = _headers(client)
    inst = client.post("/api/installation-types", headers=h, json={"name": "Fibra", "price": 60}).json()
    plan = client.post("/api/plans", headers=h, json={**PLAN, "default_installation_type_id": inst["id"]}).json()
    assert client.get("/api/installation-types", headers=h).json()[0]["plans_using"] == 1

    assert client.delete(f"/api/installation-types/{inst['id']}", headers=h).status_code == 204
    assert client.get(f"/api/plans/{plan['id']}", headers=h).json()["default_installation_type_id"] is None


def test_catalogs_are_admin_only_for_writes(client):
    h = _headers(client, "tec@test.com", "tecnicopass123")
    assert client.get("/api/installation-types", headers=h).status_code == 200
    assert client.get("/api/promotions", headers=h).status_code == 200
    assert client.post("/api/installation-types", headers=h, json={"name": "X1", "price": 1}).status_code == 403
    assert client.post("/api/promotions", headers=h,
                       json={"name": "X1", "discount_type": "percent", "value": 10}).status_code == 403


# ── Promociones ───────────────────────────────────────────────────────────────────────────────


def test_promotions_crud_with_plans_and_code(client):
    h = _headers(client)
    plan = client.post("/api/plans", headers=h, json=PLAN).json()
    resp = client.post("/api/promotions", headers=h, json={
        "name": "Navidad 2026", "discount_type": "percent", "value": 50, "duration_months": 3,
        "code": " navidad26 ", "valid_from": "2026-12-01", "valid_to": "2027-01-15",
        "commitment_months": 12, "plan_ids": [plan["id"]],
    })
    assert resp.status_code == 201, resp.text
    promo = resp.json()
    assert promo["code"] == "NAVIDAD26"
    assert promo["plan_ids"] == [plan["id"]]
    assert promo["redemptions"] == 0

    resp = client.put(f"/api/promotions/{promo['id']}", headers=h, json={"plan_ids": [], "value": 40})
    assert resp.status_code == 200
    assert resp.json()["plan_ids"] == [] and resp.json()["value"] == 40

    dup = client.post("/api/promotions", headers=h,
                      json={"name": "Otra", "discount_type": "percent", "value": 10, "code": "NAVIDAD26"})
    assert dup.status_code == 409 and "código" in dup.json()["detail"]


@pytest.mark.parametrize("body", [
    {"discount_type": "percent", "value": 120},
    {"discount_type": "percent"},
    {"discount_type": "fixed_amount", "value": 0},
    {"discount_type": "free_months"},
    {"discount_type": "free_months", "duration_months": 1, "applies_to": "installation"},
    {"discount_type": "percent", "value": 10, "valid_from": "2027-02-01", "valid_to": "2027-01-01"},
])
def test_promotion_validation(client, body):
    resp = client.post("/api/promotions", headers=_headers(client), json={"name": "Promo", **body})
    assert resp.status_code == 422


def test_promotion_fixed_price_zero_and_free_months_are_valid(client):
    h = _headers(client)
    assert client.post("/api/promotions", headers=h, json={
        "name": "IP fija gratis", "discount_type": "fixed_price", "value": 0, "applies_to": "services",
    }).status_code == 201
    assert client.post("/api/promotions", headers=h, json={
        "name": "1 mes gratis", "discount_type": "free_months", "duration_months": 1,
    }).status_code == 201


def test_promotion_availability_and_delete_guard(client):
    db = TestingSessionLocal()
    promo = Promotion(name="Cupo", discount_type="percent", value=10, valid_from=date(2026, 12, 1),
                      valid_to=date(2026, 12, 31), max_redemptions=2, redemptions=2)
    db.add(promo)
    db.commit()
    assert promo.is_available(date(2026, 12, 10)) is False          # sin cupo
    promo.redemptions = 1
    assert promo.is_available(date(2026, 12, 10)) is True
    assert promo.is_available(date(2027, 1, 2)) is False             # fuera de vigencia
    db.commit()
    promo_id = str(promo.id)
    db.close()

    resp = client.delete(f"/api/promotions/{promo_id}", headers=_headers(client))
    assert resp.status_code == 409


# ── Servicios adicionales ─────────────────────────────────────────────────────────────────────


def test_custom_service_category_drives_recurring(client):
    h = _headers(client)
    visit = client.post("/api/custom-services", headers=h,
                        json={"name": "Visita técnica", "price": 10, "category": "one_time"}).json()
    assert visit["recurring"] is False
    legacy = client.post("/api/custom-services", headers=h,
                         json={"name": "Instalación", "price": 30, "recurring": False}).json()
    assert legacy["category"] == "one_time"
    rental = client.post("/api/custom-services", headers=h, json={
        "name": "Router en alquiler", "price": 3, "category": "equipment_rental", "tax_rate": 0, "sri_code": "ALQ-01",
    }).json()
    assert rental["recurring"] is True and rental["tax_rate"] == 0

    resp = client.put(f"/api/custom-services/{visit['id']}", headers=h, json={"category": "addon"})
    assert resp.json()["recurring"] is True
    resp = client.put(f"/api/custom-services/{visit['id']}", headers=h, json={"recurring": False})
    assert resp.json()["category"] == "one_time"


def test_custom_service_in_use_cannot_be_deleted(client):
    h = _headers(client)
    service = client.post("/api/custom-services", headers=h, json={"name": "IP fija", "price": 5}).json()
    db = TestingSessionLocal()
    router = Router(name="R1", ip="10.0.0.1", api_port=8728, api_username="admin", password_enc="x", active=True)
    db.add(router)
    db.flush()
    c = Client(full_name="Cliente", cedula="1724024888", phone="0999999999", address="Quito",
               router_id=router.id, access_method="static", active=True)
    c.custom_services.append(db.get(CustomService, __import__("uuid").UUID(service["id"])))
    db.add(c)
    db.commit()
    db.close()

    assert client.get("/api/custom-services", headers=h).json()[0]["clients_count"] == 1
    resp = client.delete(f"/api/custom-services/{service['id']}", headers=h)
    assert resp.status_code == 409


# ── Tasa de impuesto propia en la factura ─────────────────────────────────────────────────────


def test_invoice_items_use_item_tax_rate_over_global():
    db = TestingSessionLocal()
    router = Router(name="R1", ip="10.0.0.1", api_port=8728, api_username="admin", password_enc="x", active=True)
    plan = Plan(name="Plan", speed_down_mbps=10, speed_up_mbps=5, speed_down_kbps=10000, speed_up_kbps=5000,
                price=20, price_includes_tax=False, tax_rate=0)
    service = CustomService(name="IP fija", price=10, price_includes_tax=False, category="addon", recurring=True)
    db.add_all([router, plan, service])
    db.flush()
    c = Client(full_name="Cliente", cedula="1724024888", phone="0999999999", address="Quito",
               router_id=router.id, access_method="static", active=True, created_at=datetime(2026, 1, 1))
    c.custom_services.append(service)
    db.add(c)
    db.commit()

    cfg = SystemSettings(fiscal_tax_rate=15, billing_generation_mode="fixed_day", billing_default_payment_day=1)
    items = build_invoice_items(c, plan, cfg, "06/2026")
    by_kind = {i.kind: i for i in items}
    assert float(by_kind["plan"].tax_rate) == 0 and float(by_kind["plan"].amount) == 20.0
    assert float(by_kind["service"].tax_rate) == 15 and float(by_kind["service"].amount) == 11.5
    assert compute_invoice_amount(c, plan, cfg, "06/2026")[0] == 31.5
    db.close()
