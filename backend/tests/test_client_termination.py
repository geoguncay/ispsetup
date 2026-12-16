"""
Fase 6 de docs/PLAN_INSTALACION_SERVICIOS.md: baja del servicio (días usados, cargo por cancelación con su
exoneración, cliente retirado fuera de los procesos automáticos) y el reporte de contratos.
"""
import uuid
from datetime import date
from unittest.mock import patch

from app.models.client import Client
from app.models.client_discount import ClientDiscount
from app.models.client_installation import ClientInstallation
from app.models.client_plan import ClientPlan
from app.models.client_termination import ClientTermination
from app.models.invoice import Invoice
from app.models.promotion import Promotion
from app.models.system_settings import SystemSettings
from app.services.contract import add_months
from tests.test_client_installations import (  # noqa: F401  (fixtures y ayudas compartidas)
    _create,
    _first_invoice,
    _headers,
    _itype,
    _plan,
    api,
    db,
    setup_db,
)

CUT = "app.services.termination.cut_in_router"


def _client(db, cid) -> Client:
    db.expire_all()
    return db.get(Client, cid)


def _terminate(api, cid, h=None, **kw):
    body = {"terminated_at": date.today().isoformat(), "reason": "moving", **kw}
    with patch(CUT) as cut:
        resp = api.post(f"/api/clients/{cid}/terminate", headers=h or _headers(api), json=body)
    return resp, cut


def _past_billing_start(months=3) -> str:
    return f"{add_months(date.today().replace(day=1), -months).isoformat()}T12:00:00"


def _invoices(db, cid) -> list[Invoice]:
    db.expire_all()
    return db.query(Invoice).filter(Invoice.client_id == cid).all()


def test_unbilled_period_is_billed_by_days_used(api, db):
    plan = _plan(db, price=30.0)
    created = _create(api, db, plan_id=str(plan.id), billing_start=_past_billing_start())
    resp, cut = _terminate(api, created["id"])
    assert resp.status_code == 200, resp.text
    cut.assert_called_once()

    inv = next(i for i in _invoices(db, created["id"]) if i.id == uuid.UUID(resp.json()["final_invoice_id"]))
    assert inv.kind is None  # ocupa el periodo en curso
    # Del 1 del mes a hoy, inclusive (día de corte 1 en los Ajustes del test).
    today = date.today()
    import calendar
    days_in = calendar.monthrange(today.year, today.month)[1]
    assert float(inv.amount) == round(30.0 * today.day / days_in, 2)
    assert f"{today.day} de {days_in} días" in inv.items[0].description


def test_billed_period_is_not_refunded(api, db):
    plan = _plan(db)
    created = _create(api, db, plan_id=str(plan.id), billing_start=_past_billing_start())
    period = date.today().strftime("%m/%Y")
    _first_invoice(db, created["id"], plan, period=period)
    resp, _ = _terminate(api, created["id"])
    assert resp.status_code == 200 and resp.json()["final_invoice_id"] is None
    assert len([i for i in _invoices(db, created["id"]) if i.period == period]) == 1


def test_penalty_invoice_uses_settings_tax_and_ends_the_contract(api, db):
    cfg = db.query(SystemSettings).first()
    cfg.early_termination_tax_rate = 12
    db.commit()
    plan = _plan(db)
    it = _itype(db, name="Gratis 12 m", mode="free_commitment", months=12)
    installed = add_months(date.today(), -3)
    created = _create(api, db, plan_id=str(plan.id), billing_start=_past_billing_start(),
                      installation={"installation_type_id": str(it.id), "installed_at": installed.isoformat()})
    _first_invoice(db, created["id"], plan, period=date.today().strftime("%m/%Y"))  # factura la instalación

    preview = api.get(f"/api/clients/{created['id']}/terminate/preview", headers=_headers(api)).json()
    assert preview["early_termination_fee"] == 45.0  # $60 × 9 / 12
    assert preview["period_already_billed"] is True

    resp, _ = _terminate(api, created["id"], reason="provider_change")
    data = resp.json()
    assert data["fee_calculated"] == 45.0 and data["fee_charged"] == 45.0
    penalty = db.get(Invoice, uuid.UUID(data["penalty_invoice_id"]))
    assert penalty.kind == "early_termination" and float(penalty.amount) == 45.0
    assert float(penalty.items[0].tax_rate) == 12.0

    client = _client(db, created["id"])
    assert client.terminated_at is not None and client.active is False and client.termination_reason == "provider_change"
    inst = db.query(ClientInstallation).filter(ClientInstallation.client_id == client.id).one()
    assert inst.status == "terminated_early" and float(inst.termination_fee) == 45.0
    assert all(cp.estado == "cancelado" for cp in db.query(ClientPlan).filter(ClientPlan.cliente_id == client.id))


def test_only_admins_waive_the_fee_and_need_a_reason(api, db):
    plan = _plan(db)
    it = _itype(db, name="Gratis 12 m", mode="free_commitment", months=12)
    created = _create(api, db, plan_id=str(plan.id), installation={"installation_type_id": str(it.id)})

    tec = _headers(api, "tec@test.com", "tecpass1234")
    assert _terminate(api, created["id"], h=tec, fee=0, fee_reason="Cortesía")[0].status_code == 403
    assert _terminate(api, created["id"], fee=0)[0].status_code == 400  # sin motivo
    resp, _ = _terminate(api, created["id"], fee=0, fee_reason="Se muda fuera de la cobertura")
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data["fee_charged"] == 0 and data["fee_calculated"] > 0 and data["penalty_invoice_id"] is None
    assert data["fee_reason"] == "Se muda fuera de la cobertura"


