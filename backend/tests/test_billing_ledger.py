"""
Libro contable del cliente: pagos parciales, reparto entre facturas, saldo a favor, anulaciones,
líneas de factura y carga de datos históricos de la migración 0024.
"""
from datetime import datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
import sqlalchemy as sa
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from alembic import command
from app.core import database as db_module
from app.core import migrations
from app.core.config import settings
from app.core.database import Base
from app.core.deps import get_db
from app.core.security import hash_password
from app.main import app
from app.models.billing_ledger import ClientCreditMovement, InvoiceItem, PaymentAllocation
from app.models.client import Client
from app.models.custom_service import CustomService
from app.models.invoice import Invoice
from app.models.payment import ClientPayment
from app.models.plan import Plan
from app.models.router import Router
from app.models.system_settings import SystemSettings
from app.models.user import User
from app.services.billing_cycle import compute_invoice_amount, generate_invoice_for_client
from app.services.billing_ledger import (
    LedgerError,
    allocate_payment,
    apply_credit,
    credit_balance,
    void_invoice,
    void_payment,
)
from app.services.pdf_generator import receipt_settlement_rows, resolve_invoice_line_items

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
    db.add(Router(name="R1", ip="10.0.0.1", api_port=8728, api_username="admin", password_enc="x", active=True))
    db.add(Plan(name="Plan 20M", speed_down_mbps=20, speed_up_mbps=10, speed_down_kbps=20000,
                speed_up_kbps=10000, price=25.00))
    db.add(SystemSettings(fiscal_tax_rate=15.0))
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
        token = c.post("/api/auth/login", json={"email": "admin@test.com", "password": "adminpass123"}).json()["access_token"]
        c.headers["Authorization"] = f"Bearer {token}"
        yield c
    app.dependency_overrides.clear()


def _client(db, auto_apply=True, auto_credit=True, cedula="1724024888") -> Client:
    # billing_start antiguo: la factura generada es la mensualidad completa, sin prorrateo.
    c = Client(full_name="Cliente Libro", cedula=cedula, phone="099", address="Quito",
               router_id=db.query(Router).first().id, access_method="static", active=True,
               auto_apply_payment=auto_apply, use_auto_credit=auto_credit, billing_start=datetime(2020, 1, 1))
    db.add(c)
    db.commit()
    return c


def _invoice(db, client, amount=25.0, period="09/2026", due_in_days=10) -> Invoice:
    inv = Invoice(client_id=client.id, plan_id=db.query(Plan).first().id, period=period, amount=amount,
                  issue_date=datetime.now(), due_date=datetime.now() + timedelta(days=due_in_days), status="pending")
    db.add(inv)
    db.commit()
    db.refresh(inv)
    return inv


def _pay(db, client, amount, invoice=None) -> ClientPayment:
    payment = ClientPayment(client=client, amount=amount, method="cash", status="completed",
                            payment_date=datetime.now())
    db.add(payment)
    allocate_payment(db, payment, client, target=invoice)
    db.commit()
    return payment


# ── Pagos parciales y reparto ──────────────────────────────────────────────────────────────────

def test_partial_payments_until_paid(db):
    c = _client(db)
    inv = _invoice(db, c)

    _pay(db, c, 10.0, inv)
    assert inv.status == "partial"
    assert float(inv.amount_paid) == 10.0 and inv.balance_due == 15.0
    assert inv.paid_at is None

    _pay(db, c, 15.0, inv)
    assert inv.status == "paid" and inv.balance_due == 0.0
    assert inv.paid_at is not None
    assert credit_balance(db, c.id) == 0.0


def test_partial_payment_on_past_due_invoice_stays_overdue(db):
    c = _client(db)
    inv = _invoice(db, c, due_in_days=-3)
    _pay(db, c, 5.0, inv)
    assert inv.status == "overdue" and inv.balance_due == 20.0
    assert inv.overdue_at is not None


def test_overpayment_covers_other_open_invoices_then_becomes_credit(db):
    c = _client(db, auto_apply=True)
    older = _invoice(db, c, period="08/2026", due_in_days=-5)
    newer = _invoice(db, c, period="09/2026", due_in_days=10)

    payment = _pay(db, c, 60.0, newer)
    assert newer.status == "paid"
    assert older.status == "paid"
    assert [float(a.amount) for a in payment.allocations] == [25.0, 25.0]
    assert payment.invoice_id == newer.id
    assert credit_balance(db, c.id) == 10.0


