"""
Fase 5 de docs/PLAN_INSTALACION_SERVICIOS.md: contrato en el perfil del cliente (permanencia, precio
especial, instalación) y las columnas nuevas de la exportación.
"""
import csv
import io
import uuid
from datetime import date, timedelta

from app.models.audit_log import AuditLog
from app.models.client import Client
from app.models.client_installation import ClientInstallation
from app.models.invoice import Invoice
from app.services.contract import add_months
from tests.test_client_installations import (  # noqa: F401  (fixtures y ayudas compartidas)
    _create,
    _first_invoice,
    _headers,
    _itype,
    _line,
    _plan,
    api,
    db,
    setup_db,
)


def _installations(db, client_id) -> list[ClientInstallation]:
    db.expire_all()
    return db.query(ClientInstallation).filter(ClientInstallation.client_id == client_id).all()


# ── Contrato ──────────────────────────────────────────────────────────────────────────────────


def test_contract_shows_plan_installation_and_progress(api, db):
    plan = _plan(db)
    it = _itype(db, name="Instalación gratis 12 m", mode="free_commitment", months=12)
    installed = add_months(date.today(), -3)
    created = _create(api, db, plan_id=str(plan.id),
                      installation={"installation_type_id": str(it.id), "installed_at": installed.isoformat()})

    data = api.get(f"/api/clients/{created['id']}/contract", headers=_headers(api)).json()
    assert data["plan"]["name"] == "Fibra 50M" and data["plan"]["monthly_amount"] == 20.0
    assert data["plan"]["agreed_price"] is None
    assert data["installations"][0]["name"] == "Instalación gratis 12 m"
    # Instalado hace 3 meses: va en el mes 4 de 12, quedan 9.
    assert data["commitment_months"] == 12 and data["months_remaining"] == 9 and data["current_month"] == 4
    assert data["early_termination_fee"] == 45.0  # $60 × 9 / 12


def test_contract_without_commitment(api, db):
    plan = _plan(db)
    created = _create(api, db, plan_id=str(plan.id))
    data = api.get(f"/api/clients/{created['id']}/contract", headers=_headers(api)).json()
    assert data["in_commitment"] is False and data["current_month"] is None and data["installations"] == []


# ── Precio especial ───────────────────────────────────────────────────────────────────────────


def test_agreed_price_is_billed_until_its_end_and_audited(api, db):
    plan = _plan(db)
    created = _create(api, db, plan_id=str(plan.id))
    h = _headers(api)
    url = f"/api/clients/{created['id']}/agreed-price"

    resp = api.put(url, headers=h, json={"agreed_price": 15, "until": "2027-03-01", "reason": "Cliente corporativo"})
    assert resp.status_code == 200, resp.text
    assert resp.json()["plan"]["agreed_price"] == 15.0 and resp.json()["plan"]["price_locked_until"] == "2027-03-01"

    inv = _first_invoice(db, created["id"], plan, period="01/2027")
    assert _line(inv, "plan").unit_price == 15.0
    # Al llegar la fecha de fin vuelve al precio del catálogo y el precio especial se borra.
    inv = _first_invoice(db, created["id"], plan, period="03/2027")
    assert _line(inv, "plan").unit_price == 20.0

    db.expire_all()
    log = db.query(AuditLog).filter(AuditLog.action == "SET_AGREED_PRICE").one()
    assert "Cliente corporativo" in str(log.detail) and "15.0" in str(log.detail)


