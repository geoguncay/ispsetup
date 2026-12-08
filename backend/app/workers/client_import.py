"""Tarea Celery: importación masiva de clientes en segundo plano (cola `default`)."""
import logging
import uuid
from datetime import datetime, timezone

from app.core import database
from app.models.client_import_job import ClientImportJob
from app.models.user import User
from app.services.audit_service import AuditAction, audit_detail, log_event
from app.services.client_import import import_clients
from app.workers.celery_app import celery_app

logger = logging.getLogger(__name__)

PROGRESS_EVERY = 5


def process_import_job(db, job_id: uuid.UUID) -> None:
    """Ejecuta el trabajo `job_id` con la sesión `db`. Separada de la tarea para poder probarla."""
    job = db.get(ClientImportJob, job_id)
    if job is None or job.status not in ("pending", "running"):
        return
    job.status = "running"
    job.started_at = datetime.now(timezone.utc)
    db.commit()

    rows = list(job.payload or [])

    def on_progress(processed: int, imported: int, failed: int) -> None:
        if processed % PROGRESS_EVERY and processed != len(rows):
            return
        job.processed, job.imported_count, job.failed_count = processed, imported, failed
        db.commit()

    try:
        successes, failures = import_clients(db, rows, on_progress=on_progress, on_duplicate=job.on_duplicate)
        job.processed = len(rows)
        job.updated_count = sum(1 for s in successes if s.get("updated"))
        job.imported_count = len(successes) - job.updated_count
        job.failed_count = len(failures)
        job.sync_pending_count = sum(1 for s in successes if s.get("sync_pending"))
        job.failures = failures
        job.status = "done"
    except Exception as exc:  # error inesperado: no dejar el trabajo colgado en "running"
        db.rollback()
        logger.exception("[Import] trabajo %s falló", job_id)
        job.status = "failed"
        job.error = str(exc)[:500]
    finally:
        job.payload = []  # contiene contraseñas PPPoE
        job.finished_at = datetime.now(timezone.utc)
        db.commit()

    user = db.get(User, job.user_id) if job.user_id else None
    log_event(
        db, AuditAction.IMPORT_CLIENT_FILE,
        entity_type="ClientImport", entity_id=job.id,
        entity_name="Importación masiva de clientes",
        user_id=job.user_id, user_name=user.name if user else None,
        detail=audit_detail(
            "Importación masiva de clientes finalizada",
            total=job.total, imported_count=job.imported_count, updated_count=job.updated_count,
            failed_count=job.failed_count, sync_pending_count=job.sync_pending_count,
        ),
    )


@celery_app.task(name="app.workers.client_import.run_client_import")
def run_client_import(job_id: str) -> None:
    db = database.SessionLocal()
    try:
        process_import_job(db, uuid.UUID(job_id))
    finally:
        db.close()