def test_without_auto_apply_the_excess_goes_to_credit(db):
    c = _client(db, auto_apply=False)
    target = _invoice(db, c, period="09/2026")
    other = _invoice(db, c, period="10/2026")

    _pay(db, c, 40.0, target)
    assert target.status == "paid"
    assert other.status == "pending"
    assert credit_balance(db, c.id) == 15.0


def test_account_payment_without_invoice(db):
    c = _client(db, auto_apply=True)
    inv = _invoice(db, c)
    _pay(db, c, 30.0)
    assert inv.status == "paid"
    assert credit_balance(db, c.id) == 5.0

    c2 = _client(db, auto_apply=False, cedula="0102030405")
    inv2 = _invoice(db, c2)
    _pay(db, c2, 30.0)
    assert inv2.status == "pending"
    assert credit_balance(db, c2.id) == 30.0


# ── Saldo a favor ──────────────────────────────────────────────────────────────────────────────

def test_new_invoice_consumes_credit_when_auto_credit(db):
    c = _client(db, auto_credit=True)
    _pay(db, c, 30.0)  # sin facturas abiertas: todo es saldo a favor
    assert credit_balance(db, c.id) == 30.0

    plan = db.query(Plan).first()
    cfg = db.query(SystemSettings).first()
    inv = generate_invoice_for_client(db, c, plan, cfg, datetime.now())
    db.commit()
    assert inv.status == "paid"
    assert credit_balance(db, c.id) == 5.0


def test_new_invoice_keeps_credit_without_auto_credit(db):
    c = _client(db, auto_credit=False)
    _pay(db, c, 10.0)
    inv = generate_invoice_for_client(db, c, db.query(Plan).first(), db.query(SystemSettings).first(), datetime.now())
    db.commit()
    assert inv.status == "pending"
    assert credit_balance(db, c.id) == 10.0

    assert apply_credit(db, c) == 10.0
    db.commit()
    assert inv.status == "partial" and inv.balance_due == 15.0


# ── Anulaciones ────────────────────────────────────────────────────────────────────────────────

def test_void_payment_restores_invoice_balance_and_credit(db):
    c = _client(db, auto_apply=False)
    inv = _invoice(db, c)
    payment = _pay(db, c, 30.0, inv)
    assert inv.status == "paid" and credit_balance(db, c.id) == 5.0

    void_payment(db, payment)
    db.commit()
    assert payment.status == "cancelled"
    assert inv.status == "pending" and inv.balance_due == 25.0
    assert credit_balance(db, c.id) == 0.0


def test_void_payment_rejected_when_its_credit_was_used(db):
    c = _client(db, auto_apply=False, auto_credit=False)
    payment = _pay(db, c, 25.0)
    inv = _invoice(db, c)
    apply_credit(db, c)
    db.commit()
    assert inv.status == "paid"

    with pytest.raises(LedgerError):
        void_payment(db, payment)


def test_void_invoice_with_shared_payment_returns_its_part_to_credit(db):
    c = _client(db, auto_apply=True, auto_credit=False)
    a = _invoice(db, c, period="08/2026", due_in_days=-5)
    b = _invoice(db, c, period="09/2026")
    payment = _pay(db, c, 50.0, b)
    assert a.status == "paid" and b.status == "paid"

    cancelled = void_invoice(db, a, reason="Facturada por error")
    db.commit()
    assert cancelled == []
    assert payment.status == "completed"
    assert a.status == "cancelled" and a.cancel_reason == "Facturada por error"
    assert b.status == "paid"
    assert credit_balance(db, c.id) == 25.0


def test_void_invoice_returns_applied_credit(db):
    c = _client(db, auto_apply=False, auto_credit=True)
    _pay(db, c, 10.0)
    inv = _invoice(db, c)
    apply_credit(db, c)
    _pay(db, c, 15.0, inv)
    assert inv.status == "paid"

    cancelled = void_invoice(db, inv)
    db.commit()
    assert len(cancelled) == 1  # el pago de 15 era solo de esta factura
    assert credit_balance(db, c.id) == 10.0


# ── Líneas de factura ──────────────────────────────────────────────────────────────────────────

