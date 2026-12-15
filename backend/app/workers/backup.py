"""Tareas Celery de respaldos (cola `default`, donde está pg_dump y BACKUP_DIR)."""
import logging
import uuid

from app.core import database
from app.models.router import Router
from app.services import backup_jobs
from app.workers.celery_app import celery_app
from app.workers.locks import single_instance

logger = logging.getLogger(__name__)

SCHEDULED_TASK = "app.workers.backup.scheduled_backups"


def _run_result(run) -> dict:
    if run.status != "ok":
        return {"ok": False, "error": run.error, "run_id": str(run.id)}
    return {
        "ok": True,
        "run_id": str(run.id),
        "filename": run.filename,
        "size_bytes": run.size_bytes,
        "changed": run.changed,
        "created_at": run.created_at.isoformat(),
    }


@celery_app.task(name="app.workers.backup.run_backup", ignore_result=False)
def run_backup() -> dict:
    """Respaldo manual de la BD. Devuelve {ok, filename, size_bytes, created_at} o {ok: False, error}."""
    with database.SessionLocal() as db:
        return _run_result(backup_jobs.run_system_backup(db, trigger="manual"))


@celery_app.task(name="app.workers.backup.run_router_backup", ignore_result=False)
def run_router_backup(router_id: str) -> dict:
    """Respaldo manual de la configuración de un router."""
    with database.SessionLocal() as db:
        router = db.get(Router, uuid.UUID(str(router_id)))
        if router is None:
            return {"ok": False, "error": "Router no encontrado"}
        return _run_result(backup_jobs.run_router_backup(db, router, trigger="manual"))


@celery_app.task(name=SCHEDULED_TASK)
@single_instance(SCHEDULED_TASK)
def scheduled_backups() -> dict:
    """Beat la dispara cada hora; corre una vez al día a partir de la hora configurada."""
    with database.SessionLocal() as db:
        result = backup_jobs.run_scheduled(db)
    if result["system"] or result["routers"]:
        logger.info("Respaldos automáticos: %s", result)
    return result
