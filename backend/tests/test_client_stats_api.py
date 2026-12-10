"""Endpoint GET /clients/{id}/stats: respuesta, validación del rango y cliente inexistente."""
import uuid

import pytest
from fastapi.testclient import TestClient

from app.core import database as db_module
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
def setup_db(monkeypatch):
    monkeypatch.setattr(db_module, "engine", engine_test)
    monkeypatch.setattr(db_module, "SessionLocal", TestingSessionLocal)
    monkeypatch.setattr("app.api.auth.sessions_client", make_redis_mock())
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


def test_stats_endpoint(api, auth, client_id):
    r = api.get(f"/api/clients/{client_id}/stats", headers=auth)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["availability"]["availability_pct"] is None
    assert body["health"]["level"] in ("good", "fair", "poor")
    assert body["period"]["resolution_seconds"] == 86400

    assert api.get(f"/api/clients/{client_id}/stats?range=7d", headers=auth).json()["period"]["resolution_seconds"] == 3600
    assert api.get(f"/api/clients/{client_id}/stats?range=5y", headers=auth).status_code == 422
    assert api.get(f"/api/clients/{client_id}/stats?range=custom", headers=auth).status_code == 422
    r = api.get(f"/api/clients/{client_id}/stats?range=custom&start=2026-11-01T00:00:00Z&end=2026-11-15T00:00:00Z",
                headers=auth)
    assert r.status_code == 200, r.text
    assert api.get(f"/api/clients/{uuid.uuid4()}/stats", headers=auth).status_code == 404
    assert api.get(f"/api/clients/{client_id}/stats").status_code == 401
