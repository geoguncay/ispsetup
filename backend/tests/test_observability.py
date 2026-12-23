"""Fase 6: logs JSON con rol/tarea, readiness, métricas y heartbeat del colector."""
import json
import logging
from datetime import UTC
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


# ── Métricas de almacenamiento de tráfico (Fase 5) ────────────────────────────

class _FakeHashRedis:
    """hincrby/hset/hgetall + pipeline, síncrono y asíncrono."""

    def __init__(self):
        self.h: dict[str, dict[str, str]] = {}

    def pipeline(self):
        outer = self

        class Pipe:
            def __init__(self):
                self.ops = []

            def hincrby(self, key, field, value):
                self.ops.append(("incr", key, field, value))

            def hset(self, key, field, value):
                self.ops.append(("set", key, field, value))

            def execute(self):
                for op, key, field, value in self.ops:
                    bucket = outer.h.setdefault(key, {})
                    bucket[field] = str(int(bucket.get(field, 0)) + value) if op == "incr" else str(value)

        return Pipe()

    def hgetall(self, key):
        return dict(self.h.get(key, {}))


def test_record_ingest_acumula_contadores():
    from app.services import traffic_metrics as tm

    fake = _FakeHashRedis()
    tm.record_ingest(fake, tm.SOURCE_POLL, rows=100, ticks=4, failed_ticks=1, duration_s=0.25)
    tm.record_ingest(fake, tm.SOURCE_POLL, rows=50, ticks=4, failed_ticks=0, duration_s=0.75)
    data = tm.read_ingest(fake, tm.SOURCE_POLL)
    assert (data["rows"], data["ticks"], data["failed_ticks"], data["flushes"]) == (150, 8, 1, 2)
    assert data["flush_ms"] == 1000 and data["last_ts"] > 0
    assert tm.read_ingest(fake, tm.SOURCE_NETFLOW) == {}


def test_record_ingest_nunca_lanza():
    from app.services import traffic_metrics as tm

    class Broken:
        def pipeline(self):
            raise RuntimeError("redis caído")

    tm.record_ingest(Broken(), tm.SOURCE_POLL, rows=1)  # no debe propagar


def test_snapshot_db_retraso_del_rollup():
    from datetime import datetime, timedelta

    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker
    from sqlalchemy.pool import StaticPool

    from app.models.traffic_rollup import TrafficRollupState
    from app.services import traffic_metrics as tm

    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    TrafficRollupState.__table__.create(engine)
    db = sessionmaker(bind=engine)()
    now = datetime(2026, 12, 7, 12, 0, tzinfo=UTC)
    assert tm.snapshot_db(db, now).rollup_lag_seconds == {}   # sin rollup todavía: no se publica
    db.add(TrafficRollupState(key="5m", watermark=now - timedelta(minutes=20)))
    db.commit()
    snap = tm.snapshot_db(db, now)
    assert snap.rollup_lag_seconds == {"5m": 1200.0}


def test_metrics_incluyen_ingesta_y_estado_de_tráfico(monkeypatch):
    from app.core import metrics, redis_sync
    from app.services import traffic_metrics as tm

    fake = _FakeHashRedis()
    tm.record_ingest(fake, tm.SOURCE_POLL, rows=10, ticks=2, failed_ticks=1, duration_s=0.5)
    snap = tm.DbSnapshot(rollup_lag_seconds={"5m": 120.0}, partition_count={"traffic_samples": 5},
                         next_month_present={"traffic_samples": False}, expired_pending={"traffic_samples": 2})
    monkeypatch.setattr(metrics, "_db_snapshot", lambda: snap)

    monkeypatch.setattr(redis_sync, "get_client", lambda kind="cache": _merge(fake))
    text = generate_latest(build_registry()).decode()
    assert 'isp_traffic_ingest_rows_total{source="poll"} 10.0' in text
    assert 'isp_traffic_ingest_failed_ticks_total{source="poll"} 1.0' in text
    assert 'isp_traffic_ingest_flush_seconds_total{source="poll"} 0.5' in text
    assert 'isp_traffic_rollup_lag_seconds{resolution="5m"} 120.0' in text
    assert 'isp_traffic_next_partition_present{table="traffic_samples"} 0.0' in text
    assert 'isp_traffic_expired_partitions_pending{table="traffic_samples"} 2.0' in text
    assert "isp_traffic_db_scrape_ok 1.0" in text


def _merge(fake):
    fake.llen = lambda key: 0
    fake.scan_iter = lambda match=None, count=None: iter([])
    return fake


def test_metrics_de_tráfico_sin_base_reportan_scrape_fallido(monkeypatch, fake_task_lock_redis):
    from app.core import metrics, redis_sync

    monkeypatch.setattr(redis_sync, "get_client", lambda kind="cache": fake_task_lock_redis)

    def boom():
        raise RuntimeError("db caída")

    monkeypatch.setattr(metrics, "_db_snapshot", boom)
    text = generate_latest(build_registry()).decode()
    assert "isp_traffic_db_scrape_ok 0.0" in text
    assert "isp_redis_up 1.0" in text


def test_arecord_ingest_con_cliente_asincrono():
    import asyncio

    from app.services import traffic_metrics as tm

    class AsyncPipe:
        def __init__(self, target):
            self.target, self.inner = target, target.pipeline()

        def hincrby(self, *a):
            self.inner.hincrby(*a)

        def hset(self, *a):
            self.inner.hset(*a)

        async def execute(self):
            self.inner.execute()

    class AsyncRedis:
        def __init__(self):
            self.sync = _FakeHashRedis()

        def pipeline(self):
            return AsyncPipe(self.sync)

    client = AsyncRedis()
    asyncio.run(tm.arecord_ingest(client, tm.SOURCE_NETFLOW, rows=7, duration_s=0.1))
    assert tm.read_ingest(client.sync, tm.SOURCE_NETFLOW)["rows"] == 7
