"""
Fase 3 de docs/PLAN_INSTALACION_SERVICIOS.md: descuentos en la facturación (por promoción, manuales y de ley),
conteo de ciclos y su reverso al anular o eliminar la factura, y cargo por reconexión.
"""
import uuid
from datetime import date, datetime, timedelta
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
from app.models.billing_ledger import PaymentAllocation
from app.models.client import Client
from app.models.client_discount import ClientCharge, ClientDiscount
from app.models.client_plan import ClientPlan
from app.models.custom_service import CustomService
from app.models.invoice import Invoice
from app.models.payment import ClientPayment
from app.models.plan import Plan
from app.models.promotion import Promotion
from app.models.router import Router
from app.models.suspension_log import SuspensionLog
from app.models.system_settings import SystemSettings
from app.models.user import User
from app.services import billing_ledger, discounts
from app.services.billing_cycle import generate_invoice_for_client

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
    db.commit()
    db.close()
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


def _plan(db, name="Fibra 50M", price=20.0, includes_tax=True, **kw) -> Plan:
    plan = Plan(name=name, price=price, price_includes_tax=includes_tax, speed_down_kbps=50000, speed_up_kbps=25000,
                speed_down_mbps=50, speed_up_mbps=25, **kw)
    db.add(plan)
    db.commit()
    return plan


def _client(db, plan: Plan, billing_start=datetime(2020, 1, 1), active=True, cedula="1724024818") -> Client:
    router = db.query(Router).first()
    if router is None:
        router = Router(name="R1", ip="10.0.0.1", api_port=8728, api_username="admin", password_enc="x", active=True)
        db.add(router)
        db.flush()
    c = Client(full_name="Ana Pérez", cedula=cedula, phone="0999999999", address="Quito",
               router_id=router.id, access_method="pppoe", active=active, billing_start=billing_start)
    db.add(c)
    db.flush()
    db.add(ClientPlan(cliente_id=c.id, plan_id=plan.id, estado="activo" if active else "suspendido"))
    db.commit()
    return c


def _discount(db, c: Client, start="01/2027", **kw) -> ClientDiscount:
    data = {"name": "Navidad", "discount_type": "percent", "value": 50, "applies_to": "plan", "plan_ids": [],
            "stackable": False, "cycles_total": 3, "source": "manual", **kw}
    d = ClientDiscount(client_id=c.id, start_period=start, **data)
    db.add(d)
    db.commit()
    return d


def _invoice(db, c: Client, plan: Plan, period="01/2027") -> Invoice:
    cfg = db.query(SystemSettings).first()
    inv = generate_invoice_for_client(db, c, plan, cfg, datetime(int(period[3:]), int(period[:2]), 2), period=period)
    db.commit()
    db.refresh(inv)
    return inv


def _plan_line(inv: Invoice):
    return next(i for i in inv.items if i.plan_id is not None)


# ── Tipos de descuento ────────────────────────────────────────────────────────────────────────


def test_percent_discount_goes_on_the_plan_line_and_counts_a_cycle(db):
    plan = _plan(db)
    c = _client(db, plan)
    d = _discount(db, c)

    inv = _invoice(db, c, plan)
    line = _plan_line(inv)
    assert float(inv.amount) == 10.0
    assert float(line.amount) == 10.0
    assert float(line.unit_price) == 20.0
    assert float(line.discount_amount) == 10.0
    assert line.discount_label == "Navidad (1/3)"
    # Impuesto recalculado sobre el monto con descuento (IVA incluido al 15 %).
    assert float(line.tax_amount) == round(10 - 10 / 1.15, 2)
    db.refresh(d)
    assert d.cycles_applied == 1 and d.status == "active"


def test_fixed_amount_and_fixed_price(db):
    plan = _plan(db)
    c = _client(db, plan)
    _discount(db, c, discount_type="fixed_amount", value=5, stackable=True)
    assert float(_invoice(db, c, plan).amount) == 15.0

    plan2 = _plan(db, name="Fibra 100M", price=20.0, includes_tax=False)  # $23.00 con IVA
    c2 = _client(db, plan2, cedula="1724024826")
    _discount(db, c2, discount_type="fixed_price", value=15)
    inv = _invoice(db, c2, plan2)
    # El precio fijo está en los términos del plan (sin IVA): $15 + 15 % = $17.25.
    assert float(inv.amount) == 17.25
    assert float(_plan_line(inv).discount_amount) == 5.75


