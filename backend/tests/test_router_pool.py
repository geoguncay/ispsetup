"""RouterPool: límite de sesiones por equipo y circuit breaker compartido (Fase 4)."""
import threading
from types import SimpleNamespace
from unittest.mock import MagicMock

import librouteros
import pytest

from app.core.config import settings
from app.core.security import encrypt_secret
from app.services.router import circuit_breaker as cb
from app.services.router import router_pool as pool_module
from app.services.router.router_pool import (
    RouterBusyError,
    RouterCircuitOpenError,
    RouterConnectionError,
    RouterPool,
    device_key,
)


def _device(ip="192.0.2.1", port=8728, timeout=1, attempts=1):
    return SimpleNamespace(
        name="R1", ip=ip, api_port=port, api_username="u", password_enc=encrypt_secret("p"),
        api_timeout=timeout, api_attempts=attempts, api_ssl=False,
    )


@pytest.fixture
def pool():
    return RouterPool()


@pytest.fixture
def connect(monkeypatch):
    mock = MagicMock(return_value=MagicMock())
    monkeypatch.setattr(pool_module, "connect", mock)
    return mock


def _fail(connect):
    connect.side_effect = OSError("sin ruta")


def _try(pool, dev, **kw):
    try:
        with pool.connect_to(dev, **kw):
            return "ok"
    except RouterConnectionError as exc:
        return exc


def test_success_connects_and_closes(pool, connect):
    api = connect.return_value
    assert _try(pool, _device()) == "ok"
    api.close.assert_called_once()


def test_circuit_opens_after_threshold_and_fails_fast(pool, connect):
    _fail(connect)
    dev = _device()
    for _ in range(settings.ROUTER_BREAKER_THRESHOLD):
        assert type(_try(pool, dev)) is RouterConnectionError
    assert connect.call_count == settings.ROUTER_BREAKER_THRESHOLD

    result = _try(pool, dev)
    assert isinstance(result, RouterCircuitOpenError)
    assert connect.call_count == settings.ROUTER_BREAKER_THRESHOLD  # no tocó la red


def test_half_open_allows_one_probe_then_closes_on_success(pool, connect, fake_task_lock_redis):
    _fail(connect)
    dev = _device()
    for _ in range(settings.ROUTER_BREAKER_THRESHOLD):
        _try(pool, dev)
    fake_task_lock_redis.now += settings.ROUTER_BREAKER_BASE_BACKOFF_SECONDS + 1

    connect.side_effect = None
    connect.return_value = MagicMock()
    assert _try(pool, dev) == "ok"
    assert _try(pool, dev) == "ok"  # cerrado: ya no limita
    assert not any(k.endswith(":open") for k in fake_task_lock_redis.store)


def test_half_open_probe_failure_reopens_with_longer_backoff(pool, connect, fake_task_lock_redis):
    _fail(connect)
    dev = _device()
    key = device_key(dev)
    for _ in range(settings.ROUTER_BREAKER_THRESHOLD):
        _try(pool, dev)
    first = fake_task_lock_redis.ttl(f"{cb.PREFIX}{key}:open")

    fake_task_lock_redis.now += first + 1
    assert type(_try(pool, dev)) is RouterConnectionError  # la sonda falla
    second = fake_task_lock_redis.ttl(f"{cb.PREFIX}{key}:open")
    assert second > first
    assert second <= settings.ROUTER_BREAKER_MAX_BACKOFF_SECONDS


def test_only_one_probe_while_half_open(pool, connect, fake_task_lock_redis):
    _fail(connect)
    dev = _device()
    for _ in range(settings.ROUTER_BREAKER_THRESHOLD):
        _try(pool, dev)
    fake_task_lock_redis.now += settings.ROUTER_BREAKER_BASE_BACKOFF_SECONDS + 1
    calls = connect.call_count

    cb.before_connect(device_key(dev))  # toma la sonda
    assert isinstance(_try(pool, dev), RouterCircuitOpenError)
    assert connect.call_count == calls


def test_bypass_tries_even_when_open_and_success_closes_circuit(pool, connect, fake_task_lock_redis):
    _fail(connect)
    dev = _device()
    for _ in range(settings.ROUTER_BREAKER_THRESHOLD):
        _try(pool, dev)
    assert isinstance(_try(pool, dev), RouterCircuitOpenError)

    connect.side_effect = None
    connect.return_value = MagicMock()
    assert _try(pool, dev, bypass_breaker=True) == "ok"
    assert _try(pool, dev) == "ok"  # el éxito cerró el circuito


def test_auth_error_does_not_count_as_down(pool, connect):
    connect.side_effect = librouteros.exceptions.TrapError("invalid user or password")
    dev = _device()
    for _ in range(settings.ROUTER_BREAKER_THRESHOLD + 2):
        result = _try(pool, dev)
        assert type(result) is RouterConnectionError
        assert "autenticación" in str(result)
    assert connect.call_count == settings.ROUTER_BREAKER_THRESHOLD + 2  # nunca se abrió


def test_breaker_is_per_device(pool, connect):
    _fail(connect)
    bad = _device(ip="192.0.2.10")
    for _ in range(settings.ROUTER_BREAKER_THRESHOLD):
        _try(pool, bad)
    assert isinstance(_try(pool, bad), RouterCircuitOpenError)

    connect.side_effect = None
    connect.return_value = MagicMock()
    assert _try(pool, _device(ip="192.0.2.11")) == "ok"


def test_redis_failure_disables_breaker_instead_of_blocking(pool, connect, monkeypatch):
    import redis

    class Broken:
        def __getattr__(self, name):
            def boom(*a, **k):
                raise redis.ConnectionError("caído")
            return boom

    monkeypatch.setattr(cb, "_get_client", lambda: Broken())
    assert _try(pool, _device()) == "ok"
    _fail(connect)
    assert type(_try(pool, _device())) is RouterConnectionError


def test_disabled_breaker_never_blocks(pool, connect, monkeypatch):
    monkeypatch.setattr(settings, "ROUTER_BREAKER_ENABLED", False)
    _fail(connect)
    dev = _device()
    for _ in range(settings.ROUTER_BREAKER_THRESHOLD + 3):
        assert type(_try(pool, dev)) is RouterConnectionError
    assert connect.call_count == settings.ROUTER_BREAKER_THRESHOLD + 3


def test_per_device_session_limit_rejects_excess_after_timeout(pool, connect, monkeypatch):
    monkeypatch.setattr(settings, "ROUTER_MAX_CONNECTIONS_PER_DEVICE", 1)
    dev = _device(ip="192.0.2.50", timeout=1)
    held, release = threading.Event(), threading.Event()

    def holder():
        with pool.connect_to(dev):
            held.set()
            release.wait(5)

    t = threading.Thread(target=holder)
    t.start()
    assert held.wait(2)
    try:
        result = _try(pool, dev)
        assert isinstance(result, RouterBusyError)
    finally:
        release.set()
        t.join()
    assert _try(pool, dev) == "ok"  # liberado el cupo, vuelve a funcionar


def test_semaphore_is_released_when_connection_fails(pool, connect, monkeypatch):
    monkeypatch.setattr(settings, "ROUTER_MAX_CONNECTIONS_PER_DEVICE", 1)
    monkeypatch.setattr(settings, "ROUTER_BREAKER_ENABLED", False)
    dev = _device(ip="192.0.2.60")
    _fail(connect)
    for _ in range(3):
        assert type(_try(pool, dev)) is RouterConnectionError  # no se queda sin cupo
