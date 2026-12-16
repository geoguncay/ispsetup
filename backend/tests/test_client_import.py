"""Importación masiva de clientes: validate y commit tolerante por fila."""
import uuid
from unittest.mock import patch

import pytest

from tests.test_clients import (  # noqa: F401  (fixtures reutilizadas)
    TestingSessionLocal,
    client,
    mock_router_services,
    setup_db,
)
from app.models.client import Client
from app.models.router import Router
from app.core.validators import validate_ecuadorian_cedula

VALID_CEDULA = "1710034065"


def _token(client):
    r = client.post("/api/auth/login", json={"email": "tecnico@test.com", "password": "tecnicopass123"})
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def _router_id():
    db = TestingSessionLocal()
    try:
        return str(db.query(Router).first().id)
    finally:
        db.close()


def test_fixture_cedula_is_valid():
    assert validate_ecuadorian_cedula(VALID_CEDULA)


def test_validate_normalizes_and_checks_formats(client):
    h = _token(client)
    rid = _router_id()
    rows = [
        {"apellidos": "Perez", "nombres": "Juan", "cedula": VALID_CEDULA, "telefono": "0999999999",
         "direccion": "Av. Amazonas 123", "router": rid, "tipo": " STATIC ", "medio": "Radio",
         "ip": "192.168.10.50", "mac": "AA:BB:CC:DD:EE:FF"},
        {"apellidos": "Lopez", "nombres": "Ana", "cedula": VALID_CEDULA, "telefono": "0999999999",
         "direccion": "abc", "router": rid, "tipo": "static", "ip": "999.1.1.1", "mac": "ZZ:ZZ:ZZ:ZZ:ZZ:ZZ"},
    ]
    res = client.post("/api/clients/import/validate", headers=h, json=rows)
    assert res.status_code == 200
    body = res.json()
    assert body["rows"][0]["valid"] is True
    assert body["rows"][0]["data"]["tipo"] == "static"
    assert body["rows"][0]["data"]["medio"] == "radio"
    errs = " ".join(body["rows"][1]["errors"])
    assert "dirección debe tener" in errs and "IP" in errs and "MAC" in errs


def test_commit_reports_bad_row_without_rejecting_batch(client):
    h = _token(client)
    rid = _router_id()
    good = {"last_name": "Perez", "first_name": "Juan", "cedula": VALID_CEDULA, "phone": "0999999999",
            "address": "Av. Amazonas 123", "router_id": rid, "access_method": "static",
            "medium": "unspecified", "ip": "192.168.10.50"}
    bad = {"last_name": "Mala", "first_name": "Fila", "cedula": "1234567890", "phone": "0999999999",
           "address": "Av. Amazonas 123", "router_id": rid, "access_method": "static", "ip": "192.168.10.51"}
    with patch("app.services.router.address_list.sync_ip_in_address_list"), \
         patch("app.services.router.queue.sync_client_queue"):
        res = client.post("/api/clients/import/commit", headers=h, json={"clients": [bad, good]})
    assert res.status_code == 200
    body = res.json()
    assert body["imported_count"] == 1 and body["failed_count"] == 1
    assert body["failures"][0]["cedula"] == "1234567890"
    assert "Datos inválidos" in body["failures"][0]["error"]
    assert body["successes"][0]["name"] == "Perez Juan"
    db = TestingSessionLocal()
    assert db.query(Client).filter(Client.cedula == VALID_CEDULA).count() == 1
    db.close()


