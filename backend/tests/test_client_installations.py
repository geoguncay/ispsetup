"""
Fase 4 de docs/PLAN_INSTALACION_SERVICIOS.md: instalación pactada en el alta (pagada en la primera factura o
en factura aparte, gratis con permanencia), promoción del alta, permanencia y cargo por cancelación, y la
vista previa de facturación calculada en el servidor.
"""
import uuid
from datetime import date, datetime
from unittest.mock import AsyncMock, patch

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
from app.models.client import Client
from app.models.client_discount import ClientDiscount
from app.models.client_installation import ClientInstallation
from app.models.installation_type import InstallationType
from app.models.invoice import Invoice
from app.models.plan import Plan
from app.models.promotion import Promotion
from app.models.router import Router
from app.models.system_settings import SystemSettings
from app.models.user import User
from app.services.billing_cycle import generate_invoice_for_client, oldest_pending_period
from app.services.contract import add_months, contract_for, months_remaining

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
    db.add(User(name="Tecnico", email="tec@test.com", hashed_password=hash_password("tecpass1234"),
                role="technician", active=True))
    db.add(SystemSettings(fiscal_tax_rate=15, billing_generation_mode="fixed_day", billing_default_payment_day=1))
    db.add(Router(name="R1", ip="10.0.0.1", api_port=8728, api_username="admin", password_enc="x", active=True))
    db.commit()
    db.close()
    with patch("app.api.clients.crud.sync_ip_in_address_list"), patch("app.api.clients.crud.sync_client_queue"):
        yield
    Base.metadata.drop_all(bind=engine_test)


@pytest.fixture
def db():
    session = TestingSessionLocal()
    yield session
    session.close()


@pytest.fixture
def api():
    app.dependency_overrides[get_db] = override_get_db
    with TestClient(app) as c:
        yield c
    app.dependency_overrides.clear()


def _headers(api: TestClient, email="admin@test.com", password="adminpass123") -> dict:
    token = api.post("/api/auth/login", json={"email": email, "password": password}).json()
    return {"Authorization": f"Bearer {token['access_token']}"}


def _cedula(n: int) -> str:
    """Cédula ecuatoriana válida (módulo 10) a partir de un número."""
    base = f"17{n:07d}"
    total = 0
    for i, digit in enumerate(base):
        value = int(digit) * (2 if i % 2 == 0 else 1)
        total += value - 9 if value > 9 else value
    return base + str((10 - total % 10) % 10)


def _plan(db, name="Fibra 50M", price=20.0) -> Plan:
    plan = Plan(name=name, price=price, price_includes_tax=True, speed_down_kbps=50000, speed_up_kbps=25000,
                speed_down_mbps=50, speed_up_mbps=25)
    db.add(plan)
    db.commit()
    return plan


def _itype(db, name="Instalación fibra", mode="paid", price=60.0, months=None, **kw) -> InstallationType:
    it = InstallationType(name=name, mode=mode, price=price, price_includes_tax=True, commitment_months=months, **kw)
    db.add(it)
    db.commit()
    return it


def _body(db, n=1, **kw) -> dict:
    router = db.query(Router).first()
    return {
        "last_name": "Pérez", "first_name": "Ana", "cedula": _cedula(n), "phone": "0999999999",
        "address": "Av. Amazonas, Quito", "router_id": str(router.id), "access_method": "static",
        "ip": f"192.168.10.{10 + n}", "billing_start": "2027-01-01T12:00:00", **kw,
    }


def _create(api, db, h=None, **kw) -> dict:
    resp = api.post("/api/clients", headers=h or _headers(api), json=_body(db, **kw))
    assert resp.status_code == 201, resp.text
    data = resp.json()
    data["id"] = uuid.UUID(data["id"])
    return data


def _first_invoice(db, client_id, plan, period="01/2027") -> Invoice:
    db.expire_all()
    c = db.get(Client, client_id)
    cfg = db.query(SystemSettings).first()
    inv = generate_invoice_for_client(db, c, plan, cfg, datetime(int(period[3:]), int(period[:2]), 2), period=period)
    db.commit()
    db.refresh(inv)
    return inv


def _line(inv: Invoice, kind="installation"):
    return next(i for i in inv.items if i.kind == kind)


# ── Instalación ───────────────────────────────────────────────────────────────────────────────


