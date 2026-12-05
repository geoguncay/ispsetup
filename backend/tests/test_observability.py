"""Fase 6: logs JSON con rol/tarea, readiness, métricas y heartbeat del colector."""
import json
import logging
from unittest.mock import AsyncMock

import pytest
from fastapi.testclient import TestClient
from prometheus_client import generate_latest

from app.core import logging_config
from app.core.metrics import build_registry


# ── Logs ───────────────────────────────────────────────────────────────────────
@pytest.fixture
def capture(monkeypatch):
    """Instala la config de logs con salida a una lista y devuelve las líneas."""
    lines: list[str] = []
    monkeypatch.setattr(logging_config.settings, "LOG_FORMAT", "json")
    root = logging.getLogger()
    saved = root.handlers[:], root.level
    logging_config.configure_logging("worker")
    root.handlers[0].emit = lambda record: lines.append(root.handlers[0].format(record))
    yield lines
    root.handlers[:], root.level = saved


def test_json_log_has_role_level_logger_and_message(capture):
    logging.getLogger("app.test").warning("equipo %s caído", "R1")
    entry = json.loads(capture[0])
    assert entry["role"] == "worker" and entry["level"] == "WARNING"
    assert entry["logger"] == "app.test" and entry["msg"] == "equipo R1 caído"
    assert "ts" in entry


def test_json_log_includes_extra_fields_and_exception(capture):
    log = logging.getLogger("app.test")
    try:
        raise ValueError("boom")
    except ValueError:
        log.error("fallo", extra={"router_id": "abc"}, exc_info=True)
    entry = json.loads(capture[0])
    assert entry["router_id"] == "abc"
    assert "ValueError: boom" in entry["exc"]


def test_json_log_adds_task_context_inside_a_celery_task(capture, monkeypatch):
    task = type("T", (), {"name": "app.workers.x", "request": type("R", (), {"id": "t-1"})()})()
    monkeypatch.setattr("celery._state.get_current_task", lambda: task)
    logging.getLogger("app.test").info("dentro")
    entry = json.loads(capture[0])
    assert entry["task_id"] == "t-1" and entry["task_name"] == "app.workers.x"


def test_text_format_in_development(monkeypatch):
    monkeypatch.setattr(logging_config.settings, "LOG_FORMAT", None)
    monkeypatch.setattr(logging_config.settings, "ENVIRONMENT", "development")
    assert logging_config.default_format() == "text"
    monkeypatch.setattr(logging_config.settings, "ENVIRONMENT", "production")
    assert logging_config.default_format() == "json"


# ── Readiness ──────────────────────────────────────────────────────────────────
@pytest.fixture
def api_client(monkeypatch):
    from app import main

    monkeypatch.setattr(main, "redis_client", AsyncMock(ping=AsyncMock(return_value=True)))
    return main, TestClient(main.app)


def test_health_is_liveness_only(api_client):
    _, client = api_client
    assert client.get("/api/health").json()["status"] == "ok"


def test_ready_ok_when_db_and_redis_respond(api_client):
    _, client = api_client
    # SQLite en memoria: SELECT 1 funciona y no se comprueba la versión del esquema
    response = client.get("/api/ready")
    assert response.status_code == 200
    assert response.json()["checks"] == {"database": "ok", "redis": "ok"}


def test_ready_503_when_redis_down(api_client, monkeypatch):
    main, client = api_client
    monkeypatch.setattr(main, "redis_client", AsyncMock(ping=AsyncMock(side_effect=ConnectionError("x"))))
    response = client.get("/api/ready")
    assert response.status_code == 503
    body = response.json()
    assert body["status"] == "not_ready" and body["checks"]["redis"].startswith("error")
    assert body["checks"]["database"] == "ok"


# ── Métricas ───────────────────────────────────────────────────────────────────
def test_metrics_report_queues_and_open_circuits(fake_task_lock_redis, monkeypatch):
    from app.core import redis_sync

    monkeypatch.setattr(redis_sync, "get_client", lambda kind="cache": fake_task_lock_redis)
    fake_task_lock_redis.store["poll:__len__"] = "7"
    fake_task_lock_redis.store["router:cb:10.0.0.1:8728:open"] = "1"
    fake_task_lock_redis.store["router:cb:10.0.0.2:8728:level"] = "2"  # no cuenta: solo `open`
    text = generate_latest(build_registry()).decode()
    assert 'isp_task_queue_length{queue="poll"} 7.0' in text
    assert 'isp_task_queue_length{queue="default"} 0.0' in text
    assert "isp_router_circuits_open 1.0" in text
    assert "isp_redis_up 1.0" in text


def test_metrics_report_redis_down(monkeypatch):
    import redis

    from app.core import redis_sync

    def boom(kind="cache"):
        raise redis.ConnectionError("caído")

    monkeypatch.setattr(redis_sync, "get_client", boom)
    assert "isp_redis_up 0.0" in generate_latest(build_registry()).decode()


def test_metrics_endpoint_is_served(api_client, fake_task_lock_redis, monkeypatch):
    from app.core import redis_sync

    monkeypatch.setattr(redis_sync, "get_client", lambda kind="cache": fake_task_lock_redis)
    _, client = api_client
    response = client.get("/api/metrics")
    assert response.status_code == 200
    assert "isp_redis_up 1.0" in response.text


# ── Colector ───────────────────────────────────────────────────────────────────
def test_collector_touches_heartbeat(tmp_path, monkeypatch):
    from app.services.netflow import collector

    beat = tmp_path / "hb"
    monkeypatch.setattr(collector.settings, "HEARTBEAT_FILE", str(beat))
    collector._touch_heartbeat()
    assert beat.exists()


def test_collector_heartbeat_failure_does_not_raise(monkeypatch):
    from app.services.netflow import collector

    monkeypatch.setattr(collector.settings, "HEARTBEAT_FILE", "/no/existe/hb")
    collector._touch_heartbeat()
