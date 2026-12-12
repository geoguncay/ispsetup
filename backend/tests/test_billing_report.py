"""
Reporte de facturación del cliente: libro con saldo corrido, resumen de cuenta, serie mensual y
los endpoints /clients/{id}/billing/*.
"""
from datetime import datetime, timedelta

from app.models.client_plan import ClientPlan
from app.models.payment import ClientPayment
from app.models.plan import Plan
from app.services.billing_ledger import add_credit, allocate_payment, credit_balance, void_invoice
from app.services.billing_report import billing_monthly, billing_summary, build_ledger
from tests.test_billing_ledger import (  # noqa: F401  (fixtures y ayudas compartidas)
    _client,
    _invoice,
    _pay,
    api,
    db,
    setup_db,
)


def _pay_on(db, client, amount, invoice, when):
    payment = ClientPayment(client=client, amount=amount, method="transfer", status="completed", payment_date=when)
    db.add(payment)
    allocate_payment(db, payment, client, target=invoice)
    db.commit()
    return payment


def test_ledger_closing_balance_is_debt_minus_credit(db):
    c = _client(db, auto_apply=False, auto_credit=False)
    a = _invoice(db, c, period="08/2026", due_in_days=-20)
    b = _invoice(db, c, period="09/2026")
    cancelled = _invoice(db, c, period="07/2026", amount=40.0)
    _pay(db, c, 40.0, cancelled)
    void_invoice(db, cancelled)
    _pay(db, c, 10.0, a)                       # parcial
    _pay(db, c, 30.0, b)                       # sobrepago: 5 a favor
    add_credit(db, c, 3.0, "adjustment", "Ajuste por cambio de plan")
    db.commit()

    rows = build_ledger(db, c)
    open_debt = a.balance_due + b.balance_due
    assert rows[-1].balance_after == round(open_debt - credit_balance(db, c.id), 2) == 7.0
    voided = [r for r in rows if r.invoice_id == str(cancelled.id) and r.type == "invoice"][0]
    assert voided.status == "cancelled" and voided.affects_balance is False
    assert [r.type for r in rows].count("credit") == 1  # solo el ajuste; excedentes y devoluciones no se listan
    overpay = [r for r in rows if r.type == "payment" and r.credit == 30.0][0]
    assert overpay.detail["credit_generated"] == 5.0


def test_summary_aging_overdue_and_punctuality(db):
    c = _client(db, auto_apply=False, auto_credit=False)
    now = datetime.now()
    _invoice(db, c, period="06/2026", due_in_days=-45)
    _invoice(db, c, period="07/2026", amount=20.0, due_in_days=-5)
    _invoice(db, c, period="08/2026", amount=10.0, due_in_days=10)
    on_time = _invoice(db, c, period="04/2026", due_in_days=-60)
    late = _invoice(db, c, period="05/2026", due_in_days=-50)
    _pay_on(db, c, 25.0, on_time, now - timedelta(days=61))
    _pay_on(db, c, 25.0, late, now - timedelta(days=40))

    s = billing_summary(db, c, now=datetime.now())
    assert s["aging"] == {"current": 10.0, "1_30": 20.0, "31_60": 25.0, "61_90": 0.0, "90_plus": 0.0}
    assert s["open_balance"] == 55.0 and s["overdue_balance"] == 45.0
    assert s["overdue_invoices"] == 2 and s["oldest_overdue_days"] == 45
    # Medidas: 2 pagadas (1 a tiempo, 1 con 10 días) + 2 vencidas sin pagar.
    assert s["invoices_measured"] == 4 and s["on_time_pct"] == 25.0
    assert s["paid_in_window"] == 50.0 and s["payments_in_window"] == 2
    assert s["last_payment"]["amount"] == 25.0
    assert s["preferred_method"] == "transfer"
    assert s["estimated_suspension"]["period"] == "06/2026"
    assert s["next_invoice"] is None  # sin plan activo
    assert s["account_balance"] == 55.0


def test_summary_next_invoice_projection(db):
    c = _client(db)
    plan = db.query(Plan).first()
    db.add(ClientPlan(cliente_id=c.id, plan_id=plan.id, fecha_inicio=datetime(2020, 1, 1), estado="activo"))
    db.commit()
    current = datetime.now().strftime("%m/%Y")
    _invoice(db, c, period=current)

    nxt = billing_summary(db, c)["next_invoice"]
    assert nxt["period"] != current and nxt["amount"] == 25.0
    assert nxt["tax"] == 3.26 and nxt["subtotal"] == 21.74
    assert nxt["items"][0]["kind"] == "plan"


