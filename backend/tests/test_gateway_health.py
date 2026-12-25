"""
Tests del health-check de routers, en particular el cruce con ZeroTier para
distinguir "túnel caído" (tunnel_down) de "RouterOS caído" (offline).
"""
import uuid
from contextlib import contextmanager
from datetime import UTC
from unittest.mock import AsyncMock

import pytest

from app.models.router import Router
from app.services.router import health
from app.services.router.router_pool import RouterConnectionError


def _router(zerotier_node_id: str | None = None) -> Router:
    return Router(
        id=uuid.uuid4(),
        name="GW-Test",
        ip="10.147.20.5",
        api_port=8728,
        api_username="api",
        password_enc="x",
        zerotier_node_id=zerotier_node_id,
    )


@pytest.fixture(autouse=True)
def _mock_redis(monkeypatch):
    mock = AsyncMock()
    mock.get = AsyncMock(return_value=None)
    mock.setex = AsyncMock(return_value=True)
    monkeypatch.setattr(health, "redis_client", mock)
    return mock


@pytest.fixture
def _router_unreachable(monkeypatch):
    @contextmanager
    def _raise_cm(_router):
        raise RouterConnectionError("connection refused")
        yield  # pragma: no cover

    monkeypatch.setattr(health.router_pool, "connect_to", _raise_cm)


@pytest.mark.asyncio
async def test_router_down_without_zerotier_is_offline(_router_unreachable, monkeypatch):
    monkeypatch.setattr(
        health, "_check_zerotier_tunnel_sync", lambda _nid: pytest.fail("no debe consultarse")
    )
    status = await health.check_router_health(_router(zerotier_node_id=None))

    assert status.status == "offline"
    assert status.zerotier_checked is False
    assert status.zerotier_online is None


@pytest.mark.asyncio
async def test_tunnel_down_when_zerotier_node_offline(_router_unreachable, monkeypatch):
    monkeypatch.setattr(health, "_check_zerotier_tunnel_sync", lambda _nid: False)
    status = await health.check_router_health(_router(zerotier_node_id="abc1234567"))

    assert status.status == "tunnel_down"
    assert status.zerotier_checked is True
    assert status.zerotier_online is False
    assert "Túnel ZeroTier caído" in status.error


@pytest.mark.asyncio
async def test_router_offline_when_zerotier_node_online(_router_unreachable, monkeypatch):
    monkeypatch.setattr(health, "_check_zerotier_tunnel_sync", lambda _nid: True)
    status = await health.check_router_health(_router(zerotier_node_id="abc1234567"))

    assert status.status == "offline"
    assert status.zerotier_checked is True
    assert status.zerotier_online is True
    assert "túnel ZeroTier está operativo" in status.error


@pytest.mark.asyncio
async def test_tunnel_check_inconclusive_keeps_offline(_router_unreachable, monkeypatch):
    # ZeroTier deshabilitado / sin configurar / nodo ausente → None
    monkeypatch.setattr(health, "_check_zerotier_tunnel_sync", lambda _nid: None)
    status = await health.check_router_health(_router(zerotier_node_id="abc1234567"))

    assert status.status == "offline"
    assert status.zerotier_checked is False
    assert status.zerotier_online is None


@pytest.mark.asyncio
async def test_health_uses_the_cache_client_it_is_given(_router_unreachable, _mock_redis):
    own_cache = AsyncMock()
    own_cache.get = AsyncMock(return_value=None)

    await health.check_router_health(_router(), own_cache)

    own_cache.setex.assert_awaited_once()
    _mock_redis.setex.assert_not_awaited()  # el global (atado al primer loop) no se toca


def test_worker_cycle_gets_a_new_cache_client_each_time(monkeypatch):
    """Regresión: reusar el cliente global entre ciclos (un asyncio.run cada uno) fallaba con 'Event loop is closed'."""
    from unittest.mock import MagicMock

    from app.workers import health_check

    router = _router()
    db = MagicMock()
    db.query.return_value.filter.return_value.all.return_value = [router]
    monkeypatch.setattr(health_check, "SessionLocal", lambda: db)
    caches = []

    def fresh_cache():
        cache = AsyncMock()
        caches.append(cache)
        return cache

    seen = []

    async def fake_check(r, cache):
        seen.append(cache)
        return MagicMock(status="online")

    monkeypatch.setattr(health_check, "new_cache_client", fresh_cache)
    monkeypatch.setattr(health_check, "check_router_health", fake_check)

    for _ in range(2):
        health_check.check_all_routers.run()

    assert seen == caches and len(caches) == 2
    assert all(c.aclose.await_count == 1 for c in caches)


# ── Tolerancia a fallos aislados ─────────────────────────────────────────────

def _previous_status(status: str, router) -> str:
    from datetime import datetime

    from app.schemas.router import RouterStatus

    return RouterStatus(
        router_id=router.id, status=status, ip=router.ip, checked_at=datetime.now(UTC)
    ).model_dump_json()


@pytest.fixture
def _no_delay(monkeypatch):
    monkeypatch.setattr(health, "HEALTH_RETRY_DELAY_SECONDS", 0)


