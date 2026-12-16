"""
Fase 7 de docs/PLAN_INSTALACION_SERVICIOS.md: instalaciones del sistema anterior (servicio de pago único)
pasadas a tipos de instalación y a instalaciones del cliente, sin tocar las facturas.
"""
from app.models.client import Client
from app.models.client_installation import ClientInstallation
from app.models.custom_service import CustomService
from app.models.installation_type import InstallationType
from app.models.invoice import Invoice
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

URL = "/api/installation-types/legacy"


def _service(db, name="Instalación antena", price=50.0, recurring=False) -> CustomService:
    svc = CustomService(name=name, price=price, recurring=recurring,
                        category="addon" if recurring else "one_time", price_includes_tax=True)
    db.add(svc)
    db.commit()
    return svc


def _convert(api, ids, h=None, **kw):
    return api.post(f"{URL}/convert", headers=h or _headers(api),
                    json={"service_ids": [str(i) for i in ids], **kw})


def _installations(db, cid) -> list[ClientInstallation]:
    db.expire_all()
    return db.query(ClientInstallation).filter(ClientInstallation.client_id == cid).all()


def test_pending_service_becomes_a_pending_installation(api, db):
    plan = _plan(db)
    svc = _service(db)
    created = _create(api, db, plan_id=str(plan.id), custom_service_ids=[str(svc.id)])
    h = _headers(api)

    listed = api.get(URL, headers=h).json()
    assert [(c["name"], c["suggested"], c["pending_clients"], c["charged_invoices"]) for c in listed] == [
        ("Instalación antena", True, 1, 0)
    ]

    # Vista previa: calcula lo mismo y no guarda nada.
    dry = _convert(api, [svc.id], h, dry_run=True)
    assert dry.status_code == 200, dry.text
    assert dry.json()[0]["pending_created"] == 1 and dry.json()[0]["type_created"]
    db.expire_all()
    assert db.query(InstallationType).count() == 0
    assert [s.id for s in db.get(Client, created["id"]).custom_services] == [svc.id]

    resp = _convert(api, [svc.id], h)
    assert resp.status_code == 200, resp.text
    result = resp.json()[0]
    assert (result["type_created"], result["pending_created"], result["deactivated"]) == (True, 1, True)

    itype = db.query(InstallationType).one()
    assert (itype.name, itype.mode, float(itype.price), itype.commitment_months) == (
        "Instalación antena", "paid", 50.0, None)
    [inst] = _installations(db, created["id"])
    assert (inst.status, float(inst.charged_amount), inst.commitment_months) == ("pending", 50.0, None)
    client = db.get(Client, created["id"])
    assert client.custom_services == []
    assert db.get(CustomService, svc.id).active is False

    # Se cobra una sola vez, como línea de instalación.
    inv = _first_invoice(db, created["id"], plan)
    assert float(_line(inv, "installation").amount) == 50.0
    assert not [i for i in inv.items if i.kind == "one_time"]


def test_billed_service_is_recorded_as_charged_without_touching_the_invoice(api, db):
    plan = _plan(db)
    svc = _service(db)
    created = _create(api, db, plan_id=str(plan.id), custom_service_ids=[str(svc.id)])
    inv = _first_invoice(db, created["id"], plan)  # el sistema anterior: línea one_time y se quita el servicio
    before = (float(inv.amount), sorted((i.kind, float(i.amount)) for i in inv.items))

    resp = _convert(api, [svc.id])
    assert resp.status_code == 200, resp.text
    assert (resp.json()[0]["pending_created"], resp.json()[0]["charged_created"]) == (0, 1)
    [inst] = _installations(db, created["id"])
    assert (inst.status, inst.invoice_id, float(inst.charged_amount), inst.commitment_months) == (
        "charged", inv.id, 50.0, None)
    assert inst.installed_at == inv.issue_date.date()

    db.expire_all()
    inv = db.get(Invoice, inv.id)
    assert (float(inv.amount), sorted((i.kind, float(i.amount)) for i in inv.items)) == before

    # Repetirla no duplica nada y reutiliza el tipo.
    again = _convert(api, [svc.id]).json()[0]
    assert (again["type_created"], again["pending_created"], again["charged_created"]) == (False, 0, 0)
    assert len(_installations(db, created["id"])) == 1
    assert api.get(URL, headers=_headers(api)).json()[0]["charged_invoices"] == 0


def test_client_with_a_pending_installation_is_skipped(api, db):
    plan = _plan(db)
    svc = _service(db)
    it = _itype(db, name="Instalación fibra")
    created = _create(api, db, plan_id=str(plan.id), custom_service_ids=[str(svc.id)],
                      installation={"installation_type_id": str(it.id)})

    result = _convert(api, [svc.id]).json()[0]
    assert result["pending_created"] == 0 and len(result["skipped"]) == 1
    assert result["deactivated"] is False  # sigue asignado a ese cliente
    db.expire_all()
    assert [s.id for s in db.get(Client, created["id"]).custom_services] == [svc.id]
    assert len(_installations(db, created["id"])) == 1


def test_only_one_time_services_are_converted(api, db):
    monthly = _service(db, name="IP pública", price=5.0, recurring=True)
    resp = _convert(api, [monthly.id])
    assert resp.status_code == 400
    assert api.get(URL, headers=_headers(api)).json() == []
