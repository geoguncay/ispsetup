"""
Punto de entrada único del monolito:  python -m app.run <rol>

Roles: api | worker | beat | collector | migrate   (ver app/core/roles.py)
También se puede elegir con la variable APP_ROLE:  python -m app.run
"""
import argparse
import logging
import os
import sys

from app.core.config import settings
from app.core.roles import ROLES, missing_settings

logger = logging.getLogger("app.run")


def _exec(argv: list[str]) -> None:
    """Reemplaza el proceso (PID 1 en Docker) para que reciba SIGTERM directamente."""
    os.execvp(argv[0], argv)


def run_api() -> None:
    if settings.ENVIRONMENT == "development":
        return _exec(["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--reload"])
    _exec([
        "gunicorn", "app.main:app",
        "--worker-class", "uvicorn.workers.UvicornWorker",
        "--workers", str(settings.WEB_CONCURRENCY),
        "--bind", "0.0.0.0:8000",
        "--access-logfile", "-", "--error-logfile", "-",
    ])


def run_worker() -> None:
    _exec([
        "celery", "-A", "app.workers.celery_app", "worker",
        "--loglevel=info",
        f"--concurrency={settings.CELERY_CONCURRENCY}",
        f"--queues={settings.CELERY_QUEUES}",
    ])


def run_beat() -> None:
    schedule_file = os.environ.get("CELERYBEAT_SCHEDULE_FILE", "/app/celerybeat/celerybeat-schedule")
    _exec([
        "celery", "-A", "app.workers.celery_app", "beat", "--loglevel=info",
        "--scheduler", "celery.beat.PersistentScheduler", "-s", schedule_file,
    ])


def run_collector() -> None:
    from app.services.netflow.collector import main

    main()


def run_migrate() -> None:
    from app.core.database import Base, engine, run_migrations, run_pre_create_migrations
    from app.core.seed import run_seed

    # Importar la app registra todos los modelos en Base.metadata (igual que el lifespan de la API).
    import app.main  # noqa: F401

    logging.basicConfig(level=logging.INFO)
    run_pre_create_migrations(engine)
    Base.metadata.create_all(bind=engine)
    run_migrations(engine)
    run_seed()
    logger.info("Migración y seed completados.")


RUNNERS = {
    "api": run_api,
    "worker": run_worker,
    "beat": run_beat,
    "collector": run_collector,
    "migrate": run_migrate,
}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m app.run", description=__doc__)
    parser.add_argument("role", nargs="?", default=os.environ.get("APP_ROLE"), choices=sorted(ROLES))
    args = parser.parse_args(argv)
    if not args.role:
        parser.error("indica un rol o define APP_ROLE")

    role = ROLES[args.role]
    missing = missing_settings(role, settings)
    if missing:
        print(f"[{role.name}] faltan variables obligatorias: {', '.join(missing)}", file=sys.stderr)
        return 2

    RUNNERS[role.name]()
    return 0


if __name__ == "__main__":
    sys.exit(main())