def test_technician_can_terminate_with_the_calculated_fee(api, db):
    plan = _plan(db)
    created = _create(api, db, plan_id=str(plan.id))
    resp, _ = _terminate(api, created["id"], h=_headers(api, "tec@test.com", "tecpass1234"))
    assert resp.status_code == 200 and resp.json()["fee_charged"] == 0


def test_retired_client_is_left_out(api, db):
    plan = _plan(db)
    promo = Promotion(name="Navidad", discount_type="percent", value=50, duration_months=3, applies_to="plan",
                      eligibility="all", active=True)
    db.add(promo)
    db.commit()
    created = _create(api, db, plan_id=str(plan.id), promotion_id=str(promo.id))
    h = _headers(api)
    assert _terminate(api, created["id"])[0].status_code == 200

    discount = db.query(ClientDiscount).filter(ClientDiscount.client_id == created["id"]).one()
    assert discount.status == "lost"
    # No se puede reactivar, suspender, cambiar de plan ni dar de baja otra vez.
    assert api.post(f"/api/clients/{created['id']}/reactivate", headers=h).status_code == 409
    assert api.post(f"/api/clients/{created['id']}/suspend", headers=h, params={"reason": "x"}).status_code == 409
    assert api.post(f"/api/clients/{created['id']}/assign-plan", headers=h,
                    params={"plan_id": str(plan.id)}).status_code == 409
    assert _terminate(api, created["id"])[0].status_code == 409

    # La facturación mensual lo ignora: ya no tiene plan activo ni suspendido.
    from app.workers.billing import generate_monthly_invoices
    generate_monthly_invoices(force=True)
    db.expire_all()
    assert not any(i.kind is None and i.period == date.today().strftime("%m/%Y")
                   for i in db.query(Invoice).filter(Invoice.client_id == created["id"]))


def test_retired_filter_in_client_list(api, db):
    plan = _plan(db)
    a = _create(api, db, plan_id=str(plan.id))
    _create(api, db, n=2, plan_id=str(plan.id), ip="192.168.10.60")
    _terminate(api, a["id"])
    h = _headers(api)
    retired = api.get("/api/clients", headers=h, params={"retired": True}).json()
    current = api.get("/api/clients", headers=h, params={"retired": False}).json()
    assert [c["id"] for c in retired["items"]] == [str(a["id"])]
    assert retired["items"][0]["terminated_at"] is not None
    assert str(a["id"]) not in [c["id"] for c in current["items"]]


def test_router_failure_saves_nothing(api, db):
    plan = _plan(db)
    created = _create(api, db, plan_id=str(plan.id), billing_start=_past_billing_start())
    with patch(CUT, side_effect=RuntimeError("router caído")):
        resp = api.post(f"/api/clients/{created['id']}/terminate", headers=_headers(api),
                        json={"terminated_at": date.today().isoformat(), "reason": "other"})
    assert resp.status_code == 502
    assert _client(db, created["id"]).terminated_at is None
    assert _invoices(db, created["id"]) == []
    assert db.query(ClientTermination).count() == 0


def test_future_date_is_rejected(api, db):
    plan = _plan(db)
    created = _create(api, db, plan_id=str(plan.id))
    resp, _ = _terminate(api, created["id"], terminated_at="2099-01-01")
    assert resp.status_code == 400


def test_contracts_report(api, db):
    plan = _plan(db)
    it = _itype(db, name="Gratis 12 m", mode="free_commitment", months=12)
    a = _create(api, db, plan_id=str(plan.id), installation={"installation_type_id": str(it.id)})
    # Permanencia que vence en ~1 mes.
    b = _create(api, db, n=2, plan_id=str(plan.id), ip="192.168.10.70", installation={
        "installation_type_id": str(it.id), "installed_at": add_months(date.today(), -11).isoformat(),
    })
    _terminate(api, a["id"], fee=10, fee_reason="Acuerdo")

    h = _headers(api)
    report = api.get("/api/reports/contracts", headers=h).json()
    assert report["terminations_count"] == 1
    assert report["fees_charged"] == 10.0 and report["fees_waived"] == round(report["fees_calculated"] - 10.0, 2)
    assert report["by_reason"][0]["reason"] == "moving"
    assert [r["client_id"] for r in report["commitments_ending"]] == [str(b["id"])]
    excel = api.get("/api/reports/contracts/excel", headers=h)
    assert excel.status_code == 200 and excel.content[:2] == b"PK"


def test_clients_report_counts_terminations_not_plan_changes(api, db):
    plan = _plan(db)
    other = _plan(db, name="Fibra 100M", price=30.0)
    a = _create(api, db, plan_id=str(plan.id))
    b = _create(api, db, n=2, plan_id=str(plan.id), ip="192.168.10.80")
    h = _headers(api)
    resp = api.post(f"/api/clients/{b['id']}/assign-plan", headers=h, params={"plan_id": str(other.id)})
    assert resp.status_code == 200, resp.text
    _terminate(api, a["id"])
    report = api.get("/api/reports/clients", headers=h).json()
    assert report["churned_in_period"] == 1
    assert report["total_clients"] == 1 and report["suspended_clients"] == 0
