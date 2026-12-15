"""Fase 5: separación de Redis por uso, almacenamiento de uploads y respaldos en el worker."""
import io
from unittest.mock import MagicMock

import pytest
from fastapi import HTTPException

from app.core import redis_sync, storage
from app.core.config import Settings
from app.services import backup as backup_service


def _settings(**kw) -> Settings:
    return Settings(_env_file=None, DATABASE_URL="sqlite://", **kw)


# ── Redis por uso ──────────────────────────────────────────────────────────────
def test_redis_urls_are_derived_per_use_from_base_url():
    s = _settings(REDIS_URL="redis://redis:6379/0")
    assert s.redis_broker_url == "redis://redis:6379/0"
    assert s.redis_cache_url == "redis://redis:6379/1"
    assert s.redis_sessions_url == "redis://redis:6379/2"


def test_redis_derivation_keeps_credentials_and_host():
    s = _settings(REDIS_URL="rediss://user:pw@cache.example:6380/7")
    assert s.redis_cache_url == "rediss://user:pw@cache.example:6380/1"


def test_redis_overrides_allow_separate_instances():
    s = _settings(REDIS_URL="redis://a:6379/0", REDIS_CACHE_URL="redis://cache-host:6379/0")
    assert s.redis_cache_url == "redis://cache-host:6379/0"
    assert s.redis_broker_url == "redis://a:6379/0"


def test_sync_client_kind_selects_db(monkeypatch):
    monkeypatch.setattr(redis_sync, "_clients", {})
    monkeypatch.setattr(redis_sync.settings, "REDIS_URL", "redis://h:6379/0")
    monkeypatch.setattr(redis_sync.settings, "REDIS_BROKER_URL", None)
    monkeypatch.setattr(redis_sync.settings, "REDIS_CACHE_URL", None)
    cache = redis_sync.get_client("cache").connection_pool.connection_kwargs["db"]
    broker = redis_sync.get_client("broker").connection_pool.connection_kwargs["db"]
    assert (broker, cache) == (0, 1)
    with pytest.raises(ValueError):
        redis_sync.get_client("otro")


# ── Storage ────────────────────────────────────────────────────────────────────
@pytest.fixture
def upload_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(storage.settings, "UPLOAD_DIR", str(tmp_path))
    return tmp_path


def test_save_image_writes_file_and_returns_stable_url(upload_dir):
    url = storage.save_image(io.BytesIO(b"png"), "Logo.PNG", prefix="logo", allowed_ext=(".png",))
    assert url.startswith("/static/uploads/logo_") and url.endswith(".png")
    assert (upload_dir / url.rsplit("/", 1)[1]).read_bytes() == b"png"


def test_save_image_in_subfolder(upload_dir):
    url = storage.save_image(io.BytesIO(b"x"), "a.jpg", prefix="avatar", allowed_ext=(".jpg",), folder="avatars")
    assert url.startswith("/static/uploads/avatars/avatar_")
    assert (upload_dir / "avatars" / url.rsplit("/", 1)[1]).exists()


def test_save_image_rejects_unsupported_extension(upload_dir):
    with pytest.raises(HTTPException) as exc:
        storage.save_image(io.BytesIO(b"x"), "malo.exe", prefix="x", allowed_ext=(".png",))
    assert exc.value.status_code == 400
    assert list(upload_dir.iterdir()) == []


def test_delete_by_url_removes_only_inside_upload_dir(upload_dir, tmp_path_factory):
    url = storage.save_image(io.BytesIO(b"x"), "a.png", prefix="p", allowed_ext=(".png",))
    storage.delete_by_url(url)
    assert list(upload_dir.iterdir()) == []

    outside = tmp_path_factory.mktemp("outside") / "secreto.txt"
    outside.write_text("no borrar")
    storage.delete_by_url("/static/uploads/../" + "/".join(outside.parts[-2:]))
    storage.delete_by_url("/static/uploads/../../../../../../../../" + str(outside).lstrip("/"))
    assert outside.exists()


def test_delete_by_url_ignores_foreign_and_empty_urls(upload_dir):
    storage.delete_by_url(None)
    storage.delete_by_url("")
    storage.delete_by_url("https://cdn.example/foto.png")


# ── Backups ────────────────────────────────────────────────────────────────────
@pytest.fixture
def pg(monkeypatch, tmp_path):
    monkeypatch.setattr(backup_service.settings, "DATABASE_URL", "postgresql://u:p@db/app")
    monkeypatch.setattr(backup_service.settings, "BACKUP_DIR", str(tmp_path))
    return tmp_path


def test_backup_runs_pg_dump_and_reports_file(pg, monkeypatch):
    def fake_run(cmd, **kw):
        assert cmd[0] == "pg_dump" and cmd[1] == "postgresql://u:p@db/app"
        open(cmd[-1], "w").write("-- dump")
        return MagicMock(returncode=0, stderr="")

    monkeypatch.setattr(backup_service.subprocess, "run", fake_run)
    info = backup_service.create_backup()
    assert info.filename.startswith("isp_backup_") and info.size_bytes == len("-- dump")
    assert (pg / info.filename).exists()


def test_backup_failure_removes_partial_file(pg, monkeypatch):
    def fake_run(cmd, **kw):
        open(cmd[-1], "w").write("parcial")
        return MagicMock(returncode=1, stderr="server version mismatch")

    monkeypatch.setattr(backup_service.subprocess, "run", fake_run)
    with pytest.raises(backup_service.BackupError, match="mismatch"):
        backup_service.create_backup()
    assert list(pg.iterdir()) == []


def test_backup_without_pg_dump_binary(pg, monkeypatch):
    def fake_run(*a, **kw):
        raise FileNotFoundError

    monkeypatch.setattr(backup_service.subprocess, "run", fake_run)
    with pytest.raises(backup_service.BackupError, match="pg_dump"):
        backup_service.create_backup()


def test_backup_refuses_sqlite(monkeypatch):
    monkeypatch.setattr(backup_service.settings, "DATABASE_URL", "sqlite://")
    with pytest.raises(backup_service.BackupError, match="PostgreSQL"):
        backup_service.create_backup()


def test_backup_task_returns_structured_result(pg, monkeypatch):
    from app.core import database
    from app.workers.backup import run_backup
    from app.core.database import Base
    from tests.test_alerts import Session, engine_test

    Base.metadata.create_all(bind=engine_test)
    monkeypatch.setattr(database, "SessionLocal", Session)

    monkeypatch.setattr(
        "app.services.backup_jobs.create_backup",
        MagicMock(side_effect=backup_service.BackupError("falló")),
    )
    result = run_backup()
    # El fallo queda además en el historial de respaldos (BackupRun) para las alertas.
    assert result["ok"] is False and result["error"] == "falló" and result["run_id"]