def test_free_months_finish_after_their_cycles(db):
    plan = _plan(db)
    c = _client(db, plan)
    d = _discount(db, c, name="2 meses gratis", discount_type="free_months", value=None, cycles_total=2)

    assert float(_invoice(db, c, plan, "01/2027").amount) == 0.0
    assert float(_invoice(db, c, plan, "02/2027").amount) == 0.0
    db.refresh(d)
    assert d.status == "finished" and d.cycles_applied == 2
    assert float(_invoice(db, c, plan, "03/2027").amount) == 20.0


def test_stackable_discounts_apply_fixed_price_then_percent(db):
    plan = _plan(db)
    c = _client(db, plan)
    _discount(db, c, name="Porcentaje", discount_type="percent", value=10, stackable=True)
    _discount(db, c, name="Precio fijo", discount_type="fixed_price", value=18, stackable=True)
    line = _plan_line(_invoice(db, c, plan))
    assert float(line.amount) == 16.2  # 20 → 18 → −10 %
    assert line.discount_label == "Precio fijo (1/3), Porcentaje (1/3)"


def test_line_never_goes_below_zero(db):
    plan = _plan(db)
    c = _client(db, plan)
    _discount(db, c, discount_type="fixed_amount", value=50)
    inv = _invoice(db, c, plan)
    assert float(inv.amount) == 0.0
    assert float(_plan_line(inv).discount_amount) == 20.0


def test_services_discount_spreads_a_fixed_amount(db):
    plan = _plan(db)
    c = _client(db, plan)
    tv = CustomService(name="TV", price=4.0, recurring=True)
    ip = CustomService(name="IP fija", price=5.0, recurring=True)
    db.add_all([tv, ip])
    c.custom_services.extend([tv, ip])
    db.commit()
    _discount(db, c, applies_to="services", discount_type="fixed_amount", value=6)
    inv = _invoice(db, c, plan)
    by_name = {i.description: float(i.amount) for i in inv.items}
    assert by_name["Plan de Internet: Fibra 50M"] == 20.0
    # El monto se reparte entre los servicios hasta agotarse ($6 de $9); el plan no se toca.
    assert by_name["Servicio: TV"] + by_name["Servicio: IP fija"] == 3.0
    assert sum(float(i.discount_amount) for i in inv.items) == 6.0
    assert float(inv.amount) == 23.0


def test_proration_applies_after_the_discount(db):
    plan = _plan(db)
    # Empieza el 16/01/2027 en un periodo del 1 al 1: quedan 16 de 31 días.
    c = _client(db, plan, billing_start=datetime(2027, 1, 16))
    _discount(db, c)
    inv = _invoice(db, c, plan)
    expected = round(10 * 16 / 31, 2)
    assert float(inv.amount) == expected
    line = _plan_line(inv)
    assert line.kind == "proration"
    assert float(line.discount_amount) == round(round(20 * 16 / 31, 2) - expected, 2)


def test_discount_waits_for_its_start_period_and_end_date(db):
    plan = _plan(db)
    c = _client(db, plan)
    _discount(db, c, start="02/2027")
    assert float(_invoice(db, c, plan, "01/2027").amount) == 20.0
    assert float(_invoice(db, c, plan, "02/2027").amount) == 10.0

    c2 = _client(db, plan, cedula="1724024826")
    d = _discount(db, c2, cycles_total=None, end_date=date(2027, 1, 15))
    assert float(_invoice(db, c2, plan, "01/2027").amount) == 10.0
    assert float(_invoice(db, c2, plan, "02/2027").amount) == 20.0
    db.refresh(d)
    assert d.status == "finished"


# ── Reverso al anular o eliminar ──────────────────────────────────────────────────────────────


def test_deleting_the_invoice_returns_the_cycle(api, db):
    plan = _plan(db)
    c = _client(db, plan)
    d = _discount(db, c, cycles_total=1)
    inv = _invoice(db, c, plan)
    db.refresh(d)
    assert d.status == "finished"

    resp = api.delete(f"/api/invoices/{inv.id}", headers=_headers(api))
    assert resp.status_code == 204, resp.text
    db.expire_all()
    d = db.get(ClientDiscount, d.id)
    assert d.cycles_applied == 0 and d.status == "active"
    # Se vuelve a aplicar al generar de nuevo el periodo.
    assert float(_invoice(db, c, plan).amount) == 10.0


