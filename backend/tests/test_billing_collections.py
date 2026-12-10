"""
Cobranza (Fase 5): abonos manuales, notas de crédito, recargo por mora, promesas de pago y
suspensiones enlazadas a su factura en el estado de cuenta.
"""
from datetime import date, datetime, timedelta
from types import SimpleNamespace

import pytest
import sqlalchemy as sa
from alembic import command
from sqlalchemy.orm import sessionmaker

from app.core import migrations
from app.core.config import settings
from app.models.client import Client
from app.models.invoice import Invoice
from app.models.payment_promise import PaymentPromise
from app.models.router import Router
from app.models.suspension_log import SuspensionLog
from app.models.system_settings import SystemSettings
from app.services.billing_collections import (
    add_credit_note,
    add_manual_credit,
    apply_late_fees,
    create_promise,
    promise_holds_suspension,
    resolve_promises,
    void_credit,
)
from app.services.billing_ledger import LedgerError, credit_balance, void_invoice
from app.services.billing_report import billing_summary, build_ledger
from tests.test_billing_ledger import (  # noqa: F401  (fixtures y ayudas compartidas)
    _client,
    _invoice,
    _pay,
    api,
    db,
    setup_db,
)


@pytest.fixture(autouse=True)
def no_redis_lock(monkeypatch):
    """Las tareas Celery toman un lock en Redis: en los tests siempre se obtiene."""
    fake = SimpleNamespace(set=lambda *a, **k: True, eval=lambda *a, **k: 1)
    monkeypatch.setattr("app.workers.locks._get_client", lambda: fake)


def _cfg(db, **values) -> SystemSettings:
    cfg = db.query(SystemSettings).first()
    for key, value in values.items():
        setattr(cfg, key, value)
    db.commit()
    return cfg


# ── Abonos manuales y notas de crédito ─────────────────────────────────────────────────────────

def test_manual_credit_applies_only_with_auto_credit(db):
    auto = _client(db)
    inv = _invoice(db, auto)
    add_manual_credit(db, auto, 10.0, "Compensación por corte")
    db.commit()
    db.refresh(inv)
    assert inv.status == "partial" and inv.balance_due == 15.0 and credit_balance(db, auto.id) == 0.0

    manual = _client(db, auto_credit=False, cedula="0102030405")
    other = _invoice(db, manual)
    movement = add_manual_credit(db, manual, 10.0, "Bonificación")
    db.commit()
    db.refresh(other)
    assert other.balance_due == 25.0 and credit_balance(db, manual.id) == 10.0

    void_credit(db, movement)  # sin usar: se puede anular
    db.commit()
    assert credit_balance(db, manual.id) == 0.0 and movement.voided_at is not None
    with pytest.raises(LedgerError):
        void_credit(db, movement)


def test_used_manual_credit_cannot_be_voided(db):
    c = _client(db)
    _invoice(db, c)
    movement = add_manual_credit(db, c, 10.0, "Compensación")
    db.commit()
    with pytest.raises(LedgerError, match="ya se aplicó"):
        void_credit(db, movement)


def test_credit_note_discounts_invoice_and_voids_cleanly(db):
    c = _client(db, auto_apply=False, auto_credit=False)
    inv = _invoice(db, c)
    with pytest.raises(LedgerError, match="no puede superar"):
        add_credit_note(db, inv, 30.0, "Descuento")
    note = add_credit_note(db, inv, 5.0, "Días sin servicio")
    db.commit()
    db.refresh(inv)
    assert float(inv.amount) == 25.0 and inv.amount_paid == 5.0 and inv.status == "partial"
    assert credit_balance(db, c.id) == 0.0

    row = [r for r in build_ledger(db, c) if r.type == "credit"][0]
    assert row.document == "Nota de crédito" and row.credit == 5.0 and row.detail["voidable"]
    assert build_ledger(db, c)[-1].balance_after == 20.0

    void_credit(db, note)
    db.commit()
    db.refresh(inv)
    assert inv.amount_paid == 0.0 and inv.status == "pending" and credit_balance(db, c.id) == 0.0
    rows = build_ledger(db, c)
    assert [r.status for r in rows if r.type == "credit"] == ["cancelled"] and rows[-1].balance_after == 25.0