def _flaky_connection(monkeypatch, results: list):
    """Cada intento de conexión consume un resultado: Exception → falla; otro valor → responde."""
    attempts = []

    @contextmanager
    def connect(_router, **_kwargs):
        attempts.append(1)
        outcome = results[len(attempts) - 1]
        if isinstance(outcome, Exception):
            raise outcome
        yield lambda command: [{"version": "7.15", "uptime": "1d", "name": "ether1"}]

    monkeypatch.setattr(health.router_pool, "connect_to", connect)
    return attempts


@pytest.mark.asyncio
async def test_single_failed_attempt_does_not_mark_an_online_router_offline(_mock_redis, _no_delay, monkeypatch):
    router = _router()
    _mock_redis.get = AsyncMock(return_value=_previous_status("online", router))
    attempts = _flaky_connection(monkeypatch, [RouterConnectionError("timeout"), "ok"])

    status = await health.check_router_health(router)

    assert status.status == "online"
    assert len(attempts) == 2


@pytest.mark.asyncio
async def test_two_consecutive_failures_mark_an_online_router_offline(_mock_redis, _no_delay, monkeypatch):
    router = _router()
    _mock_redis.get = AsyncMock(return_value=_previous_status("online", router))
    attempts = _flaky_connection(monkeypatch, [RouterConnectionError("timeout"), RouterConnectionError("timeout")])

    status = await health.check_router_health(router)

    assert status.status == "offline"
    assert len(attempts) == 2


@pytest.mark.asyncio
async def test_router_already_down_is_not_retried(_mock_redis, _no_delay, monkeypatch):
    """Un equipo ya caído se verifica con un solo intento: reintentar alargaría cada ciclo sin ganar nada."""
    router = _router()
    _mock_redis.get = AsyncMock(return_value=_previous_status("offline", router))
    attempts = _flaky_connection(monkeypatch, [RouterConnectionError("timeout"), "ok"])

    status = await health.check_router_health(router)

    assert status.status == "offline"
    assert len(attempts) == 1


@pytest.mark.asyncio
async def test_a_blip_does_not_write_a_connectivity_event(_mock_redis, _no_delay, monkeypatch):
    router = _router()
    _mock_redis.get = AsyncMock(return_value=_previous_status("online", router))
    _flaky_connection(monkeypatch, [RouterConnectionError("timeout"), "ok"])
    logged = []
    monkeypatch.setattr(
        "app.services.audit_service.log_connectivity_change", lambda *args: logged.append(args)
    )

    await health.check_router_health(router)

    assert logged == []


@pytest.fixture
def _audit_db(monkeypatch):
    """BD en memoria para el historial de auditoría que lee el health-check."""
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker
    from sqlalchemy.pool import StaticPool

    from app.core import database as db_module
    from app.core.database import Base

    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(bind=engine)
    session_factory = sessionmaker(bind=engine)
    monkeypatch.setattr(db_module, "SessionLocal", session_factory)
    yield session_factory
    Base.metadata.drop_all(bind=engine)


def _add_connectivity_event(session_factory, router, action, at):
    from app.models.audit_log import AuditLog

    db = session_factory()
    try:
        db.add(AuditLog(action=action, entity_type="Router", entity_id=str(router.id),
                        entity_name=router.name, detail={}, created_at=at))
        db.commit()
    finally:
        db.close()


def _capture_connectivity(monkeypatch):
    logged = []
    monkeypatch.setattr(
        "app.services.audit_service.log_connectivity_change", lambda *args, **kwargs: logged.append(args)
    )
    return logged


@pytest.mark.asyncio
async def test_recovery_is_logged_when_cache_expired_but_audit_shows_offline(
    _mock_redis, _no_delay, _audit_db, monkeypatch
):
    """Caché de Redis caducada + última auditoría 'caído' => la vuelta a línea se registra igualmente."""
    from datetime import datetime, timedelta

    from app.services.audit_service import AuditAction

    router = _router()
    _add_connectivity_event(_audit_db, router, AuditAction.GATEWAY_OFFLINE, datetime.now(UTC) - timedelta(hours=2))
    _mock_redis.get = AsyncMock(return_value=None)
    _flaky_connection(monkeypatch, ["ok"])
    logged = _capture_connectivity(monkeypatch)

    status = await health.check_router_health(router)

    assert status.status == "online"
    assert len(logged) == 1 and logged[0][2] == AuditAction.GATEWAY_ONLINE


@pytest.mark.asyncio
async def test_no_event_is_logged_when_audit_already_says_online(_mock_redis, _no_delay, _audit_db, monkeypatch):
    from datetime import datetime, timedelta

    from app.services.audit_service import AuditAction

    router = _router()
    _add_connectivity_event(_audit_db, router, AuditAction.GATEWAY_ONLINE, datetime.now(UTC) - timedelta(hours=2))
    _mock_redis.get = AsyncMock(return_value=None)
    _flaky_connection(monkeypatch, ["ok"])
    logged = _capture_connectivity(monkeypatch)

    await health.check_router_health(router)

    assert logged == []