def test_agreed_price_rules(api, db):
    plan = _plan(db)
    created = _create(api, db, plan_id=str(plan.id))
    url = f"/api/clients/{created['id']}/agreed-price"
    yesterday = (date.today() - timedelta(days=1)).isoformat()

    tec = _headers(api, "tec@test.com", "tecpass1234")
    future = (date.today() + timedelta(days=90)).isoformat()
    assert api.put(url, headers=tec, json={"agreed_price": 15, "until": future, "reason": "xxx"}).status_code == 403
    h = _headers(api)
    assert api.put(url, headers=h, json={"agreed_price": 15, "until": yesterday, "reason": "xxx"}).status_code == 400
    assert api.put(url, headers=h, json={"agreed_price": 15, "reason": "xxx"}).status_code == 422  # sin fecha de fin

    assert api.post(f"{url}/clear", headers=h, json={"reason": "No tenía"}).status_code == 409
    api.put(url, headers=h, json={"agreed_price": 15, "until": future, "reason": "Promo local"})
    resp = api.post(f"{url}/clear", headers=h, json={"reason": "Terminó el acuerdo"})
    assert resp.status_code == 200 and resp.json()["plan"]["agreed_price"] is None


# ── Instalación desde el perfil ───────────────────────────────────────────────────────────────


def test_add_installation_to_existing_client(api, db):
    plan = _plan(db)
    it = _itype(db, name="Reinstalación", price=30.0)
    created = _create(api, db, plan_id=str(plan.id))
    url = f"/api/clients/{created['id']}/installations"

    tec = _headers(api, "tec@test.com", "tecpass1234")
    assert api.post(url, headers=tec, json={"installation_type_id": str(it.id)}).status_code == 403
    resp = api.post(url, headers=_headers(api), json={"installation_type_id": str(it.id)})
    assert resp.status_code == 201, resp.text
    assert resp.json()["status"] == "pending"

    inv = _first_invoice(db, created["id"], plan)
    assert _line(inv).amount == 30.0
    assert _installations(db, created["id"])[0].status == "charged"


def test_add_installation_as_separate_invoice(api, db):
    plan = _plan(db)
    it = _itype(db, name="Reinstalación", price=30.0)
    created = _create(api, db, plan_id=str(plan.id))
    resp = api.post(f"/api/clients/{created['id']}/installations", headers=_headers(api),
                    json={"installation_type_id": str(it.id), "charge_mode": "separate_invoice"})
    assert resp.status_code == 201 and resp.json()["status"] == "charged"
    inv = db.get(Invoice, uuid.UUID(resp.json()["invoice_id"]))
    assert inv.kind == "installation" and float(inv.amount) == 30.0


def test_edit_pending_installation_amount_and_mode(api, db):
    plan = _plan(db)
    it = _itype(db)
    created = _create(api, db, plan_id=str(plan.id), installation={"installation_type_id": str(it.id)})
    inst = _installations(db, created["id"])[0]
    url = f"/api/clients/{created['id']}/installations/{inst.id}"
    h = _headers(api)

    assert api.patch(url, headers=h, json={"charged_amount": 40}).status_code == 400  # sin motivo
    resp = api.patch(url, headers=h, json={"charged_amount": 40, "price_change_reason": "Vecino referido"})
    assert resp.status_code == 200, resp.text
    assert resp.json()["charged_amount"] == 40.0 and resp.json()["discount_amount"] == 20.0

    # Pasar a factura aparte la emite en el acto; después ya no se puede cambiar el monto.
    resp = api.patch(url, headers=h, json={"charge_mode": "separate_invoice"})
    assert resp.json()["status"] == "charged" and resp.json()["invoice_id"]
    assert api.patch(url, headers=h, json={"charged_amount": 30, "price_change_reason": "x"}).status_code == 409


def test_changing_installation_date_moves_the_commitment(api, db):
    plan = _plan(db)
    it = _itype(db, name="Gratis 12 m", mode="free_commitment", months=12)
    created = _create(api, db, plan_id=str(plan.id), installation={"installation_type_id": str(it.id)})
    inst = _installations(db, created["id"])[0]
    url = f"/api/clients/{created['id']}/installations/{inst.id}"
    h = _headers(api)
    new_date = add_months(date.today(), -2)

    assert api.patch(url, headers=h, json={"installed_at": new_date.isoformat()}).status_code == 400  # sin motivo
    future = (date.today() + timedelta(days=5)).isoformat()
    assert api.patch(url, headers=h, json={"installed_at": future, "reason": "x"}).status_code == 400
    resp = api.patch(url, headers=h, json={"installed_at": new_date.isoformat(), "reason": "Se instaló antes"})
    assert resp.status_code == 200
    contract = api.get(f"/api/clients/{created['id']}/contract", headers=h).json()
    assert contract["end"] == add_months(new_date, 12).isoformat()