def test_voiding_the_invoice_returns_the_cycle(db):
    plan = _plan(db)
    c = _client(db, plan)
    d = _discount(db, c)
    inv = _invoice(db, c, plan)
    payment = ClientPayment(client_id=c.id, invoice_id=inv.id, amount=10, method="cash", payment_date=datetime.now())
    db.add(payment)
    db.flush()
    db.add(PaymentAllocation(payment_id=payment.id, invoice_id=inv.id, amount=10))
    db.commit()
    db.refresh(inv)

    billing_ledger.void_invoice(db, inv, reason="Error")
    db.commit()
    db.refresh(d)
    assert d.cycles_applied == 0


# ── API: descuentos manuales y promociones ────────────────────────────────────────────────────


def test_manual_discount_requires_admin_and_reason(api, db):
    plan = _plan(db)
    c = _client(db, plan)
    body = {"name": "Vecino", "discount_type": "fixed_amount", "value": 3, "cycles_total": 2}

    assert api.post(f"/api/clients/{c.id}/discounts", headers=_headers(api), json=body).status_code == 422
    tec = _headers(api, "tec@test.com", "tecpass1234")
    assert api.post(f"/api/clients/{c.id}/discounts", headers=tec, json={**body, "reason": "Vecino"}).status_code == 403

    resp = api.post(f"/api/clients/{c.id}/discounts", headers=_headers(api), json={**body, "reason": "Vecino del nodo"})
    assert resp.status_code == 201, resp.text
    data = resp.json()
    assert data["source"] == "manual" and data["status"] == "active"
    assert data["start_period"] == datetime.now().strftime("%m/%Y")


def test_only_one_discount_unless_stackable(api, db):
    plan = _plan(db)
    c = _client(db, plan)
    h = _headers(api)
    base = {"discount_type": "percent", "value": 10, "reason": "Compensación"}
    assert api.post(f"/api/clients/{c.id}/discounts", headers=h, json={**base, "name": "Uno"}).status_code == 201
    resp = api.post(f"/api/clients/{c.id}/discounts", headers=h, json={**base, "name": "Dos", "stackable": True})
    assert resp.status_code == 409


def test_apply_promotion_copies_terms_and_uses_a_redemption(api, db):
    plan = _plan(db)
    other = _plan(db, name="Fibra 100M", price=30)
    c = _client(db, plan)
    promo = Promotion(name="Navidad 2026", discount_type="percent", value=50, duration_months=3,
                      applies_to="plan", eligibility="all", max_redemptions=10)
    promo.plans = [plan]
    db.add(promo)
    db.commit()

    resp = api.post(f"/api/clients/{c.id}/discounts", headers=_headers(api), json={"promotion_id": str(promo.id)})
    assert resp.status_code == 201, resp.text
    data = resp.json()
    assert data["source"] == "promotion" and data["cycles_total"] == 3 and data["plan_ids"] == [str(plan.id)]
    db.refresh(promo)
    assert promo.redemptions == 1

    # Editar la promoción no cambia lo pactado.
    promo.value = 10
    db.commit()
    assert float(_invoice(db, c, plan, datetime.now().strftime("%m/%Y")).amount) == 10.0

    # El cambio a un plan fuera de la promoción lo anuncia la vista previa y la pierde.
    preview = api.get(f"/api/clients/{c.id}/plan-change-preview", params={"plan_id": str(other.id)},
                      headers=_headers(api)).json()
    assert preview["discounts_lost"] == ["Navidad 2026"]
    discounts.lose_for_plan_change(db, c, other)
    db.commit()
    assert db.query(ClientDiscount).one().status == "lost"


def test_promotion_not_for_the_clients_plan_is_rejected(api, db):
    plan = _plan(db)
    other = _plan(db, name="Fibra 100M", price=30)
    c = _client(db, plan)
    promo = Promotion(name="Solo 100M", discount_type="percent", value=50, applies_to="plan", eligibility="all")
    promo.plans = [other]
    db.add(promo)
    db.commit()
    resp = api.post(f"/api/clients/{c.id}/discounts", headers=_headers(api), json={"promotion_id": str(promo.id)})
    assert resp.status_code == 400


def test_cancelled_discount_stops_applying(api, db):
    plan = _plan(db)
    c = _client(db, plan)
    d = _discount(db, c)
    resp = api.post(f"/api/clients/{c.id}/discounts/{d.id}/cancel", headers=_headers(api), json={"reason": "Fin del acuerdo"})
    assert resp.status_code == 200, resp.text
    assert float(_invoice(db, c, plan).amount) == 20.0