def test_paid_installation_goes_in_the_first_invoice_without_proration(api, db):
    plan = _plan(db)
    it = _itype(db)
    # Empieza el 16/01: el plan se prorratea, la instalación no.
    created = _create(api, db, plan_id=str(plan.id), billing_start="2027-01-16T12:00:00",
                      installation={"installation_type_id": str(it.id)})
    inv = _first_invoice(db, created["id"], plan)
    line = _line(inv)
    assert float(line.amount) == 60.0 and float(line.discount_amount) == 0
    assert float(inv.amount) == round(20 * 16 / 31, 2) + 60.0
    inst = db.query(ClientInstallation).one()
    assert inst.status == "charged" and inst.invoice_id == inv.id
    # La siguiente factura ya no la lleva.
    assert all(i.kind != "installation" for i in _first_invoice(db, created["id"], plan, "02/2027").items)


def test_separate_invoice_does_not_take_the_period(api, db):
    plan = _plan(db)
    it = _itype(db)
    created = _create(api, db, plan_id=str(plan.id),
                      installation={"installation_type_id": str(it.id), "charge_mode": "separate_invoice"})
    separate = db.query(Invoice).one()
    assert separate.kind == "installation" and float(separate.amount) == 60.0
    assert db.query(ClientInstallation).one().status == "charged"
    # El periodo sigue libre para la factura mensual, que no repite la instalación.
    assert oldest_pending_period(db, created["id"], datetime(2027, 1, 1), datetime(2027, 1, 5)) == "01/2027"
    inv = _first_invoice(db, created["id"], plan)
    assert float(inv.amount) == 20.0


def test_free_installation_shows_reference_price_with_full_discount(api, db):
    plan = _plan(db)
    it = _itype(db, name="Instalación gratis 12 m", mode="free_commitment", months=12)
    created = _create(api, db, plan_id=str(plan.id), installation={"installation_type_id": str(it.id)})
    line = _line(_first_invoice(db, created["id"], plan))
    assert float(line.unit_price) == 60.0 and float(line.discount_amount) == 60.0 and float(line.amount) == 0
    assert "permanencia 12 meses" in line.description
    assert line.discount_label == "Instalación bonificada"


def test_adjusted_amount_needs_a_reason_even_for_technicians(api, db):
    plan = _plan(db)
    it = _itype(db)
    tec = _headers(api, "tec@test.com", "tecpass1234")
    body = _body(db, plan_id=str(plan.id), installation={"installation_type_id": str(it.id), "charged_amount": 40})
    assert api.post("/api/clients", headers=tec, json=body).status_code == 400
    assert db.query(Client).count() == 0

    body["installation"]["price_change_reason"] = "Cliente referido"
    assert api.post("/api/clients", headers=tec, json=body).status_code == 201
    line = _line(_first_invoice(db, db.query(Client).one().id, plan))
    assert float(line.amount) == 40.0 and float(line.discount_amount) == 20.0
    assert line.discount_label == "Cliente referido"


def test_deleting_the_invoice_puts_the_installation_back(api, db):
    plan = _plan(db)
    it = _itype(db)
    created = _create(api, db, plan_id=str(plan.id), installation={"installation_type_id": str(it.id)})
    inv = _first_invoice(db, created["id"], plan)
    assert api.delete(f"/api/invoices/{inv.id}", headers=_headers(api)).status_code == 204
    db.expire_all()
    inst = db.query(ClientInstallation).one()
    assert inst.status == "pending" and inst.invoice_id is None


# ── Permanencia y cargo por cancelación ──────────────────────────────────────────────────────


def test_months_remaining_rounds_up():
    end = date(2027, 12, 15)
    assert months_remaining(date(2027, 7, 15), end) == 5
    assert months_remaining(date(2027, 7, 14), end) == 6
    assert months_remaining(date(2027, 12, 15), end) == 0
    assert add_months(date(2027, 1, 31), 1) == date(2027, 2, 28)


def test_free_installation_fee_is_prorated(api, db):
    plan = _plan(db)
    it = _itype(db, name="Instalación gratis 12 m", mode="free_commitment", months=12)
    created = _create(api, db, plan_id=str(plan.id), billing_start="2027-01-15T12:00:00",
                      installation={"installation_type_id": str(it.id)})
    contract = contract_for(db, db.get(Client, created["id"]))
    assert contract.end == date(2028, 1, 15)
    # Se va en el mes 8 (quedan 5): $60 × 5 / 12.
    assert contract.early_termination_fee(date(2027, 8, 15)) == 25.0
    assert contract.early_termination_fee(date(2028, 1, 15)) == 0.0

    data = api.get(f"/api/clients/{created['id']}/contract", headers=_headers(api)).json()
    assert data["end"] == "2028-01-15" and data["benefits"][0]["kind"] == "installation"