def test_generated_invoice_items_sum_to_amount(db):
    c = _client(db)
    c.custom_services = [
        CustomService(name="IP fija", price=5.0, recurring=True, active=True),
        CustomService(name="Instalación", price=30.0, recurring=False, active=True),
    ]
    c.billing_start = datetime.now() - timedelta(days=3)  # primer periodo prorrateado
    db.commit()
    plan, cfg = db.query(Plan).first(), db.query(SystemSettings).first()
    period = datetime.now().strftime("%m/%Y")
    expected, _ = compute_invoice_amount(c, plan, cfg, period)

    inv = generate_invoice_for_client(db, c, plan, cfg, datetime.now(), period=period)
    db.commit()
    kinds = [i.kind for i in inv.items]
    assert round(sum(float(i.amount) for i in inv.items), 2) == float(inv.amount) == expected
    assert kinds[-1] == "one_time"
    assert all(float(i.tax_rate) == 15.0 for i in inv.items)
    assert all(float(i.tax_amount) > 0 for i in inv.items)

    items, subtotal, tax, total, _ = resolve_invoice_line_items(inv, c, float(inv.amount), 15.0)
    assert len(items) == len(inv.items)
    assert round(subtotal + tax, 2) == round(total, 2) == expected


def test_receipt_rows_for_partial_payment(db):
    c = _client(db, auto_apply=False)
    inv = _invoice(db, c)
    payment = _pay(db, c, 10.0, inv)
    rows = dict(receipt_settlement_rows(payment, 25.0))
    assert rows["Aplicado a factura 09/2026:"] == 10.0
    assert rows["Saldo pendiente de la factura:"] == 15.0

    full = _pay(db, c, 15.0, inv)
    assert receipt_settlement_rows(full, 25.0) == [
        ("Total factura:", 25.0), ("Aplicado a factura 09/2026:", 15.0),
    ]
    simple = SimpleNamespace(allocations=[], credit_movements=[], invoice=None)
    assert receipt_settlement_rows(simple, 25.0) == []


# ── API ────────────────────────────────────────────────────────────────────────────────────────

def test_api_partial_payment_and_account_payment(api, db):
    c = _client(db, auto_apply=True)
    inv = _invoice(db, c)
    client_id, invoice_id = c.id, inv.id
    db.close()

    resp = api.post("/api/payments", json={"invoice_id": str(invoice_id), "amount": 10, "method": "cash"})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["allocations"] == [{"invoice_id": str(invoice_id), "period": "09/2026", "amount": 10.0}]
    assert body["credit_amount"] == 0.0

    invoice = api.get(f"/api/invoices/{invoice_id}").json()
    assert invoice["status"] == "partial"
    assert invoice["amount_paid"] == 10.0 and invoice["balance_due"] == 15.0

    resp = api.post("/api/payments", json={"client_id": str(client_id), "amount": 20, "method": "transfer"})
    assert resp.status_code == 200, resp.text
    assert resp.json()["credit_amount"] == 5.0
    assert api.get(f"/api/invoices/{invoice_id}").json()["status"] == "paid"

    assert api.post("/api/payments", json={"amount": 5, "method": "cash"}).status_code == 422


def test_api_void_payment(api, db):
    c = _client(db)
    inv = _invoice(db, c)
    invoice_id = inv.id
    db.close()
    payment_id = api.post("/api/payments", json={"invoice_id": str(invoice_id), "amount": 25, "method": "cash"}).json()["id"]

    resp = api.post(f"/api/payments/{payment_id}/void")
    assert resp.status_code == 200 and resp.json()["status"] == "cancelled"
    assert api.get(f"/api/invoices/{invoice_id}").json()["status"] == "pending"
    assert api.post(f"/api/payments/{payment_id}/void").status_code == 400


def test_api_edit_cannot_go_below_paid_and_delete_blocked_with_payments(api, db):
    c = _client(db)
    inv = _invoice(db, c)
    invoice_id = inv.id
    db.close()
    api.post("/api/payments", json={"invoice_id": str(invoice_id), "amount": 10, "method": "cash"})

    assert api.put(f"/api/invoices/{invoice_id}", json={"amount": 5}).status_code == 400
    resp = api.put(f"/api/invoices/{invoice_id}", json={"amount": 10})
    assert resp.status_code == 200 and resp.json()["status"] == "paid"
    assert [i["amount"] for i in resp.json()["items"]] == [10.0]
    assert api.delete(f"/api/invoices/{invoice_id}").status_code == 400


