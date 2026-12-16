"""
Tareas Celery de los cambios de precio y velocidad de planes y servicios (ver app.services.plan_changes).
"""
import logging
import uuid

from app.core import database
from app.services.plan_changes import apply_due_changes, run_change
from app.workers.celery_app import celery_app
from app.workers.locks import single_instance

logger = logging.getLogger(__name__)


@celery_app.task(name="app.workers.plan_changes.run_plan_change")
def run_plan_change(change_id: str) -> None:
    """Sincroniza con MikroTik un cambio de plan ya guardado en el catálogo."""
    db = database.SessionLocal()
    try:
        run_change(db, uuid.UUID(change_id))
    finally:
        db.close()


@celery_app.task(name="app.workers.plan_changes.apply_scheduled_plan_changes")
@single_instance("app.workers.plan_changes.apply_scheduled_plan_changes")
def apply_scheduled_plan_changes() -> dict:
    """Aplica los cambios programados cuya fecha ya llegó."""
    db = database.SessionLocal()
    try:
        applied = apply_due_changes(db)
        if applied:
            logger.info("Cambios de plan programados aplicados: %s", applied)
        return {"applied": applied}
    finally:
        db.close()
