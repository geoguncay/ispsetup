"""single_instance: una sola ejecución a la vez por tarea, con lock propio y liberación segura."""
import pytest

from app.workers import locks
from app.workers.policy import LOCK_TTL_MARGIN_SECONDS

TASK = "app.workers.traffic.poll_traffic"
KEY = f"{locks.LOCK_PREFIX}{TASK}"


def test_runs_and_releases_lock(fake_task_lock_redis):
    @locks.single_instance(TASK)
    def job(x):
        assert KEY in fake_task_lock_redis.store
        return x * 2

    assert job(21) == 42
    assert KEY not in fake_task_lock_redis.store


def test_overlapping_run_is_skipped_and_does_not_touch_the_lock(fake_task_lock_redis):
    calls = []
    fake_task_lock_redis.store[KEY] = "otro-proceso"

    @locks.single_instance(TASK)
    def job():
        calls.append(1)

    assert job() is None
    assert calls == []
    assert fake_task_lock_redis.store[KEY] == "otro-proceso"


def test_nested_call_of_same_task_is_skipped(fake_task_lock_redis):
    inner = []

    @locks.single_instance(TASK)
    def job():
        inner.append(job())
        return "outer"

    assert job() == "outer"
    assert inner == [None]


def test_lock_is_released_when_task_raises(fake_task_lock_redis):
    @locks.single_instance(TASK)
    def job():
        raise RuntimeError("boom")

    with pytest.raises(RuntimeError):
        job()
    assert KEY not in fake_task_lock_redis.store


def test_only_owner_releases_an_expired_and_retaken_lock(fake_task_lock_redis):
    @locks.single_instance(TASK)
    def job():
        # el lock caducó y otro proceso lo tomó mientras esta tarea seguía viva
        fake_task_lock_redis.store[KEY] = "otro-proceso"

    job()
    assert fake_task_lock_redis.store[KEY] == "otro-proceso"


def test_lock_ttl_covers_hard_time_limit(monkeypatch):
    seen = {}

    class Client:
        def set(self, key, value, nx, ex):
            seen["ex"] = ex
            return True

        def eval(self, *a):
            return 1

    monkeypatch.setattr(locks, "_get_client", lambda: Client())
    locks.single_instance(TASK)(lambda: None)()
    assert seen["ex"] == 30 + LOCK_TTL_MARGIN_SECONDS


def test_tasks_are_wrapped_by_the_lock(fake_task_lock_redis):
    from app.workers.traffic import poll_traffic

    fake_task_lock_redis.store[KEY] = "otro-proceso"
    assert poll_traffic() is None  # omitida: no abre BD ni routers
