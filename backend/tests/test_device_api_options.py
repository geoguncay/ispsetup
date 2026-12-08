"""
Opciones de la API MikroTik (timeout, intentos, SSL, debug) propias de cada equipo.
"""
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core import database as db_module
from app.core.database import Base
from app.core.deps import get_db
from app.core.security import encrypt_secret, hash_password
from app.main import app
from app.models.router import Router
from app.models.user import User
from app.services.router.router_pool import RouterConnectionError, router_pool

DEVICES = [("/api/routers", "Router Uno"), ("/api/load-balancers", "Balanceador Uno")]
OPTIONS = {"api_timeout": 7, "api_attempts": 3, "api_ssl": True, "api_debug": False}

engine_test = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine_test)


def override_get_db():
    db = TestingSessionLocal()
    try:
        yield db
    finally:
        db.close()


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(db_module, "engine", engine_test)
    monkeypatch.setattr(db_module, "SessionLocal", TestingSessionLocal)
    redis = AsyncMock()
    redis.get = AsyncMock(return_value=None)
    for target in (
        "app.api.auth.sessions_client",
        "app.api.load_balancers_api.redis_client",
        "app.services.router.health.redis_client",
        "app.services.load_balancer.health.redis_client",
    ):
        monkeypatch.setattr(target, redis)

    Base.metadata.create_all(bind=engine_test)
    with TestingSessionLocal() as db:
        db.add(User(
            name="Admin", email="admin@test.com",
            hashed_password=hash_password("adminpass123"), role="admin", active=True,
        ))
        db.commit()

    app.dependency_overrides[get_db] = override_get_db
    with TestClient(app) as c:
        login = c.post("/api/auth/login", json={"email": "admin@test.com", "password": "adminpass123"})
        c.headers["Authorization"] = f"Bearer {login.json()['access_token']}"
        yield c
    app.dependency_overrides.clear()
    Base.metadata.drop_all(bind=engine_test)


def _create(client, base, name, **extra):
    response = client.post(base, json={
        "name": name, "ip": "10.0.0.9", "api_username": "admin", "password_api": "secreta", **extra,
    })
    assert response.status_code == 201, response.text
    return response.json()


@pytest.mark.parametrize("base,name", DEVICES)
def test_options_are_saved_per_device(client, base, name):
    device = _create(client, base, name, **OPTIONS)
    assert {key: device[key] for key in OPTIONS} == OPTIONS

    updated = client.put(f"{base}/{device['id']}", json={"api_timeout": 20, "api_ssl": False}).json()
    assert (updated["api_timeout"], updated["api_ssl"], updated["api_attempts"]) == (20, False, 3)


@pytest.mark.parametrize("base,name", DEVICES)
def test_logs_require_debug_on_that_device(client, base, name):
    device = _create(client, base, name)
    assert device["api_debug"] is False
    assert client.get(f"{base}/{device['id']}/logs").status_code == 403

    client.put(f"{base}/{device['id']}", json={"api_debug": True})
    api = MagicMock(return_value=[{"message": "a"}, {"message": "b"}])
    with patch.object(router_pool, "connect_to") as connect_to:
        connect_to.return_value.__enter__.return_value = api
        body = client.get(f"{base}/{device['id']}/logs?limit=1").json()
    assert body == {"logs": [{"message": "b"}], "total": 2}


@patch("app.services.router.router_pool.time.sleep")
@patch("app.services.router.router_pool.connect", side_effect=OSError("sin respuesta"))
def test_pool_uses_the_options_of_the_device(connect, _sleep):
    device = Router(
        name="R", ip="10.0.0.9", api_port=8729, api_username="admin",
        password_enc=encrypt_secret("secreta"), api_timeout=7, api_attempts=3, api_ssl=True,
    )
    with pytest.raises(RouterConnectionError):
        with router_pool.connect_to(device):
            pass
    assert connect.call_count == 3
    assert connect.call_args.kwargs["timeout"] == 7
    assert "ssl_wrapper" in connect.call_args.kwargs


def test_stats_endpoint(client):
    device = _create(client, "/api/load-balancers", "Balanceador Stats")
    base = f"/api/load-balancers/{device['id']}/stats"
    body = client.get(f"{base}?range=month").json()
    assert body["interfaces"] == [] and body["totals"]["wan"] == {"download_bytes": 0, "upload_bytes": 0}
    assert client.get(f"{base}?range=custom").status_code == 422
    assert client.get(f"{base}?range=2y").status_code == 422