def test_waive_pending_installation_removes_commitment(api, db):
    plan = _plan(db)
    it = _itype(db, name="Gratis 12 m", mode="free_commitment", months=12)
    created = _create(api, db, plan_id=str(plan.id), installation={"installation_type_id": str(it.id)})
    inst = _installations(db, created["id"])[0]
    url = f"/api/clients/{created['id']}/installations/{inst.id}/waive"
    h = _headers(api)

    resp = api.post(url, headers=h, json={"reason": "Error en el alta"})
    assert resp.status_code == 200 and resp.json()["status"] == "waived"
    contract = api.get(f"/api/clients/{created['id']}/contract", headers=h).json()
    assert contract["in_commitment"] is False
    inv = _first_invoice(db, created["id"], plan)
    assert not any(i.kind == "installation" for i in inv.items)
    assert api.post(url, headers=h, json={"reason": "Otra vez"}).status_code == 409


# ── Exportación ───────────────────────────────────────────────────────────────────────────────


def test_full_export_has_contract_columns(api, db):
    plan = _plan(db)
    it = _itype(db, name="Gratis 12 m", mode="free_commitment", months=12)
    created = _create(api, db, plan_id=str(plan.id), installation={"installation_type_id": str(it.id)})
    _create(api, db, n=2, plan_id=str(plan.id), ip="192.168.10.50")
    h = _headers(api)
    future = (date.today() + timedelta(days=60)).isoformat()
    api.put(f"/api/clients/{created['id']}/agreed-price", headers=h,
            json={"agreed_price": 18, "until": future, "reason": "Acuerdo"})

    resp = api.get("/api/clients/export", headers=h, params={"format": "csv", "detail": "full"})
    assert resp.status_code == 200, resp.text
    rows = list(csv.DictReader(io.StringIO(resp.content.decode("utf-8-sig"))))
    by_id = {r["id"]: r for r in rows}
    mine = by_id[str(created["id"])]
    assert mine["precio_pactado"] == "18.00" and mine["precio_pactado_hasta"] == future
    assert mine["instalacion"] == "Gratis 12 m" and mine["instalacion_estado"] == "pendiente"
    # Sin fecha de instalación cuenta desde el inicio de facturación del alta (2027-01-01).
    installed = _installations(db, created["id"])[0].installed_at
    assert mine["permanencia_hasta"] == add_months(installed, 12).isoformat()
    # La permanencia aún no empieza: el cargo no pasa del beneficio completo ($60 × 12 / 12).
    assert mine["cargo_cancelacion_hoy"] == "60.00"
    other = next(r for r in rows if r["id"] != str(created["id"]))
    assert other["instalacion"] == "" and other["permanencia_hasta"] == ""

    basic = api.get("/api/clients/export", headers=h, params={"format": "csv"}).content.decode("utf-8-sig")
    assert "precio_pactado" not in basic.splitlines()[0]


def test_contract_for_client_model_is_unchanged(db, api):
    # contract_for y contracts_for dan el mismo resultado.
    from app.services.contract import contract_for, contracts_for

    plan = _plan(db)
    it = _itype(db, name="Gratis 12 m", mode="free_commitment", months=12)
    created = _create(api, db, plan_id=str(plan.id), installation={"installation_type_id": str(it.id)})
    client = db.get(Client, created["id"])
    one = contract_for(db, client)
    many, inst = contracts_for(db, [client])[client.id]
    assert one.end == many.end and inst.name == "Gratis 12 m"