def test_projection_respects_stop_billing_when_suspended(db):
    c = _client(db)
    plan = db.query(Plan).first()
    cp = ClientPlan(cliente_id=c.id, plan_id=plan.id, fecha_inicio=datetime(2020, 1, 1), estado="suspendido")
    db.add(cp)
    c.active = False
    c.stop_billing_when_suspended = True
    db.commit()
    summary = billing_summary(db, c)
    assert summary["billing_stopped"] is True and summary["next_invoice"] is None

    # Si sigue facturando suspendido, la proyección usa el plan suspendido, como la generación mensual.
    c.stop_billing_when_suspended = False
    db.commit()
    summary = billing_summary(db, c)
    assert summary["billing_stopped"] is False and summary["next_invoice"]["amount"] == 25.0


def test_monthly_series(db):
    c = _client(db, auto_apply=False)
    inv = _invoice(db, c)
    _pay(db, c, 10.0, inv)
    series = billing_monthly(db, c, months=3)
    assert [p["month"] for p in series][-1] == datetime.now().strftime("%Y-%m")
    assert series[-1]["invoiced"] == 25.0 and series[-1]["paid"] == 10.0
    assert series[-1]["balance_end"] == 15.0
    assert series[0]["invoiced"] == 0.0


def test_api_billing_endpoints(api, db):
    c = _client(db, auto_apply=False, auto_credit=False)
    old = _invoice(db, c, period="08/2026", due_in_days=-10)
    new = _invoice(db, c, period="09/2026")
    _pay(db, c, 30.0, old)  # 5 a favor
    client_id, new_id = c.id, new.id
    db.close()

    summary = api.get(f"/api/clients/{client_id}/billing/summary").json()
    assert summary["credit_balance"] == 5.0 and summary["open_balance"] == 25.0
    assert summary["aging"]["current"] == 25.0
    assert summary["next_due_date"] is not None

    ledger = api.get(f"/api/clients/{client_id}/billing/ledger").json()
    assert ledger["total"] == 3 and ledger["closing_balance"] == 20.0
    assert ledger["entries"][0]["balance_after"] == 20.0  # orden descendente: lo último primero
    payments = api.get(f"/api/clients/{client_id}/billing/ledger", params={"type": "payment", "order": "asc"}).json()
    assert [e["type"] for e in payments["entries"]] == ["payment"]
    assert payments["totals"] == {"charges": 0.0, "credits": 30.0}
    page = api.get(f"/api/clients/{client_id}/billing/ledger", params={"page_size": 2, "page": 2}).json()
    assert len(page["entries"]) == 1
    assert api.get(f"/api/clients/{client_id}/billing/ledger", params={"q": "09/2026"}).json()["total"] == 1
    future = (datetime.now() + timedelta(days=1)).date().isoformat()
    after = api.get(f"/api/clients/{client_id}/billing/ledger", params={"date_from": future}).json()
    assert after["total"] == 0 and after["opening_balance"] == 20.0

    assert len(api.get(f"/api/clients/{client_id}/billing/monthly", params={"months": 6}).json()) == 6

    applied = api.post(f"/api/clients/{client_id}/billing/apply-credit")
    assert applied.status_code == 200 and applied.json() == {"applied": 5.0, "credit_balance": 0.0}
    assert api.get(f"/api/invoices/{new_id}").json()["status"] == "partial"
    assert api.post(f"/api/clients/{client_id}/billing/apply-credit").status_code == 400
    assert api.get("/api/clients/00000000-0000-0000-0000-000000000000/billing/summary").status_code == 404


def test_api_billing_audit(api, db):
    c = _client(db)
    other = _client(db, cedula="0102030405")
    inv = _invoice(db, c)
    foreign = _invoice(db, other)
    client_id, invoice_id, foreign_id = c.id, inv.id, foreign.id
    db.close()
    api.put(f"/api/invoices/{invoice_id}", json={"concept": "Mensualidad"})
    api.post("/api/payments", json={"invoice_id": str(invoice_id), "amount": 25, "method": "cash"})

    events = api.get(f"/api/clients/{client_id}/billing/audit", params={"invoice_id": str(invoice_id)}).json()
    # SQLite guarda created_at al segundo: dos eventos del mismo segundo no tienen orden garantizado.
    assert sorted(e["action"] for e in events) == ["CREATE_PAYMENT", "UPDATE_INVOICE"]
    edit = next(e for e in events if e["action"] == "UPDATE_INVOICE")
    assert edit["summary"] == "Factura editada" and edit["user_name"] == "Admin"
    assert api.get(f"/api/clients/{client_id}/billing/audit", params={"invoice_id": str(foreign_id)}).status_code == 404
    assert api.get(f"/api/clients/{client_id}/billing/audit").status_code == 400