def test_api_manual_invoice_has_item_and_rejects_negative(api, db):
    c = _client(db)
    client_id = c.id
    db.close()
    due = (datetime.now() + timedelta(days=5)).isoformat()
    resp = api.post("/api/invoices", json={"client_id": str(client_id), "period": "09/2026", "amount": 12.5,
                                           "due_date": due, "concept": "Visita técnica"})
    assert resp.status_code == 201, resp.text
    assert resp.json()["items"][0]["description"] == "Visita técnica"
    neg = api.post("/api/invoices", json={"client_id": str(client_id), "period": "09/2026", "amount": -3,
                                          "due_date": due})
    assert neg.status_code == 422


def test_api_delete_invoice_returns_applied_credit(api, db):
    c = _client(db, auto_apply=False, auto_credit=True)
    _pay(db, c, 10.0)
    inv = _invoice(db, c)
    apply_credit(db, c)
    db.commit()
    client_id, invoice_id = c.id, inv.id
    db.close()

    assert api.delete(f"/api/invoices/{invoice_id}").status_code == 204
    check = TestingSessionLocal()
    assert credit_balance(check, client_id) == 10.0
    check.close()


# ── Migración 0024: datos históricos ───────────────────────────────────────────────────────────

def test_migration_backfills_legacy_billing_data(tmp_path, monkeypatch):
    url = f"sqlite:///{tmp_path / 'legacy.db'}"
    monkeypatch.setattr(settings, "DATABASE_URL", url)
    engine = sa.create_engine(url)
    command.upgrade(migrations.alembic_config(), "0023_client_status_history")

    Session = sessionmaker(bind=engine)
    s = Session()
    s.add(SystemSettings(fiscal_tax_rate=15.0))
    router = Router(name="R", ip="10.0.0.9", api_port=8728, api_username="a", password_enc="x", active=True)
    plan = Plan(name="Plan 10M", speed_down_mbps=10, speed_up_mbps=5, speed_down_kbps=10000,
                speed_up_kbps=5000, price=20.0)
    s.add_all([router, plan])
    s.flush()
    c = Client(full_name="Legado", cedula="0911111111", address="GYE", router_id=router.id, access_method="static")
    s.add(c)
    s.flush()
    now = datetime.now()
    paid = Invoice(client_id=c.id, plan_id=plan.id, period="07/2026", amount=20.0, issue_date=now,
                   due_date=now - timedelta(days=30), status="paid")
    overdue = Invoice(client_id=c.id, plan_id=plan.id, period="08/2026", amount=20.0, issue_date=now,
                      due_date=now - timedelta(days=2), status="overdue")
    negative = Invoice(client_id=c.id, plan_id=plan.id, period="08/2026", amount=-4.5, issue_date=now,
                       due_date=now, status="pending", concept="Ajuste por cambio de plan")
    s.add_all([paid, overdue, negative])
    s.flush()
    # El sistema anterior daba por pagada la factura aunque el pago fuera menor.
    s.add(ClientPayment(client_id=c.id, invoice_id=paid.id, amount=18.0, method="cash", status="completed",
                        payment_date=now - timedelta(days=31)))
    s.commit()
    ids = (paid.id, overdue.id, negative.id, c.id)
    s.close()

    command.upgrade(migrations.alembic_config(), "head")

    s = Session()
    paid, overdue, negative = (s.get(Invoice, i) for i in ids[:3])
    assert paid.status == "paid" and float(paid.amount_paid) == 20.0 and paid.paid_at is not None
    assert [float(a.amount) for a in paid.allocations] == [20.0]
    assert overdue.status == "overdue" and overdue.overdue_at is not None and overdue.balance_due == 20.0
    assert negative.status == "cancelled"
    assert credit_balance(s, ids[3]) == 4.5
    assert s.query(InvoiceItem).count() == 3
    item = s.query(InvoiceItem).filter(InvoiceItem.invoice_id == paid.id).one()
    assert item.description == "Plan de Internet: Plan 10M" and float(item.tax_amount) == 2.61
    s.close()

    # Repetir la migración no duplica nada.
    command.downgrade(migrations.alembic_config(), "0023_client_status_history")
    assert "payment_allocations" not in sa.inspect(engine).get_table_names()
    command.upgrade(migrations.alembic_config(), "head")
    s = Session()
    assert s.query(PaymentAllocation).count() == 1
    assert s.query(ClientCreditMovement).count() == 1
    assert s.get(Invoice, ids[2]).status == "cancelled"
    s.close()
    command.upgrade(migrations.alembic_config(), "head")  # ya en head: no hace nada
