"""Tarea Celery diaria: borra los eventos de auditoría más antiguos que la retención configurada."""
import logging
from datetime import datetime, timezone

from app.core import database
from app.models.system_settings import SystemSettings
from app.services import audit_service
from app.workers.celery_app import celery_app
from app.workers.locks import single_instance

logger = logging.getLogger(__name__)

PURGE_TASK = "app.workers.audit.purge_audit_logs"
DEFAULT_RETENTION_DAYS = 90


@celery_app.task(name=PURGE_TASK)
@single_instance(PURGE_TASK)
def purge_audit_logs():
    db = database.SessionLocal()
    try:
        cfg = db.query(SystemSettings).first()
        days = cfg.maint_audit_log_retention_days if cfg else DEFAULT_RETENTION_DAYS
        deleted = audit_service.purge_audit_logs_older_than(db, datetime.now(timezone.utc), days)
        logger.info("Auditoría: %s eventos anteriores a %s días borrados", deleted, days)
    except Exception as exc:
        logger.error("Error en purge_audit_logs: %s", exc, exc_info=True)
        db.rollback()
    finally:
        db.close()
