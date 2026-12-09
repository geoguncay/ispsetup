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
    if job.kind == "change_plan":
        _run_change_plan(db, job, rows)
        return
    if job.kind == "migrate_router":
        _run_migrate_router(db, job, rows)
        return
    if job.kind == "import_full":
        _run_import_full(db, job, rows)
        return
    if job.kind == "router_sync":
        _run_router_sync(db, job)
        return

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


def _run_change_plan(db, job: ClientImportJob, items: list[dict]) -> None:
    """Cambio de plan masivo: `payload` son los clientes a cambiar y `params["apply"]` el modo."""
    from app.services.bulk.change_plan import execute_plan_changes

    def on_progress(processed: int, applied: int, failed: int) -> None:
        if processed % PROGRESS_EVERY and processed != len(items):
            return
        job.processed, job.imported_count, job.failed_count = processed, applied, failed
        db.commit()

    try:
        applied, failures = execute_plan_changes(db, items, (job.params or {}).get("apply", "immediate"), on_progress)
        job.processed, job.imported_count, job.failed_count = len(items), applied, len(failures)
        job.failures = failures
        job.status = "done"
    except Exception as exc:
        db.rollback()
        logger.exception("[BulkPlan] trabajo %s falló", job.id)
        job.status = "failed"
        job.error = str(exc)[:500]
    finally:
        job.payload = []
        job.finished_at = datetime.now(timezone.utc)
        db.commit()

    user = db.get(User, job.user_id) if job.user_id else None
    log_event(
        db, AuditAction.BULK_CHANGE_PLAN,
        entity_type="ClientBulk", entity_id=job.id,
        entity_name="Cambio de plan masivo",
        user_id=job.user_id, user_name=user.name if user else None,
        detail=audit_detail(
            "Cambio de plan masivo finalizado",
            total=job.total, applied_count=job.imported_count, failed_count=job.failed_count,
            apply=(job.params or {}).get("apply"), plan_summary=(job.params or {}).get("summary"),
        ),
    )


def _run_migrate_router(db, job: ClientImportJob, items: list[dict]) -> None:
    """Migración de router: `params` guarda los routers; al terminar, `params["results"]` los migrados (para revertir)."""
    from app.services.bulk.migrate_router import execute_migration

    params = dict(job.params or {})

    def on_progress(processed: int, migrated: int, failed: int) -> None:
        if processed % PROGRESS_EVERY and processed != len(items):
            return
        job.processed, job.imported_count, job.failed_count = processed, migrated, failed
        db.commit()

    try:
        migrated, failures, pending = execute_migration(
            db, items, uuid.UUID(params["from_router_id"]), uuid.UUID(params["to_router_id"]), on_progress,
        )
        job.processed, job.imported_count, job.failed_count = len(items), len(migrated), len(failures)
        job.sync_pending_count = pending
        job.failures = failures
        params["results"] = migrated
        job.params = params
        job.status = "done"
    except Exception as exc:
        db.rollback()
        logger.exception("[BulkMigrate] trabajo %s falló", job.id)
        job.status = "failed"
        job.error = str(exc)[:500]
    finally:
        job.payload = []
        job.finished_at = datetime.now(timezone.utc)
        db.commit()

    user = db.get(User, job.user_id) if job.user_id else None
    log_event(
        db, AuditAction.BULK_MIGRATE_ROUTER,
        entity_type="ClientBulk", entity_id=job.id,
        entity_name="Migración de clientes entre routers",
        user_id=job.user_id, user_name=user.name if user else None,
        detail=audit_detail(
            "Migración masiva de clientes finalizada",
            total=job.total, migrated_count=job.imported_count, failed_count=job.failed_count,
            removals_pending=job.sync_pending_count,
            from_router_id=params.get("from_router_id"), to_router_id=params.get("to_router_id"),
            revert_of=params.get("revert_of"),
        ),
    )


def _run_import_full(db, job: ClientImportJob, items: list[dict]) -> None:
    """Importación completa: `payload` son los clientes con sus cambios autorizados (incluye contraseñas PPPoE)."""
    from app.services.bulk.full_import import execute_full_import

    params = dict(job.params or {})

    def on_progress(processed: int, done: int, failed: int) -> None:
        if processed % PROGRESS_EVERY and processed != len(items):
            return
        job.processed, job.failed_count = processed, failed
        db.commit()

    try:
        created, updated, failures, pending = execute_full_import(db, items, params.get("plan_apply", "immediate"), on_progress)
        job.processed, job.imported_count, job.updated_count = len(items), created, updated
        job.failed_count, job.sync_pending_count, job.failures = len(failures), pending, failures
        job.status = "done"
    except Exception as exc:
        db.rollback()
        logger.exception("[ImportFull] trabajo %s falló", job.id)
        job.status = "failed"
        job.error = str(exc)[:500]
    finally:
        job.payload = []  # contiene contraseñas PPPoE
        job.finished_at = datetime.now(timezone.utc)
        db.commit()

    user = db.get(User, job.user_id) if job.user_id else None
    log_event(
        db, AuditAction.IMPORT_FULL_CLIENTS,
        entity_type="ClientBulk", entity_id=job.id,
        entity_name="Importación completa de clientes",
        user_id=job.user_id, user_name=user.name if user else None,
        detail=audit_detail(
            "Importación completa de clientes finalizada",
            total=job.total, created_count=job.imported_count, updated_count=job.updated_count,
            failed_count=job.failed_count, groups=params.get("groups"), plan_apply=params.get("plan_apply"),
        ),
    )


def _run_router_sync(db, job: ClientImportJob) -> None:
    """Reconcilia los clientes del router con MikroTik: `params` trae `router_id` e `include_pppoe`."""
    from app.models.router import Router
    from app.services.router.client_backfill import sync_router_clients

    params = dict(job.params or {})

    def on_progress(processed: int, synced: int, pending: int) -> None:
        job.processed, job.imported_count, job.sync_pending_count = processed, synced, pending
        if processed % PROGRESS_EVERY and processed != job.total:
            return
        db.commit()

    try:
        router = db.get(Router, uuid.UUID(params["router_id"]))
        if router is None:
            raise ValueError("Router no encontrado.")
        result = sync_router_clients(db, router, include_pppoe=params.get("include_pppoe", False), on_progress=on_progress)
        job.processed, job.imported_count, job.sync_pending_count = result["total"], result["synced"], result["pending"]
        job.total = max(job.total, result["total"])
        job.status = "done"
    except Exception as exc:
        db.rollback()
        logger.exception("[RouterSync] trabajo %s falló", job.id)
        job.status = "failed"
        job.error = str(exc)[:500]
    finally:
        job.finished_at = datetime.now(timezone.utc)
        db.commit()

    user = db.get(User, job.user_id) if job.user_id else None
    log_event(
        db, AuditAction.ROUTER_CLIENT_SYNC,
        entity_type="Router", entity_id=params.get("router_id"),
        entity_name=params.get("router_name"),
        user_id=job.user_id, user_name=user.name if user else None,
        detail=audit_detail(
            "Sincronización de clientes con el router finalizada",
            total=job.total, synced_count=job.imported_count, pending_count=job.sync_pending_count,
        ),
    )


@celery_app.task(name="app.workers.client_import.run_client_import")
def run_client_import(job_id: str) -> None:
    db = database.SessionLocal()
    try:
        process_import_job(db, uuid.UUID(job_id))
    finally:
        db.close()
