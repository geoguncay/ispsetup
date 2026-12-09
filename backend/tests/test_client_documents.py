"""Documentos del cliente: subida, listado, descarga autenticada y borrado."""
import pytest
from fastapi.testclient import TestClient

from app.core import database as db_module
from app.core.config import settings
from app.core.database import Base
from app.core.deps import get_db
from app.core.security import hash_password
from app.main import app
from app.models.router import Router
from app.models.user import User
from tests.test_clients import (
    TestingSessionLocal,
    engine_test,
    make_redis_mock,
    mock_router_services,  # noqa: F401  (fixture autouse reutilizada)
    override_get_db,
)

CEDULA = "1724024888"


@pytest.fixture(autouse=True)
def setup_db(monkeypatch, tmp_path):
    monkeypatch.setattr(db_module, "engine", engine_test)
    monkeypatch.setattr(db_module, "SessionLocal", TestingSessionLocal)
    monkeypatch.setattr("app.api.auth.sessions_client", make_redis_mock())
    monkeypatch.setattr(settings, "DOCUMENTS_DIR", str(tmp_path / "docs"))
    Base.metadata.create_all(bind=engine_test)
    db = TestingSessionLocal()
    db.add(User(name="Tecnico", email="tec@test.com", hashed_password=hash_password("tecpass12345"),
                role="technician", active=True))
    db.add(Router(name="R1", ip="10.0.0.1", api_port=8728, api_username="admin",
                  password_enc="x", active=True))
    db.commit()
    db.close()
    yield
    Base.metadata.drop_all(bind=engine_test)


@pytest.fixture
def api():
    app.dependency_overrides[get_db] = override_get_db
    with TestClient(app) as c:
        yield c
    app.dependency_overrides.clear()


@pytest.fixture
def auth(api):
    token = api.post("/api/auth/login", json={"email": "tec@test.com", "password": "tecpass12345"}).json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture
def client_id(api, auth):
    db = TestingSessionLocal()
    router_id = str(db.query(Router).first().id)
    db.close()
    r = api.post("/api/clients", headers=auth, json={
        "full_name": "Juan Perez", "cedula": CEDULA, "phone": "0999999999",
        "address": "Sector La Mariscal, Quito", "router_id": router_id,
        "access_method": "static", "ip": "192.168.10.10",
    })
    assert r.status_code == 201, r.text
    return r.json()["id"]


def _upload(api, auth, cid, name="contrato.pdf", data=b"%PDF-1.4 contenido"):
    return api.post(f"/api/clients/{cid}/documents", headers=auth, files={"file": (name, data, "application/pdf")})


def test_upload_list_download_delete(api, auth, client_id):
    r = _upload(api, auth, client_id)
    assert r.status_code == 201, r.text
    doc = r.json()
    assert doc["filename"] == "contrato.pdf"
    assert doc["size_bytes"] == len(b"%PDF-1.4 contenido")
    assert doc["uploaded_by_name"] == "Tecnico"

    assert [d["id"] for d in api.get(f"/api/clients/{client_id}/documents", headers=auth).json()] == [doc["id"]]

    dl = api.get(f"/api/clients/{client_id}/documents/{doc['id']}/download", headers=auth)
    assert dl.status_code == 200
    assert dl.content == b"%PDF-1.4 contenido"
    assert dl.headers["content-disposition"].startswith("attachment")
    assert dl.headers["x-content-type-options"] == "nosniff"

    assert api.delete(f"/api/clients/{client_id}/documents/{doc['id']}", headers=auth).status_code == 204
    assert api.get(f"/api/clients/{client_id}/documents", headers=auth).json() == []


def test_download_requires_auth(api, auth, client_id):
    doc = _upload(api, auth, client_id).json()
    assert api.get(f"/api/clients/{client_id}/documents/{doc['id']}/download").status_code in (401, 403)


def test_rejects_disallowed_extension(api, auth, client_id):
    r = _upload(api, auth, client_id, name="virus.exe", data=b"MZ")
    assert r.status_code == 400


def test_rejects_oversize_and_leaves_no_file(api, auth, client_id, monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "DOCUMENT_MAX_BYTES", 10)
    r = _upload(api, auth, client_id, data=b"x" * 11)
    assert r.status_code == 413
    assert not any((tmp_path / "docs").rglob("*.pdf"))


def test_rejects_empty_file(api, auth, client_id):
    assert _upload(api, auth, client_id, data=b"").status_code == 400


def test_path_in_filename_is_stripped(api, auth, client_id):
    doc = _upload(api, auth, client_id, name="../../etc/contrato.pdf").json()
    assert doc["filename"] == "contrato.pdf"


def test_document_of_other_client_is_404(api, auth, client_id):
    doc = _upload(api, auth, client_id).json()
    other = "00000000-0000-0000-0000-000000000000"
    assert api.get(f"/api/clients/{other}/documents/{doc['id']}/download", headers=auth).status_code == 404


def test_deleting_client_removes_files(api, auth, client_id, tmp_path):
    _upload(api, auth, client_id)
    assert list((tmp_path / "docs").rglob("*.pdf"))
    assert api.delete(f"/api/clients/{client_id}", headers=auth).status_code == 204
    assert not list((tmp_path / "docs").rglob("*.pdf"))
