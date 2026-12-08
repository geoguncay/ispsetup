"""Importación masiva de clientes: validate y commit tolerante por fila."""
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