def test_fixed_and_remaining_months_modes(api, db):
    plan = _plan(db)
    fixed = _itype(db, name="Fija", mode="free_commitment", months=12, early_termination_mode="fixed",
                   early_termination_value=50)
    created = _create(api, db, plan_id=str(plan.id), billing_start="2027-01-15T12:00:00",
                      installation={"installation_type_id": str(fixed.id)})
    assert contract_for(db, db.get(Client, created["id"])).early_termination_fee(date(2027, 8, 15)) == 50.0

    monthly = _itype(db, name="Por mes", mode="free_commitment", months=12, early_termination_mode="remaining_months",
                     early_termination_value=4)
    created = _create(api, db, n=2, plan_id=str(plan.id), billing_start="2027-01-15T12:00:00",
                      installation={"installation_type_id": str(monthly.id)})
    assert contract_for(db, db.get(Client, created["id"])).early_termination_fee(date(2027, 8, 15)) == 20.0


def test_signup_promotion_with_commitment(api, db):
    plan = _plan(db)
    promo = Promotion(name="Navidad 2026", discount_type="percent", value=50, duration_months=3, applies_to="plan",
                      eligibility="new_clients", commitment_months=12, max_redemptions=5)
    promo.plans = [plan]
    db.add(promo)
    db.commit()
    created = _create(api, db, plan_id=str(plan.id), promotion_id=str(promo.id))

    d = db.query(ClientDiscount).one()
    assert d.start_period == "01/2027" and d.commitment_months == 12 and d.source == "promotion"
    db.refresh(promo)
    assert promo.redemptions == 1
    inv = _first_invoice(db, created["id"], plan)
    assert float(inv.amount) == 10.0
    # Recibió $10 de descuento: si se va con 6 meses por cumplir, devuelve $10 × 6 / 12.
    contract = contract_for(db, db.get(Client, created["id"]))
    assert contract.end == date(2028, 1, 1)
    assert contract.early_termination_fee(date(2027, 7, 1)) == 5.0


def test_existing_clients_promotion_is_rejected_at_signup(api, db):
    plan = _plan(db)
    promo = Promotion(name="Fidelidad", discount_type="percent", value=10, applies_to="plan",
                      eligibility="existing_clients")
    db.add(promo)
    db.commit()
    resp = api.post("/api/clients", headers=_headers(api), json=_body(db, plan_id=str(plan.id), promotion_id=str(promo.id)))
    assert resp.status_code == 400
    assert db.query(Client).count() == 0


# ── Vista previa ──────────────────────────────────────────────────────────────────────────────


def test_preview_matches_the_real_invoices_and_saves_nothing(api, db):
    plan = _plan(db)
    it = _itype(db, name="Instalación gratis 12 m", mode="free_commitment", months=12)
    promo = Promotion(name="Navidad 2026", discount_type="percent", value=50, duration_months=3, applies_to="plan",
                      eligibility="all")
    db.add(promo)
    db.commit()
    h = _headers(api)
    terms = {"plan_id": str(plan.id), "promotion_id": str(promo.id), "billing_start": "2027-01-16T12:00:00",
             "installation": {"installation_type_id": str(it.id)}}

    resp = api.post("/api/clients/preview-billing", headers=h, json=terms)
    assert resp.status_code == 200, resp.text
    preview = resp.json()
    assert preview["monthly_regular"] == 20.0 and preview["monthly_with_discounts"] == 10.0
    assert preview["first_invoice"]["period"] == "01/2027" and preview["first_invoice"]["is_prorated"]
    assert preview["first_invoice"]["amount"] == round(10 * 16 / 31, 2)
    assert {i["kind"] for i in preview["first_invoice"]["items"]} == {"proration", "installation"}
    assert preview["next_invoice"] == {**preview["next_invoice"], "period": "02/2027", "amount": 10.0}
    assert preview["commitment_end"] == "2028-01-16"
    assert db.query(Client).count() == 0 and db.query(ClientInstallation).count() == 0
    db.refresh(promo)
    assert promo.redemptions == 0

    created = _create(api, db, h, **terms)
    assert float(_first_invoice(db, created["id"], plan).amount) == preview["first_invoice"]["amount"]
    assert float(_first_invoice(db, created["id"], plan, "02/2027").amount) == preview["next_invoice"]["amount"]


def test_preview_with_separate_installation(api, db):
    plan = _plan(db)
    it = _itype(db)
    resp = api.post("/api/clients/preview-billing", headers=_headers(api), json={
        "plan_id": str(plan.id), "billing_start": "2027-01-01T12:00:00",
        "installation": {"installation_type_id": str(it.id), "charge_mode": "separate_invoice"},
    })
    data = resp.json()
    assert data["separate_invoice"]["amount"] == 60.0
    assert data["first_invoice"]["amount"] == 20.0
    assert db.query(Invoice).count() == 0