def test_voiding_invoice_with_credit_note_does_not_create_credit(db):
    c = _client(db, auto_apply=False, auto_credit=False)
    inv = _invoice(db, c)
    add_credit_note(db, inv, 5.0, "Descuento")
    _pay(db, c, 10.0, inv)
    void_invoice(db, inv, reason="Error")
    db.commit()
    # El pago dedicado se anula y la nota queda sin efecto: no aparece saldo a favor.
    assert credit_balance(db, c.id) == 0.0
    assert build_ledger(db, c)[-1].balance_after == 0.0


def test_paid_invoice_rejects_credit_note(db):
    c = _client(db)
    inv = _invoice(db, c)
    _pay(db, c, 25.0, inv)
    with pytest.raises(LedgerError, match="saldo pendiente"):
        add_credit_note(db, inv, 5.0, "Descuento")


# ── Recargo por mora ───────────────────────────────────────────────────────────────────────────

def test_late_fee_once_per_invoice_after_threshold(db):
    cfg = _cfg(db, late_fee_enabled=True, late_fee_mode="fixed", late_fee_value=2.5, late_fee_after_days=5)
    c = _client(db, auto_apply=False, auto_credit=False)
    late = _invoice(db, c, period="08/2026", due_in_days=-10)
    recent = _invoice(db, c, period="09/2026", due_in_days=-2)
    _invoice(db, c, period="10/2026", due_in_days=10)

    charged = apply_late_fees(db, cfg)
    db.commit()
    assert charged == [late]
    db.refresh(late)
    assert float(late.amount) == 27.5 and late.balance_due == 27.5
    assert [i.kind for i in late.items] == ["manual", "late_fee"]
    assert sum(float(i.amount) for i in late.items) == 27.5
    assert apply_late_fees(db, cfg) == []  # no se repite
    db.refresh(recent)
    assert float(recent.amount) == 25.0


def test_late_fee_percent_of_balance_and_disabled(db):
    cfg = _cfg(db, late_fee_enabled=False, late_fee_mode="percent", late_fee_value=10, late_fee_after_days=0)
    c = _client(db, auto_apply=False, auto_credit=False)
    inv = _invoice(db, c, due_in_days=-3)
    assert apply_late_fees(db, cfg) == []
    _pay(db, c, 5.0, inv)
    cfg = _cfg(db, late_fee_enabled=True)
    apply_late_fees(db, cfg)
    db.commit()
    db.refresh(inv)
    assert float(inv.amount) == 27.0  # 10 % del saldo de 20


def test_overdue_worker_applies_late_fee(db):
    from app.workers.billing import check_overdue_invoices

    _cfg(db, late_fee_enabled=True, late_fee_value=3, late_fee_after_days=1)
    c = _client(db)
    inv = _invoice(db, c, due_in_days=-4)
    inv_id = inv.id
    db.close()
    assert check_overdue_invoices()["status"] == "success"
    s = db.__class__(bind=db.get_bind())
    fresh = s.get(Invoice, inv_id)
    assert fresh.status == "overdue" and float(fresh.amount) == 28.0
    s.close()


# ── Promesas de pago ───────────────────────────────────────────────────────────────────────────

def test_promise_validation(db):
    cfg = _cfg(db, promise_max_days=7)
    c = _client(db)
    today = date.today()
    with pytest.raises(LedgerError, match="no tiene deuda"):
        create_promise(db, c, today + timedelta(days=3), cfg)
    _invoice(db, c, due_in_days=-5)
    with pytest.raises(LedgerError, match="anterior a hoy"):
        create_promise(db, c, today - timedelta(days=1), cfg)
    with pytest.raises(LedgerError, match="7 días"):
        create_promise(db, c, today + timedelta(days=8), cfg)
    promise = create_promise(db, c, today + timedelta(days=3), cfg, amount=25.0, note="Paga el viernes")
    assert float(promise.overdue_at_creation) == 25.0
    with pytest.raises(LedgerError) as err:
        create_promise(db, c, today + timedelta(days=2), cfg)
    assert err.value.status_code == 409