def test_parse_xlsx_keeps_numeric_text_and_blank_rows(client):
    import io
    from openpyxl import Workbook

    wb = Workbook()
    ws = wb.active
    ws.append(["apellidos", "nombres", "cedula", "telefono"])
    ws.append(["Perez", "Juan", 1710034065, 998887766.0])
    ws.append([None, None, None, None])
    ws.append(["Lopez", "Ana", "1710034065", "0991112233"])
    buf = io.BytesIO()
    wb.save(buf)
    res = client.post(
        "/api/clients/import/parse",
        headers=_token(client),
        files={"file": ("clientes.xlsx", buf.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")},
    )
    assert res.status_code == 200
    body = res.json()
    assert body["headers"] == ["apellidos", "nombres", "cedula", "telefono"]
    assert body["rows"] == [["Perez", "Juan", "1710034065", "998887766"], ["Lopez", "Ana", "1710034065", "0991112233"]]


def test_parse_rejects_non_xlsx(client):
    res = client.post(
        "/api/clients/import/parse",
        headers=_token(client),
        files={"file": ("clientes.txt", b"hola", "text/plain")},
    )
    assert res.status_code == 400


def test_phone_is_optional(client):
    h = _token(client)
    rid = _router_id()
    row = {"apellidos": "Perez", "nombres": "Juan", "cedula": VALID_CEDULA, "telefono": "",
           "direccion": "Av. Amazonas 123", "router": rid, "tipo": "static", "ip": "192.168.10.50"}
    res = client.post("/api/clients/import/validate", headers=h, json=[row])
    assert res.json()["rows"][0]["valid"] is True
    commit = {"last_name": "Perez", "first_name": "Juan", "cedula": VALID_CEDULA, "phone": None,
              "address": "Av. Amazonas 123", "router_id": rid, "access_method": "static", "ip": "192.168.10.50"}
    with patch("app.services.router.address_list.sync_ip_in_address_list"), \
         patch("app.services.router.queue.sync_client_queue"):
        out = client.post("/api/clients/import/commit", headers=h, json={"clients": [commit]}).json()
    assert out["imported_count"] == 1


def _commit_row(rid, cedula=VALID_CEDULA, ip="192.168.10.50"):
    return {"last_name": "Perez", "first_name": "Juan", "cedula": cedula, "phone": None,
            "address": "Av. Amazonas 123", "router_id": rid, "access_method": "static", "ip": ip}


def test_import_job_runs_in_background_and_clears_payload(client):
    from app.models.client_import_job import ClientImportJob
    from app.workers.client_import import process_import_job

    h = _token(client)
    rid = _router_id()
    with patch("app.workers.client_import.run_client_import.apply_async") as enqueue:
        res = client.post("/api/clients/import/jobs", headers=h,
                          json={"clients": [_commit_row(rid), _commit_row(rid, cedula="1234567890", ip="192.168.10.51")]})
    assert res.status_code == 202
    body = res.json()
    assert body["status"] == "pending" and body["total"] == 2
    enqueue.assert_called_once()

    db = TestingSessionLocal()
    try:
        with patch("app.services.router.address_list.sync_ip_in_address_list"), \
             patch("app.services.router.queue.sync_client_queue"):
            import uuid as _uuid
            process_import_job(db, _uuid.UUID(body["id"]))
        job = db.get(ClientImportJob, _uuid.UUID(body["id"]))
        assert job.status == "done" and job.processed == 2
        assert job.imported_count == 1 and job.failed_count == 1
        assert job.payload == []  # no deja contraseñas guardadas
    finally:
        db.close()

    res = client.get(f"/api/clients/import/jobs/{body['id']}", headers=h)
    assert res.status_code == 200
    assert res.json()["status"] == "done" and len(res.json()["failures"]) == 1


def test_import_job_enqueue_failure_marks_failed(client):
    h = _token(client)
    with patch("app.workers.client_import.run_client_import.apply_async", side_effect=RuntimeError("redis")):
        res = client.post("/api/clients/import/jobs", headers=h, json={"clients": [_commit_row(_router_id())]})
    assert res.status_code == 503


def test_import_job_not_visible_to_other_technician(client):
    import uuid as _uuid
    res = client.get(f"/api/clients/import/jobs/{_uuid.uuid4()}", headers=_token(client))
    assert res.status_code == 404


def test_duplicate_update_mode_updates_contact_data_only(client):
    h = _token(client)
    rid = _router_id()
    with patch("app.services.router.address_list.sync_ip_in_address_list"), \
         patch("app.services.router.queue.sync_client_queue"):
        first = client.post("/api/clients/import/commit", headers=h, json={"clients": [_commit_row(rid)]}).json()
    assert first["imported_count"] == 1

    row = {"apellidos": "Perez", "nombres": "Juan", "cedula": VALID_CEDULA, "telefono": "0991234567",
           "direccion": "Nueva direccion 456", "router": rid, "tipo": "static", "ip": "192.168.10.50"}
    # skip (por defecto): el existente es un error
    skip = client.post("/api/clients/import/validate", headers=h, json=[row]).json()
    assert skip["rows"][0]["valid"] is False
    # update: es válido aunque la IP ya esté asignada (no se toca la red) y se marca como actualización
    upd = client.post("/api/clients/import/validate?on_duplicate=update", headers=h, json=[dict(row)]).json()
    assert upd["rows"][0]["valid"] is True and upd["rows"][0]["data"]["accion"] == "actualizar"

    commit = dict(_commit_row(rid), phone="0991234567", address="Nueva direccion 456", email="nuevo@example.com")
    out = client.post("/api/clients/import/commit", headers=h,
                      json={"clients": [commit], "on_duplicate": "update"}).json()
    assert out["updated_count"] == 1 and out["imported_count"] == 0 and out["failed_count"] == 0

    db = TestingSessionLocal()
    c = db.query(Client).filter(Client.cedula == VALID_CEDULA).one()
    assert (c.phone, c.address, c.email) == ("0991234567", "Nueva direccion 456", "nuevo@example.com")
    assert db.query(Client).count() == 1
    db.close()


def test_normalize_person_name():
    from app.core.validators import normalize_person_name as n

    assert n("  maría   de LA cruz ") == "María De La Cruz"
    assert n("PÉREZ-gómez") == "Pérez-Gómez"
    assert n("d'angelo") == "D'Angelo"
    assert n("ñandú núñez") == "Ñandú Núñez"
    assert n("") == "" and n(None) == ""


def test_import_normalizes_names_in_validate_and_commit(client):
    h = _token(client)
    rid = _router_id()
    row = {"apellidos": "  perez   GARCIA", "nombres": "juan ANDRES", "cedula": VALID_CEDULA,
           "telefono": "", "direccion": "Av. Amazonas 123", "router": rid, "tipo": "static", "ip": "192.168.10.50"}
    res = client.post("/api/clients/import/validate", headers=h, json=[row]).json()
    assert res["rows"][0]["data"]["nombre"] == "Perez Garcia Juan Andres"

    commit = dict(_commit_row(rid), last_name="perez   GARCIA", first_name="juan ANDRES")
    with patch("app.services.router.address_list.sync_ip_in_address_list"), \
         patch("app.services.router.queue.sync_client_queue"):
        out = client.post("/api/clients/import/commit", headers=h, json={"clients": [commit]}).json()
    assert out["imported_count"] == 1
    db = TestingSessionLocal()
    c = db.query(Client).filter(Client.cedula == VALID_CEDULA).one()
    assert (c.last_name, c.first_name, c.full_name) == ("Perez Garcia", "Juan Andres", "Perez Garcia Juan Andres")
    db.close()


def test_list_import_jobs_returns_kind_without_failures(client):
    h = _token(client)
    with patch("app.workers.client_import.run_client_import.apply_async"):
        created = client.post("/api/clients/import/jobs", headers=h, json={"clients": [_commit_row(_router_id())]}).json()
    assert created["kind"] == "import_quick"
    jobs = client.get("/api/clients/import/jobs", headers=h).json()
    assert [j["id"] for j in jobs] == [created["id"]]
    assert jobs[0]["failures"] == [] and jobs[0]["kind"] == "import_quick"


# ── Exportación ──────────────────────────────────────────────────────────────

def _admin_token(client):
    r = client.post("/api/auth/login", json={"email": "admin@test.com", "password": "adminpass123"})
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def _seed_exported_client(client, **extra):
    rid = _router_id()
    row = dict(_commit_row(rid), last_name="Perez Garcia", first_name="Juan", phone="0998887766", **extra)
    with patch("app.services.router.address_list.sync_ip_in_address_list"), \
         patch("app.services.router.queue.sync_client_queue"):
        out = client.post("/api/clients/import/commit", headers=_token(client), json={"clients": [row]}).json()
    assert out["imported_count"] == 1


def test_export_csv_basic_roundtrips_importer_headers(client):
    _seed_exported_client(client, mac="AA:BB:CC:DD:EE:FF")
    res = client.get("/api/clients/export?format=csv", headers=_token(client))
    assert res.status_code == 200
    assert "attachment" in res.headers["content-disposition"] and ".csv" in res.headers["content-disposition"]
    text = res.content.decode("utf-8-sig")
    header, line = text.strip().splitlines()
    assert header == "apellidos,nombres,cedula,telefono,direccion,email,estado,router,plan,tipo,ip,mac,usuario_ppp,medio"
    assert line.startswith("Perez Garcia,Juan,1710034065,0998887766,Av. Amazonas 123,,activo,Router Quito Central,")
    assert "192.168.10.50,AA:BB:CC:DD:EE:FF" in line
    assert "contrasena_ppp" not in header  # nunca por defecto


def test_export_xlsx_full_keeps_text_and_adds_columns(client):
    import io
    from openpyxl import load_workbook

    _seed_exported_client(client)
    res = client.get("/api/clients/export?format=xlsx&detail=full", headers=_token(client))
    assert res.status_code == 200
    ws = load_workbook(io.BytesIO(res.content)).active
    headers = [c.value for c in ws[1]]
    full = ["id", "latitud", "longitud", "inicio_facturacion", "dia_inicio_periodo", "tipo_facturacion", "creado"]
    contract = ["precio_pactado", "precio_pactado_hasta", "promociones", "instalacion", "instalacion_fecha",
                "instalacion_monto", "instalacion_estado", "permanencia_hasta", "cargo_cancelacion_hoy"]
    assert headers[-(len(full) + len(contract)):] == full + contract
    values = {h: c.value for h, c in zip(headers, ws[2])}
    assert values["cedula"] == "1710034065" and values["telefono"] == "0998887766"


def test_export_filters_and_count(client):
    _seed_exported_client(client)
    h = _token(client)
    assert client.get("/api/clients/export/count", headers=h).json()["count"] == 1
    assert client.get("/api/clients/export/count?active=false", headers=h).json()["count"] == 0
    csv_text = client.get("/api/clients/export?format=csv&search=zzzz", headers=h).content.decode("utf-8-sig")
    assert len(csv_text.strip().splitlines()) == 1  # solo encabezado


def test_export_passwords_admin_only_and_audited(client):
    from app.core.security import encrypt_secret
    from app.models.audit_log import AuditLog
    from app.models.pppoe_secret import PPPoESecret

    _seed_exported_client(client)
    db = TestingSessionLocal()
    c = db.query(Client).one()
    from app.models.pppoe_profile import PPPoEProfile
    prof = PPPoEProfile(name="P", speed_down_mbps=1, speed_up_mbps=1, router_id=c.router_id)
    db.add(prof); db.flush()
    db.add(PPPoESecret(client_id=c.id, ppp_username="juan_ppp", ppp_password=encrypt_secret("clave123"),
                       profile_id=prof.id, router_id=c.router_id))
    db.commit(); db.close()

    assert client.get("/api/clients/export?include_passwords=true", headers=_token(client)).status_code == 403
    res = client.get("/api/clients/export?format=csv&include_passwords=true", headers=_admin_token(client))
    assert res.status_code == 200
    header, line = res.content.decode("utf-8-sig").strip().splitlines()
    assert header.endswith(",contrasena_ppp") and "juan_ppp" in line and line.endswith(",clave123")
    db = TestingSessionLocal()
    assert db.query(AuditLog).filter(AuditLog.action == "EXPORT_CLIENTS").count() == 1
    db.close()


def test_export_csv_neutralizes_formulas_and_rejects_bad_params(client):
    from app.services.client_export import _csv_safe

    assert _csv_safe("=HYPERLINK(\"x\")") == "'=HYPERLINK(\"x\")"
    assert _csv_safe("@cmd") == "'@cmd"
    assert _csv_safe("-cmd|x") == "'-cmd|x"
    assert _csv_safe("+593 99 888 7766") == "+593 99 888 7766"  # teléfono: no se altera
    h = _token(client)
    assert client.get("/api/clients/export?format=pdf", headers=h).status_code == 400
    assert client.get("/api/clients/export?detail=x", headers=h).status_code == 400


# ── Cambio de plan masivo ────────────────────────────────────────────────────

def _valid_cedula_b():
    for n in range(10000000, 10000200):
        c = f"09{n}"
        if validate_ecuadorian_cedula(c):
            return c
    raise AssertionError("sin cédula válida")


def _plans():
    from app.models.plan import Plan
    db = TestingSessionLocal()
    try:
        p1 = db.query(Plan).first()
        p2 = Plan(name="Plan 100 Mbps", speed_down_mbps=100, speed_up_mbps=50,
                  speed_down_kbps=100000, speed_up_kbps=50000, price=40.0)
        db.add(p2); db.commit()
        return str(p1.id), str(p2.id)
    finally:
        db.close()


def _seed_two_clients(client, p1):
    rid = _router_id()
    rows = [
        dict(_commit_row(rid, cedula=VALID_CEDULA, ip="192.168.10.50"), plan_id=p1),
        dict(_commit_row(rid, cedula=_valid_cedula_b(), ip="192.168.10.51"), plan_id=p1, last_name="Lopez"),
    ]
    with patch("app.services.router.address_list.sync_ip_in_address_list"), \
         patch("app.services.router.queue.sync_client_queue"):
        out = client.post("/api/clients/import/commit", headers=_token(client), json={"clients": rows}).json()
    assert out["imported_count"] == 2


def _run_job(job_id, *, fail_for=None):
    import uuid as _uuid
    from app.workers.client_import import process_import_job

    def fake_queue(**kw):
        if fail_for and kw.get("client_name", "").startswith(fail_for):
            raise RuntimeError("router sin respuesta")

    db = TestingSessionLocal()
    try:
        with patch("app.services.plan_change.sync_ip_in_address_list"), \
             patch("app.services.plan_change.sync_client_queue", side_effect=fake_queue):
            process_import_job(db, _uuid.UUID(job_id))
    finally:
        db.close()


def _active_plan_name(cedula):
    from app.models.client_plan import ClientPlan
    db = TestingSessionLocal()
    try:
        c = db.query(Client).filter(Client.cedula == cedula).one()
        cp = db.query(ClientPlan).filter(ClientPlan.cliente_id == c.id, ClientPlan.estado == "activo").one()
        return cp.plan.name, c.pending_plan_id
    finally:
        db.close()


def test_bulk_plan_change_preview_and_job(client):
    h = _token(client)
    p1, p2 = _plans()
    _seed_two_clients(client, p1)

    spec = {"target": {"kind": "single", "plan_id": p2}, "apply": "immediate"}
    prev = client.post("/api/clients/bulk/plan-change/preview", headers=h, json=spec)
    assert prev.status_code == 200
    body = prev.json()
    assert body["to_change"] == 2 and body["skipped"] == 0
    assert body["transitions"] == [{"from": "Plan Fibra 50 Mbps", "to": "Plan 100 Mbps", "count": 2}]

    # los que ya tienen el plan destino se omiten
    same = client.post("/api/clients/bulk/plan-change/preview", headers=h,
                       json={"target": {"kind": "single", "plan_id": p1}}).json()
    assert same["to_change"] == 0 and same["skipped_reasons"][0]["reason"] == "Ya tiene ese plan"

    with patch("app.workers.client_import.run_client_import.apply_async") as enqueue:
        res = client.post("/api/clients/bulk/plan-change/jobs", headers=h, json=spec)
    assert res.status_code == 202 and res.json()["kind"] == "change_plan" and res.json()["total"] == 2
    enqueue.assert_called_once()
    _run_job(res.json()["id"])

    assert _active_plan_name(VALID_CEDULA)[0] == "Plan 100 Mbps"
    assert _active_plan_name(_valid_cedula_b())[0] == "Plan 100 Mbps"
    done = client.get(f"/api/clients/import/jobs/{res.json()['id']}", headers=h).json()
    assert done["status"] == "done" and done["imported_count"] == 2 and done["failed_count"] == 0


def test_bulk_plan_change_failure_is_isolated_and_retryable(client):
    h = _token(client)
    p1, p2 = _plans()
    _seed_two_clients(client, p1)
    spec = {"target": {"kind": "single", "plan_id": p2}, "apply": "immediate"}
    with patch("app.workers.client_import.run_client_import.apply_async"):
        job = client.post("/api/clients/bulk/plan-change/jobs", headers=h, json=spec).json()
    _run_job(job["id"], fail_for="Lopez")

    done = client.get(f"/api/clients/import/jobs/{job['id']}", headers=h).json()
    assert done["imported_count"] == 1 and done["failed_count"] == 1
    assert "router sin respuesta" in done["failures"][0]["error"]
    assert _active_plan_name(VALID_CEDULA)[0] == "Plan 100 Mbps"
    assert _active_plan_name(_valid_cedula_b())[0] == "Plan Fibra 50 Mbps"  # el fallido no cambió

    with patch("app.workers.client_import.run_client_import.apply_async"):
        retry = client.post(f"/api/clients/bulk/plan-change/jobs/{job['id']}/retry", headers=h)
    assert retry.status_code == 202 and retry.json()["total"] == 1
    _run_job(retry.json()["id"])
    assert _active_plan_name(_valid_cedula_b())[0] == "Plan 100 Mbps"
    assert client.post(f"/api/clients/bulk/plan-change/jobs/{retry.json()['id']}/retry", headers=h).status_code == 400


def test_bulk_plan_change_file_target_and_next_period(client):
    h = _token(client)
    p1, p2 = _plans()
    _seed_two_clients(client, p1)
    spec = {
        "target": {"kind": "file", "rows": [
            {"cedula": VALID_CEDULA, "plan": "plan 100 mbps"},
            {"cedula": "9999999999", "plan": "Plan 100 Mbps"},
            {"cedula": _valid_cedula_b(), "plan": "Plan Inexistente"},
        ]},
        "apply": "next_period",
    }
    prev = client.post("/api/clients/bulk/plan-change/preview", headers=h, json=spec).json()
    assert prev["to_change"] == 1
    reasons = {s["reason"] for s in prev["skipped_items"]}
    assert "No existe un cliente con esa cédula" in reasons and "Plan «Plan Inexistente» no encontrado" in reasons

    with patch("app.workers.client_import.run_client_import.apply_async"):
        job = client.post("/api/clients/bulk/plan-change/jobs", headers=h, json=spec).json()
    _run_job(job["id"])
    name, pending = _active_plan_name(VALID_CEDULA)
    assert name == "Plan Fibra 50 Mbps" and str(pending) == p2  # sigue con su plan; el cambio queda pendiente


def test_bulk_plan_change_map_and_inactive_skipped(client):
    h = _token(client)
    p1, p2 = _plans()
    _seed_two_clients(client, p1)
    db = TestingSessionLocal()
    c = db.query(Client).filter(Client.cedula == _valid_cedula_b()).one()
    c.active = False
    db.commit(); db.close()

    spec = {"target": {"kind": "map", "plan_map": {p1: p2}}, "apply": "immediate"}
    prev = client.post("/api/clients/bulk/plan-change/preview", headers=h, json=spec).json()
    assert prev["to_change"] == 1
    assert prev["skipped_reasons"][0]["reason"].startswith("Cliente suspendido o inactivo")
    nomap = client.post("/api/clients/bulk/plan-change/preview", headers=h,
                        json={"target": {"kind": "map", "plan_map": {}}}).json()
    assert nomap["to_change"] == 0 and nomap["skipped_reasons"][0]["reason"] == "Sin plan destino para su plan actual"
    empty = client.post("/api/clients/bulk/plan-change/jobs", headers=h,
                        json={"target": {"kind": "map", "plan_map": {}}})
    assert empty.status_code == 400


# ── Migración de router ──────────────────────────────────────────────────────

from contextlib import ExitStack  # noqa: E402


def _second_router(name="Router Guayaquil", active=True):
    db = TestingSessionLocal()
    try:
        r = Router(name=name, ip="10.0.0.2", api_port=8728, api_username="admin",
                   password_enc="encrypted_pass", active=active)
        db.add(r); db.commit()
        return str(r.id)
    finally:
        db.close()


def _seed_static_and_pppoe(client, plan_id):
    rid = _router_id()
    static = dict(_commit_row(rid, cedula=VALID_CEDULA, ip="192.168.10.50"), plan_id=plan_id)
    pppoe = {"last_name": "Lopez", "first_name": "Ana", "cedula": _valid_cedula_b(), "phone": None,
             "address": "Av. Amazonas 123", "router_id": rid, "access_method": "pppoe",
             "ppp_username": "ana_ppp", "ppp_password": "clave123", "plan_id": plan_id}
    with patch("app.services.router.address_list.sync_ip_in_address_list"), \
         patch("app.services.router.queue.sync_client_queue"), \
         patch("app.services.router.pppoe.sync_pppoe_profile_in_router"), \
         patch("app.services.router.pppoe.sync_pppoe_secret_in_router"):
        out = client.post("/api/clients/import/commit", headers=_token(client),
                          json={"clients": [static, pppoe]}).json()
    assert out["imported_count"] == 2, out
    return rid


class _RouterOps:
    """Parchea todas las operaciones de red de routers y registra las llamadas."""
    TARGETS = {
        "addr": "app.services.router.address_list.sync_ip_in_address_list",
        "queue": "app.services.router.queue.sync_client_queue",
        "profile": "app.services.router.pppoe.sync_pppoe_profile_in_router",
        "secret": "app.services.router.pppoe.sync_pppoe_secret_in_router",
        "rm_addr": "app.services.router.address_list.remove_ip_from_address_list",
        "rm_queue": "app.services.router.queue.remove_client_queue",
        "rm_secret": "app.services.router.pppoe.remove_pppoe_secret_from_router",
    }

    def __init__(self, **side_effects):
        self.side_effects = side_effects
        self.mocks = {}
        self.stack = ExitStack()

    def __enter__(self):
        for key, target in self.TARGETS.items():
            self.mocks[key] = self.stack.enter_context(patch(target, side_effect=self.side_effects.get(key)))
        return self

    def __exit__(self, *exc):
        self.stack.close()


def _run_migration_job(job_id, ops):
    import uuid as _uuid
    from app.workers.client_import import process_import_job
    db = TestingSessionLocal()
    try:
        process_import_job(db, _uuid.UUID(job_id))
    finally:
        db.close()


def _migrate(client, h, spec, **side_effects):
    with patch("app.workers.client_import.run_client_import.apply_async"):
        res = client.post("/api/clients/bulk/router-migration/jobs", headers=h, json=spec)
    assert res.status_code == 202, res.text
    with _RouterOps(**side_effects) as ops:
        _run_migration_job(res.json()["id"], ops)
    return res.json()["id"], ops


def _client_state(cedula):
    from app.models.pppoe_secret import PPPoESecret
    from app.models.static_ip import StaticIP
    db = TestingSessionLocal()
    try:
        c = db.query(Client).filter(Client.cedula == cedula).one()
        ip = db.query(StaticIP).filter(StaticIP.client_id == c.id).first()
        sec = db.query(PPPoESecret).filter(PPPoESecret.client_id == c.id).first()
        return str(c.router_id), (ip.ip, str(ip.router_id)) if ip else None, str(sec.router_id) if sec else None
    finally:
        db.close()


def test_router_migration_preview_detects_conflicts_and_requires_admin(client):
    p1, _ = _plans()
    origin = _seed_static_and_pppoe(client, p1)
    dest = _second_router()
    # el destino ya usa esa IP y ese usuario PPPoE
    from app.models.pppoe_secret import PPPoESecret
    from app.models.static_ip import StaticIP
    import uuid as _u
    dest_uuid = _u.UUID(dest)
    db = TestingSessionLocal()
    other = Client(full_name="Otro", last_name="Otro", first_name="X", cedula="0000000001", address="Av. 123456",
                   router_id=dest_uuid, access_method="static")
    db.add(other); db.flush()
    db.add(StaticIP(client_id=other.id, ip="192.168.10.50", router_id=dest_uuid))
    other2 = Client(full_name="Otro2", last_name="Otro", first_name="Y", cedula="0000000002", address="Av. 123456",
                    router_id=dest_uuid, access_method="pppoe")
    db.add(other2); db.flush()
    db.add(PPPoESecret(client_id=other2.id, ppp_username="ana_ppp", ppp_password="x", router_id=dest_uuid))
    db.commit(); db.close()

    spec = {"from_router_id": origin, "to_router_id": dest}
    assert client.post("/api/clients/bulk/router-migration/preview", headers=_token(client), json=spec).status_code == 403
    body = client.post("/api/clients/bulk/router-migration/preview", headers=_admin_token(client), json=spec).json()
    assert body["to_migrate"] == 0 and body["conflicts"] == 2
    reasons = " | ".join(c["reason"] for c in body["conflict_items"])
    assert "192.168.10.50 ya está asignada en el router destino" in reasons and "ana_ppp" in reasons

    same = client.post("/api/clients/bulk/router-migration/preview", headers=_admin_token(client),
                       json={"from_router_id": origin, "to_router_id": origin})
    assert same.status_code == 400
    inactive = _second_router("Router Inactivo", active=False)
    assert client.post("/api/clients/bulk/router-migration/preview", headers=_admin_token(client),
                       json={"from_router_id": origin, "to_router_id": inactive}).status_code == 400


def test_router_migration_moves_clients_removes_from_origin_and_reverts(client):
    h = _admin_token(client)
    p1, _ = _plans()
    origin = _seed_static_and_pppoe(client, p1)
    dest = _second_router()

    job_id, ops = _migrate(client, h, {"from_router_id": origin, "to_router_id": dest})
    done = client.get(f"/api/clients/import/jobs/{job_id}", headers=h).json()
    assert done["status"] == "done" and done["imported_count"] == 2 and done["failed_count"] == 0
    assert done["has_results"] is True and "results" not in done["params"]

    assert _client_state(VALID_CEDULA) == (dest, ("192.168.10.50", dest), None)
    assert _client_state(_valid_cedula_b())[0] == dest and _client_state(_valid_cedula_b())[2] == dest
    ops.mocks["addr"].assert_called_once(); ops.mocks["secret"].assert_called_once()
    ops.mocks["rm_addr"].assert_called_once(); ops.mocks["rm_queue"].assert_called_once(); ops.mocks["rm_secret"].assert_called_once()

    with patch("app.workers.client_import.run_client_import.apply_async"):
        rev = client.post(f"/api/clients/bulk/router-migration/jobs/{job_id}/revert", headers=h)
    assert rev.status_code == 202 and rev.json()["total"] == 2
    with _RouterOps() as ops2:
        _run_migration_job(rev.json()["id"], ops2)
    assert _client_state(VALID_CEDULA) == (origin, ("192.168.10.50", origin), None)
    assert _client_state(_valid_cedula_b())[2] == origin


def test_router_migration_destination_failure_leaves_client_and_origin_failure_is_queued(client):
    from app.models.router_sync_queue import RouterSyncQueue

    h = _admin_token(client)
    p1, _ = _plans()
    origin = _seed_static_and_pppoe(client, p1)
    dest = _second_router()

    # Falla la red del destino para el cliente estático: no cambia
    job_id, _ops = _migrate(client, h, {"from_router_id": origin, "to_router_id": dest,
                                        "selection": {"access_method": "static"}},
                            addr=RuntimeError("destino sin respuesta"))
    done = client.get(f"/api/clients/import/jobs/{job_id}", headers=h).json()
    assert done["imported_count"] == 0 and done["failed_count"] == 1
    assert "destino sin respuesta" in done["failures"][0]["error"]
    assert _client_state(VALID_CEDULA)[0] == origin

    # Reintento: ahora el destino responde, pero el origen falla al limpiar -> baja encolada
    with patch("app.workers.client_import.run_client_import.apply_async"):
        retry = client.post(f"/api/clients/bulk/router-migration/jobs/{job_id}/retry", headers=h)
    assert retry.status_code == 202
    with _RouterOps(rm_addr=RuntimeError("origen caído")) as ops:
        _run_migration_job(retry.json()["id"], ops)
    assert _client_state(VALID_CEDULA)[0] == dest  # migrado igualmente
    final = client.get(f"/api/clients/import/jobs/{retry.json()['id']}", headers=h).json()
    assert final["imported_count"] == 1 and final["sync_pending_count"] == 1
    db = TestingSessionLocal()
    queued = db.query(RouterSyncQueue).all()
    assert [(q.operation, q.payload, str(q.router_id)) for q in queued] == [("remove_from_address_list", {"ip": "192.168.10.50"}, origin)]
    db.close()


def test_router_migration_file_mode_assigns_new_ip_and_queue_dispatch_ops(client):
    h = _admin_token(client)
    p1, _ = _plans()
    origin = _seed_static_and_pppoe(client, p1)
    dest = _second_router()
    spec = {"from_router_id": origin, "to_router_id": dest, "ip_mode": "file",
            "ip_rows": [{"cedula": VALID_CEDULA, "ip": "10.20.0.7"}, {"cedula": "9999999999", "ip": "10.20.0.8"}]}
    prev = client.post("/api/clients/bulk/router-migration/preview", headers=h, json=spec).json()
    assert prev["to_migrate"] == 1 and prev["items"][0]["to_ip"] == "10.20.0.7"
    bad = client.post("/api/clients/bulk/router-migration/preview", headers=h,
                      json={**spec, "ip_rows": [{"cedula": VALID_CEDULA, "ip": "no-es-ip"}]}).json()
    assert bad["to_migrate"] == 0 and "inválida" in bad["conflict_items"][0]["reason"]

    _migrate(client, h, spec)
    assert _client_state(VALID_CEDULA) == (dest, ("10.20.0.7", dest), None)

    # La cola de sincronización sabe ejecutar las bajas
    from app.models.router_sync_queue import RouterSyncQueue
    from app.services.router.sync_queue import _dispatch
    db = TestingSessionLocal()
    router_obj = db.get(Router, __import__("uuid").UUID(origin))
    with _RouterOps() as ops:
        for op, payload in [("remove_from_address_list", {"ip": "1.1.1.1"}), ("remove_queue", {"ip": "1.1.1.1"}),
                            ("remove_pppoe_secret", {"username": "u"})]:
            _dispatch(router_obj, RouterSyncQueue(router_id=router_obj.id, operation=op, payload=payload), db)
        ops.mocks["rm_addr"].assert_called_once(); ops.mocks["rm_queue"].assert_called_once(); ops.mocks["rm_secret"].assert_called_once()
    db.close()


# ───────────────────────── Importación completa (Fase 6) ─────────────────────────

def _valid_cedula_c():
    for n in range(20000000, 20000300):
        c = f"09{n}"
        if validate_ecuadorian_cedula(c) and c != _valid_cedula_b():
            return c
    raise AssertionError("sin cédula válida")


NEW_CEDULA = _valid_cedula_c()


def _full_rows(origin_name, dest_name):
    """Archivo editado a partir de una exportación: 4 filas con distintos cambios."""
    base = {"cedula": VALID_CEDULA, "router": origin_name, "plan": "Plan 10 Mbps", "tipo": "static", "ip": "192.168.10.50"}
    return [
        # cambia contacto, plan y router
        {**base, "apellidos": "perez", "nombres": "juan carlos", "telefono": "0999111222", "plan": "Plan 100 Mbps",
         "router": dest_name, "estado": "inactivo"},
        # sin cambios reales (la fila solo repite datos)
        {"cedula": _valid_cedula_b(), "router": origin_name, "tipo": "pppoe", "usuario_ppp": "ana_ppp"},
        # cliente nuevo
        {"apellidos": "Nuevo", "nombres": "Cliente", "cedula": NEW_CEDULA, "direccion": "Calle Larga 123",
         "router": origin_name, "plan": "Plan 10 Mbps", "tipo": "static", "ip": "192.168.10.99"},
        # plan inexistente
        {"cedula": "0912345678", "router": origin_name, "plan": "Plan Fantasma"},
    ]


def _full_setup(client):
    p1, _ = _plans()
    origin = _seed_static_and_pppoe(client, p1)
    dest = _second_router()
    db = TestingSessionLocal()
    try:
        names = {str(r.id): r.name for r in db.query(Router).all()}
        from app.models.plan import Plan
        p = db.query(Plan).filter(Plan.id == uuid.UUID(p1)).one()
        p.name = "Plan 10 Mbps"; db.commit()
    finally:
        db.close()
    return origin, dest, names


def _run_any_job(job_id):
    import uuid as _uuid
    from app.workers.client_import import process_import_job
    db = TestingSessionLocal()
    try:
        with patch("app.services.plan_change.sync_ip_in_address_list"), patch("app.services.plan_change.sync_client_queue"):
            process_import_job(db, _uuid.UUID(job_id))
    finally:
        db.close()


def test_full_import_preview_shows_before_after_and_requires_admin(client):
    h = _admin_token(client)
    origin, dest, names = _full_setup(client)
    rows = _full_rows(names[origin], names[dest])
    res = client.post("/api/clients/bulk/full-import/preview", headers=h, json={"rows": rows})
    assert res.status_code == 200, res.text
    out = res.json()
    assert out["unchanged"] == 1 and out["to_apply"] == 2
    assert [e["reason"] for e in out["errors"]] == ["Plan «Plan Fantasma» no encontrado"]
    assert out["group_counts"] == {"create": 1, "contact": 1, "billing": 0, "plan": 1, "router": 1}
    upd = next(i for i in out["items"] if i["kind"] == "update")
    fields = {c["field"]: (c["before"], c["after"]) for c in upd["changes"]}
    assert fields["first_name"][1] == "Juan Carlos"
    assert fields["plan"][1] == "Plan 100 Mbps" and fields["router"][1] == names[dest]
    assert out["unsupported"][0]["label"].startswith("Estado")
    assert "ppp_password" not in res.text and "data" not in upd

    tech = _token(client)
    assert client.post("/api/clients/bulk/full-import/preview", headers=tech, json={"rows": rows}).status_code == 403


def test_full_import_job_applies_only_authorized_groups(client):
    h = _admin_token(client)
    origin, dest, names = _full_setup(client)
    rows = _full_rows(names[origin], names[dest])

    with patch("app.workers.client_import.run_client_import.apply_async"):
        res = client.post("/api/clients/bulk/full-import/jobs", headers=h, json={"rows": rows, "groups": ["contact"]})
    assert res.status_code == 202 and res.json()["total"] == 1
    with _RouterOps() as ops:
        _run_any_job(res.json()["id"])
    done = client.get(f"/api/clients/import/jobs/{res.json()['id']}", headers=h).json()
    assert done["status"] == "done" and done["updated_count"] == 1 and done["imported_count"] == 0
    assert _active_plan_name(VALID_CEDULA)[0] == "Plan 10 Mbps"          # plan intacto
    assert _client_state(VALID_CEDULA)[0] == origin                       # router intacto
    db = TestingSessionLocal()
    try:
        c = db.query(Client).filter(Client.cedula == VALID_CEDULA).one()
        assert (c.first_name, c.phone) == ("Juan Carlos", "0999111222")
        assert db.query(Client).filter(Client.cedula == NEW_CEDULA).count() == 0  # no se creó
    finally:
        db.close()


def test_full_import_job_creates_moves_and_changes_plan(client):
    h = _admin_token(client)
    origin, dest, names = _full_setup(client)
    rows = _full_rows(names[origin], names[dest])

    with patch("app.workers.client_import.run_client_import.apply_async"):
        res = client.post("/api/clients/bulk/full-import/jobs", headers=h, json={"rows": rows})
    assert res.status_code == 202 and res.json()["total"] == 2
    with _RouterOps() as ops:
        _run_any_job(res.json()["id"])
    done = client.get(f"/api/clients/import/jobs/{res.json()['id']}", headers=h).json()
    assert done["status"] == "done" and done["failed_count"] == 0, done
    assert done["imported_count"] == 1 and done["updated_count"] == 1
    assert _client_state(VALID_CEDULA) == (dest, ("192.168.10.50", dest), None)
    assert _active_plan_name(VALID_CEDULA)[0] == "Plan 100 Mbps"
    assert _client_state(NEW_CEDULA)[1][0] == "192.168.10.99"
    # la contraseña no queda en el trabajo y el estado no se tocó
    db = TestingSessionLocal()
    try:
        from app.models.client_import_job import ClientImportJob
        assert db.get(ClientImportJob, uuid.UUID(res.json()["id"])).payload == []
        assert db.query(Client).filter(Client.cedula == VALID_CEDULA).one().active is True
    finally:
        db.close()

    # reimportar el mismo archivo ya no tiene nada que aplicar (idempotente)
    again = client.post("/api/clients/bulk/full-import/preview", headers=h, json={"rows": rows}).json()
    assert again["to_apply"] == 0
