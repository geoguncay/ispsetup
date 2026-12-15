"""Colas, límites de tiempo y caducidad de las tareas periódicas (app/workers/policy.py)."""
import importlib

import pytest

from app.workers.policy import ALL_QUEUES, QUEUE_DEFAULT, QUEUE_POLL, TASK_POLICY


@pytest.fixture(scope="module")
def celery_app():
    app = importlib.import_module("app.workers.celery_app").celery_app
    app.loader.import_default_modules()
    return app


def _app_tasks(celery_app):
    return {n for n in celery_app.tasks if n.startswith("app.workers.")}


def test_every_registered_task_has_a_policy_and_vice_versa(celery_app):
    assert _app_tasks(celery_app) == set(TASK_POLICY)


def test_limits_are_coherent():
    for name, p in TASK_POLICY.items():
        assert p.queue in ALL_QUEUES, name
        assert 0 < p.soft_time_limit < p.time_limit, name
        assert p.lock_ttl > p.time_limit, name


def test_routes_and_annotations_come_from_policy(celery_app):
    routes = celery_app.conf.task_routes
    notes = celery_app.conf.task_annotations
    for name, p in TASK_POLICY.items():
        assert routes[name] == {"queue": p.queue}
        assert notes[name] == {"soft_time_limit": p.soft_time_limit, "time_limit": p.time_limit}
        task = celery_app.tasks[name]
        assert task.soft_time_limit == p.soft_time_limit
        assert task.time_limit == p.time_limit


def test_polling_and_slow_jobs_use_different_queues():
    assert TASK_POLICY["app.workers.traffic.poll_traffic"].queue == QUEUE_POLL
    assert TASK_POLICY["app.workers.health_check.check_all_routers"].queue == QUEUE_POLL
    assert TASK_POLICY["app.workers.billing.generate_monthly_invoices"].queue == QUEUE_DEFAULT
    assert TASK_POLICY["app.workers.suspension.daily_suspension_check"].queue == QUEUE_DEFAULT


def test_beat_ticks_expire_so_backlog_is_dropped(celery_app):
    schedule = celery_app.conf.beat_schedule
    for entry in schedule.values():
        expires = TASK_POLICY[entry["task"]].expires
        assert entry.get("options", {}).get("expires") == expires
    assert schedule["poll-traffic-5s"]["options"]["expires"] == 5


def test_queues_declared_and_worker_default_consumes_them(celery_app):
    declared = {q.name for q in celery_app.conf.task_queues}
    assert declared == set(ALL_QUEUES)
    assert celery_app.conf.task_acks_late is True
    assert celery_app.conf.worker_prefetch_multiplier == 1


def test_results_are_ignored_except_for_tasks_awaited_by_the_api(celery_app):
    assert celery_app.conf.task_ignore_result is True
    awaited = {n for n in _app_tasks(celery_app) if not celery_app.tasks[n].ignore_result}
    assert awaited == {"app.workers.backup.run_backup", "app.workers.backup.run_router_backup"}
