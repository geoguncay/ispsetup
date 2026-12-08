"""Roles de ejecución: validación de configuración y despacho del entrypoint."""
import pytest

from app import run
from app.core.config import Settings
from app.core.roles import ROLES, missing_settings


def _settings(**overrides) -> Settings:
    base = {
        "DATABASE_URL": "sqlite://",
        "REDIS_URL": "redis://localhost:6379/0",
        "SECRET_KEY": None,
        "FERNET_KEY": None,
        "ADMIN_SEED_PASSWORD": None,
    }
    base.update(overrides)
    return Settings(_env_file=None, **base)


def test_every_runner_has_a_role_and_vice_versa():
    assert set(run.RUNNERS) == set(ROLES)


def test_collector_and_beat_do_not_need_secrets():
    s = _settings()
    assert missing_settings(ROLES["collector"], s) == []
    assert missing_settings(ROLES["beat"], s) == []


def test_worker_needs_fernet_but_not_jwt_secret():
    assert missing_settings(ROLES["worker"], _settings()) == ["FERNET_KEY"]
    assert missing_settings(ROLES["worker"], _settings(FERNET_KEY="x")) == []


def test_api_does_not_need_seed_password_since_it_no_longer_migrates():
    s = _settings(ENVIRONMENT="development", SECRET_KEY="s", FERNET_KEY="f")
    assert missing_settings(ROLES["api"], s) == []


def test_migrate_does_not_require_seed_password():
    # Sin contraseña de seed, el admin se crea desde el sign-up del primer arranque.
    assert missing_settings(ROLES["migrate"], _settings()) == []


def test_main_fails_fast_when_role_config_is_missing(monkeypatch, capsys):
    monkeypatch.setattr(run, "settings", _settings())
    monkeypatch.setitem(run.RUNNERS, "worker", lambda: pytest.fail("no debe arrancar"))
    assert run.main(["worker"]) == 2
    assert "FERNET_KEY" in capsys.readouterr().err


def test_main_dispatches_to_role_runner(monkeypatch):
    called = []
    monkeypatch.setattr(run, "settings", _settings(FERNET_KEY="f"))
    monkeypatch.setitem(run.RUNNERS, "worker", lambda: called.append("worker"))
    assert run.main(["worker"]) == 0
    assert called == ["worker"]


def test_role_can_come_from_app_role_env(monkeypatch):
    monkeypatch.setenv("APP_ROLE", "collector")
    called = []
    monkeypatch.setattr(run, "settings", _settings())
    monkeypatch.setitem(run.RUNNERS, "collector", lambda: called.append(1))
    # el default de argparse se evalúa al construir el parser, dentro de main()
    assert run.main([]) == 0
    assert called == [1]


def test_worker_command_uses_configured_queues(monkeypatch):
    captured = {}
    monkeypatch.setattr(run, "_exec", lambda argv: captured.setdefault("argv", argv))
    monkeypatch.setattr(run, "settings", _settings(CELERY_QUEUES="poll,device", CELERY_CONCURRENCY=4))
    run.run_worker()
    assert "--queues=poll,device" in captured["argv"]
    assert "--concurrency=4" in captured["argv"]


def test_api_uses_reload_in_development_and_gunicorn_in_production(monkeypatch):
    calls = []
    monkeypatch.setattr(run, "_exec", lambda argv: calls.append(argv))
    monkeypatch.setattr(run, "settings", _settings(ENVIRONMENT="development"))
    run.run_api()
    monkeypatch.setattr(run, "settings", _settings(ENVIRONMENT="production", WEB_CONCURRENCY=3))
    run.run_api()
    assert calls[0][0] == "uvicorn" and "--reload" in calls[0]
    assert calls[1][0] == "gunicorn" and calls[1][calls[1].index("--workers") + 1] == "3"
