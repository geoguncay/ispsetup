"""Tareas Celery: resumen horario/diario del historial de presencia de clientes y su retención."""
import logging
from datetime import datetime, timezone

from app.core import database
from app.services import client_history
from app.workers.celery_app import celery_app
from app.workers.locks import single_instance

logger = logging.getLogger(__name__)

ROLLUP_TASK = "app.workers.client_history.rollup_client_status"
PURGE_TASK = "app.workers.client_history.purge_client_status_history"


@celery_app.task(name=ROLLUP_TASK)
@single_instance(ROLLUP_TASK)
def rollup_client_status():
    db = database.SessionLocal()
    try:
        done = client_history.run_rollup(db, datetime.now(timezone.utc))
        if any(done.values()):
            logger.info("Historial de presencia: buckets resumidos %s", done)
    except Exception as exc:
        logger.error("Error en rollup_client_status: %s", exc, exc_info=True)
        db.rollback()
    finally:
        db.close()


@celery_app.task(name=PURGE_TASK)
@single_instance(PURGE_TASK)
def purge_client_status_history():
    db = database.SessionLocal()
    try:
        raw, hourly = client_history.purge_old(db, datetime.now(timezone.utc))
        logger.info("Historial de presencia: %s muestras y %s buckets horarios borrados", raw, hourly)
    except Exception as exc:
        logger.error("Error en purge_client_status_history: %s", exc, exc_info=True)
        db.rollback()
    finally:
        db.close()


HEALTH_TASK = "app.workers.client_history.record_client_health"


@celery_app.task(name=HEALTH_TASK)
@single_instance(HEALTH_TASK)
def record_client_health():
    """Puntaje de salud y alertas de hoy para todos los clientes (cada hora: el día se recalcula)."""
    from app.services import client_health

    db = database.SessionLocal()
    now = datetime.now(timezone.utc)
    try:
        written = client_health.record_daily(db, now)
        logger.info("Salud de clientes: %s clientes evaluados", written)
        if now.hour == 4:
            client_health.purge_old(db, now)
    except Exception as exc:
        logger.error("Error en record_client_health: %s", exc, exc_info=True)
        db.rollback()
    finally:
        db.close()
