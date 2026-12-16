"""Test de velocidad: ping público, descarga y subida con sesión y límites."""
from unittest.mock import AsyncMock

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.api import speedtest
from app.core import database as db_module
from app.core.database import Base
from app.core.deps import get_db
from app.core.security import hash_password
from app.main import app
from app.models.user import User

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
    for target in ("app.api.auth.sessions_client", "app.services.router.health.redis_client"):
        monkeypatch.setattr(target, redis)
    Base.metadata.create_all(bind=engine_test)
    with TestingSessionLocal() as db:
        db.add(User(name="Admin", email="admin@test.com", hashed_password=hash_password("adminpass123"), role="admin", active=True))
        db.commit()
    app.dependency_overrides[get_db] = override_get_db
    with TestClient(app) as c:
        login = c.post("/api/auth/login", json={"email": "admin@test.com", "password": "adminpass123"})
        c.headers["Authorization"] = f"Bearer {login.json()['access_token']}"
        yield c
    app.dependency_overrides.clear()
    Base.metadata.drop_all(bind=engine_test)


def test_ping_is_public_and_returns_ip(client):
    anon = TestClient(app)
    r = anon.get("/api/speedtest/ping", headers={"X-Real-IP": "100.64.0.7"})
    assert r.status_code == 200
    assert r.json() == {"ip": "100.64.0.7"}
    assert "no-store" in r.headers["cache-control"]


def test_ping_falls_back_to_forwarded_for(client):
    r = client.get("/api/speedtest/ping", headers={"X-Forwarded-For": "203.0.113.5, 10.0.0.1"})
    assert r.json()["ip"] == "203.0.113.5"


def test_download_and_upload_need_login(client):
    anon = TestClient(app)
    assert anon.get("/api/speedtest/download?bytes=2048").status_code in (401, 403)
    assert anon.post("/api/speedtest/upload", content=b"x" * 10).status_code in (401, 403)


def test_download_streams_exact_size_uncompressible(client):
    size = 600 * 1024  # más que un bloque, para cubrir el último parcial
    r = client.get(f"/api/speedtest/download?bytes={size}")
    assert r.status_code == 200
    assert len(r.content) == size
    assert r.headers["content-length"] == str(size)
    assert r.headers["x-accel-buffering"] == "no"
    assert r.headers["content-type"] == "application/octet-stream"
    assert len(set(r.content[:4096])) > 200  # datos aleatorios, no ceros


@pytest.mark.parametrize("size", [10, speedtest.MAX_DOWNLOAD_BYTES + 1])
def test_download_size_limits(client, size):
    assert client.get(f"/api/speedtest/download?bytes={size}").status_code == 422


def test_upload_counts_bytes(client):
    r = client.post("/api/speedtest/upload", content=b"a" * 300_000, headers={"Content-Type": "application/octet-stream"})
    assert r.status_code == 200
    assert r.json() == {"bytes": 300_000}


def test_upload_over_limit_is_413(client, monkeypatch):
    monkeypatch.setattr(speedtest, "MAX_UPLOAD_BYTES", 1000)
    r = client.post("/api/speedtest/upload", content=b"a" * 5000, headers={"Content-Type": "application/octet-stream"})
    assert r.status_code == 413