# ── Cargo por reconexión ──────────────────────────────────────────────────────────────────────


def _suspended_for_overdue(db, plan, overdue=True) -> Client:
    c = _client(db, plan, active=False)
    inv = Invoice(client_id=c.id, plan_id=plan.id, period="12/2026", amount=20, issue_date=datetime(2026, 12, 1),
                  due_date=datetime(2026, 12, 10), status="overdue")
    db.add(inv)
    db.flush()
    db.add(SuspensionLog(client_id=c.id, reason="Mora", suspended_at=datetime.now() - timedelta(days=2),
                         invoice_id=inv.id if overdue else None))
    cfg = db.query(SystemSettings).first()
    cfg.reconnection_fee_enabled = True
    cfg.reconnection_fee_value = 3
    db.commit()
    return c


def test_reactivating_after_overdue_adds_the_fee_to_the_next_invoice(api, db):
    plan = _plan(db, reconnection_fee=5)
    c = _suspended_for_overdue(db, plan)
    h = _headers(api)
    assert api.get(f"/api/clients/{c.id}/reconnection-fee", headers=h).json() == {
        "applies": True, "amount": 5.0, "for_overdue": True,
    }
    assert api.post(f"/api/clients/{c.id}/reactivate", headers=h).status_code == 200

    db.expire_all()
    charge = db.query(ClientCharge).one()
    assert charge.status == "pending" and float(charge.amount) == 5.0
    c = db.get(Client, c.id)
    inv = _invoice(db, c, plan)
    assert float(inv.amount) == 25.0
    assert [i.kind for i in inv.items][-1] == "reconnection"
    db.refresh(charge)
    assert charge.status == "billed" and charge.invoice_id == inv.id
    # Un cargo se cobra una sola vez.
    assert float(_invoice(db, c, plan, "02/2027").amount) == 20.0


def test_manual_suspension_has_no_fee(api, db):
    plan = _plan(db)
    c = _suspended_for_overdue(db, plan, overdue=False)
    assert api.post(f"/api/clients/{c.id}/reactivate", headers=_headers(api)).status_code == 200
    assert db.query(ClientCharge).count() == 0


def test_waiving_the_fee_requires_admin_and_reason(api, db):
    plan = _plan(db)
    c = _suspended_for_overdue(db, plan)
    tec = _headers(api, "tec@test.com", "tecpass1234")
    params = {"waive_reconnection": "true", "waive_reason": "Cliente antiguo"}
    assert api.post(f"/api/clients/{c.id}/reactivate", headers=tec, params=params).status_code == 403
    h = _headers(api)
    assert api.post(f"/api/clients/{c.id}/reactivate", headers=h,
                    params={"waive_reconnection": "true"}).status_code == 400
    assert api.post(f"/api/clients/{c.id}/reactivate", headers=h, params=params).status_code == 200

    charge = db.query(ClientCharge).one()
    assert charge.status == "waived" and charge.waive_reason == "Cliente antiguo"
    db.expire_all()
    assert float(_invoice(db, db.get(Client, c.id), plan).amount) == 20.0


def test_reconnection_fee_disabled_by_default(api, db):
    plan = _plan(db)
    c = _suspended_for_overdue(db, plan)
    cfg = db.query(SystemSettings).first()
    cfg.reconnection_fee_enabled = False
    db.commit()
    assert api.post(f"/api/clients/{c.id}/reactivate", headers=_headers(api)).status_code == 200
    assert db.query(ClientCharge).count() == 0


def test_pending_charge_can_be_waived_and_comes_back_if_the_invoice_is_deleted(api, db):
    plan = _plan(db)
    c = _suspended_for_overdue(db, plan)
    h = _headers(api)
    api.post(f"/api/clients/{c.id}/reactivate", headers=h)
    db.expire_all()
    charge = db.query(ClientCharge).one()
    inv = _invoice(db, db.get(Client, c.id), plan)
    assert api.delete(f"/api/invoices/{inv.id}", headers=h).status_code == 204
    db.expire_all()
    charge = db.get(ClientCharge, charge.id)
    assert charge.status == "pending" and charge.invoice_id is None

    resp = api.post(f"/api/clients/{c.id}/charges/{charge.id}/waive", headers=h, json={"reason": "Cortesía"})
    assert resp.status_code == 200, resp.text
    assert resp.json()["status"] == "waived"