def test_promise_kept_by_payment_and_broken_after_date(db):
    cfg = _cfg(db, promise_max_days=7)
    kept_client = _client(db)
    inv = _invoice(db, kept_client, due_in_days=-5)
    promise = create_promise(db, kept_client, date.today() + timedelta(days=2), cfg)
    db.commit()
    assert resolve_promises(db, kept_client) is None  # vigente, sin pagar
    _pay(db, kept_client, 25.0, inv)
    assert resolve_promises(db, kept_client) is promise and promise.status == "kept"

    broken_client = _client(db, cedula="0102030405")
    _invoice(db, broken_client, due_in_days=-5)
    broken = create_promise(db, broken_client, date.today(), cfg)
    db.commit()
    assert promise_holds_suspension(db, broken_client) is True  # hoy aún vale
    tomorrow = datetime.now() + timedelta(days=1)
    assert resolve_promises(db, broken_client, tomorrow) is broken and broken.status == "broken"


def test_promise_postpones_estimate_and_automatic_suspension(db):
    from app.workers.suspension import daily_suspension_check

    cfg = _cfg(db, suspension_automatic=True, suspension_delay_days=0, promise_max_days=10)
    c = _client(db)
    inv = _invoice(db, c, period="08/2026", due_in_days=-3)
    promised = date.today() + timedelta(days=5)
    create_promise(db, c, promised, cfg)
    db.commit()
    summary = billing_summary(db, c)
    assert summary["promise"]["promised_date"] == promised
    assert summary["estimated_suspension"]["postponed_by_promise"] is True
    assert summary["estimated_suspension"]["date"].date() == promised + timedelta(days=1)

    client_id, invoice_id = c.id, inv.id
    db.close()
    daily_suspension_check()
    s = db.__class__(bind=db.get_bind())
    assert s.get(Client, client_id).active is True  # la promesa la protegió

    s.query(PaymentPromise).update({"status": "cancelled"})
    s.commit()
    s.close()
    daily_suspension_check()
    s = db.__class__(bind=db.get_bind())
    assert s.get(Client, client_id).active is False
    log = s.query(SuspensionLog).filter(SuspensionLog.client_id == client_id).one()
    assert log.invoice_id == invoice_id  # la suspensión queda enlazada a la factura
    s.close()


def test_suspension_events_in_ledger(db):
    c = _client(db)
    inv = _invoice(db, c, period="08/2026", due_in_days=-3)
    db.add(SuspensionLog(client_id=c.id, reason="Mora de pago: factura del periodo 08/2026", invoice_id=inv.id,
                         suspended_at=datetime.now(), reactivated_at=datetime.now() + timedelta(minutes=1)))
    db.commit()
    rows = build_ledger(db, c)
    events = [r for r in rows if r.type == "event"]
    assert [r.status for r in events] == ["suspended", "reactivated"]
    assert events[0].invoice_id == str(inv.id) and events[0].detail["period"] == "08/2026"
    assert all(not r.affects_balance and r.balance_after == 25.0 for r in events)


# ── API ────────────────────────────────────────────────────────────────────────────────────────

