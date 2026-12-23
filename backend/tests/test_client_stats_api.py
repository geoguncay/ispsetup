"""Endpoint GET /clients/{id}/stats: respuesta, validación del rango y cliente inexistente."""
import uuid
from datetime import UTC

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
    assert body["health"]["level"] == "unknown"  # sin datos de red
    assert body["alerts"] == [] and body["health_history"] == []
    assert body["period"]["resolution_seconds"] == 86400

    assert api.get(f"/api/clients/{client_id}/stats?range=7d", headers=auth).json()["period"]["resolution_seconds"] == 3600
    assert api.get(f"/api/clients/{client_id}/stats?range=5y", headers=auth).status_code == 422
    assert api.get(f"/api/clients/{client_id}/stats?range=custom", headers=auth).status_code == 422
    r = api.get(f"/api/clients/{client_id}/stats?range=custom&start=2026-11-01T00:00:00Z&end=2026-11-15T00:00:00Z",
                headers=auth)
    assert r.status_code == 200, r.text
    assert api.get(f"/api/clients/{uuid.uuid4()}/stats", headers=auth).status_code == 404
    assert api.get(f"/api/clients/{client_id}/stats").status_code == 401


def test_daily_health_list_filter_and_settings(api, auth, client_id):
    from datetime import datetime

    from app.models.client_status_history import ClientHealthDaily
    from app.services import client_health

    db = TestingSessionLocal()
    assert client_health.record_daily(db, datetime.now(UTC)) == 1
    row = db.query(ClientHealthDaily).one()
    assert row.level == "unknown" and row.alert_count == 0
    db.close()

    def ids(qs):
        r = api.get(f"/api/clients?{qs}", headers=auth)
        assert r.status_code == 200, r.text
        return [c["id"] for c in r.json()["items"]]

    r = api.get("/api/clients", headers=auth).json()["items"][0]
    assert r["health"]["level"] == "unknown"
    assert ids("health_level=at_risk") == []
    assert ids("health_level=unknown") == [client_id]
    assert ids("sort_by=health&sort_dir=asc") == [client_id]
    assert api.get("/api/clients?health_level=bad", headers=auth).status_code == 422

    # Ajustes: solo administradores.
    assert api.get("/api/settings/system/client-health", headers=auth).status_code == 403
    db = TestingSessionLocal()
    db.add(User(name="Admin", email="adm@test.com", hashed_password=hash_password("admpass12345"),
                role="admin", active=True))
    db.commit()
    db.close()
    token = api.post("/api/auth/login", json={"email": "adm@test.com", "password": "admpass12345"}).json()["access_token"]
    admin = {"Authorization": f"Bearer {token}"}
    cfg = api.get("/api/settings/system/client-health", headers=admin).json()
    assert cfg["weights"]["availability"] == 30
    cfg["saturation_pct"] = 80
    assert api.put("/api/settings/system/client-health", headers=admin, json=cfg).status_code == 200
    assert api.get("/api/settings/system/client-health", headers=admin).json()["saturation_pct"] == 80
    cfg["latency_good_ms"] = 500
    assert api.put("/api/settings/system/client-health", headers=admin, json=cfg).status_code == 422


def test_compare_month_and_export(api, auth, client_id):
    r = api.get(f"/api/clients/{client_id}/stats/compare?range=7d", headers=auth)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["router"]["name"] == "R1" and body["router"]["clients"] == 0 and body["findings"] == []
    assert body["plan"] is None

    r = api.get(f"/api/clients/{client_id}/stats?month=2026-11", headers=auth)
    assert r.status_code == 200, r.text
    assert r.json()["period"]["start"].startswith("2026-11-01")
    assert api.get(f"/api/clients/{client_id}/stats?month=2026-13", headers=auth).status_code == 422

    r = api.get(f"/api/clients/{client_id}/stats/export?format=pdf&month=2026-11", headers=auth)
    assert r.status_code == 200, r.text
    assert r.headers["content-type"] == "application/pdf" and r.content.startswith(b"%PDF")
    assert f'filename="estadisticas_{CEDULA}_20261101_20261201.pdf"' in r.headers["content-disposition"]

    r = api.get(f"/api/clients/{client_id}/stats/export?format=xlsx", headers=auth)
    assert r.status_code == 200 and r.content.startswith(b"PK")  # zip de Office
    assert api.get(f"/api/clients/{client_id}/stats/export?format=csv", headers=auth).status_code == 422
    assert api.get(f"/api/clients/{uuid.uuid4()}/stats/export", headers=auth).status_code == 404