def test_api_collection_flow(api, db):
    c = _client(db, auto_apply=False, auto_credit=False)
    inv = _invoice(db, c, due_in_days=-2)
    client_id, invoice_id = c.id, inv.id
    db.close()
    base = f"/api/clients/{client_id}/billing"

    note = api.post(f"{base}/invoices/{invoice_id}/credit-note", json={"amount": 5, "reason": "Días sin servicio"})
    assert note.status_code == 201 and note.json()["invoice_balance_due"] == 20.0
    assert api.post(f"{base}/invoices/{invoice_id}/credit-note",
                    json={"amount": 50, "reason": "Demasiado"}).status_code == 400

    credit = api.post(f"{base}/credits", json={"amount": 3, "description": "Bonificación"})
    assert credit.status_code == 201 and credit.json()["credit_balance"] == 3.0
    voided = api.post(f"{base}/credits/{credit.json()['movement_id']}/void")
    assert voided.status_code == 200 and voided.json()["credit_balance"] == 0.0

    ledger = api.get(f"{base}/ledger", params={"type": "credit"}).json()
    assert {e["document"] for e in ledger["entries"]} == {"Nota de crédito", "Abono a favor"}

    promised = (date.today() + timedelta(days=3)).isoformat()
    promise = api.post(f"{base}/promises", json={"promised_date": promised, "note": "Cobra el viernes"})
    assert promise.status_code == 201 and promise.json()["status"] == "active"
    assert api.post(f"{base}/promises", json={"promised_date": promised}).status_code == 409
    summary = api.get(f"{base}/summary").json()
    assert summary["promise"]["id"] == promise.json()["id"] and len(summary["promises"]) == 1

    # Pagar toda la deuda vencida cumple la promesa.
    assert api.post("/api/payments", json={"invoice_id": str(invoice_id), "amount": 20, "method": "cash"}).status_code in (200, 201)
    summary = api.get(f"{base}/summary").json()
    assert summary["promise"] is None and summary["promises"][0]["status"] == "kept"
    assert api.post(f"{base}/promises/{promise.json()['id']}/cancel").status_code == 400

    events = api.get(f"{base}/audit", params={"invoice_id": str(invoice_id)}).json()
    assert "CREATE_CREDIT_NOTE" in {e["action"] for e in events}


def test_api_collection_settings(api):
    current = api.get("/api/settings/system/collection").json()
    assert current["late_fee_enabled"] is False and current["promise_max_days"] == 7
    updated = api.put("/api/settings/system/collection",
                      json={"late_fee_enabled": True, "late_fee_mode": "percent", "late_fee_value": 5})
    assert updated.status_code == 200 and updated.json()["late_fee_mode"] == "percent"
    assert api.put("/api/settings/system/collection", json={"late_fee_mode": "other"}).status_code == 422


# ── Migración 0026 ─────────────────────────────────────────────────────────────────────────────

def test_migration_links_existing_automatic_suspensions(tmp_path, monkeypatch):
    url = f"sqlite:///{tmp_path / 'legacy.db'}"
    monkeypatch.setattr(settings, "DATABASE_URL", url)
    engine = sa.create_engine(url)
    command.upgrade(migrations.alembic_config(), "0025_client_health")
    Session = sessionmaker(bind=engine)
    s = Session()
    router = Router(name="R", ip="10.0.0.9", api_port=8728, api_username="a", password_enc="x", active=True)
    s.add(router)
    s.flush()
    c = Client(full_name="Legado", cedula="0911111111", address="GYE", router_id=router.id,
               access_method="static", active=False)
    s.add(c)
    s.flush()
    inv = Invoice(client_id=c.id, period="08/2026", amount=20, issue_date=datetime(2026, 8, 1),
                  due_date=datetime(2026, 8, 10), status="overdue")
    s.add(inv)
    s.commit()
    client_hex, invoice_hex = c.id.hex, inv.id.hex
    s.close()
    # suspension_logs aún no tiene invoice_id en 0025: SQL directo.
    with engine.begin() as conn:
        conn.execute(sa.text(
            "INSERT INTO suspension_logs (id, client_id, reason, suspended_at) VALUES "
            "('s1', :c, 'Mora de pago: factura del periodo 08/2026 vencida el 2026-08-10', '2026-08-15'),"
            "('s2', :c, 'Suspensión manual', '2026-09-01')"), {"c": client_hex})

    command.upgrade(migrations.alembic_config(), "head")
    with engine.connect() as conn:
        links = dict(conn.execute(sa.text("SELECT id, invoice_id FROM suspension_logs")).fetchall())
        assert links == {"s1": invoice_hex, "s2": None}
        assert "payment_promises" in sa.inspect(conn).get_table_names()
    command.downgrade(migrations.alembic_config(), "0025_client_health")
    assert "payment_promises" not in sa.inspect(engine).get_table_names()
    command.upgrade(migrations.alembic_config(), "head")
