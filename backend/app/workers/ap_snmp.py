"""Tarea Celery: sondeo SNMP periódico de los puntos de acceso (APs PtP y PtMP).

Beat la dispara cada minuto; la ronda solo corre si el módulo Dispositivos → APs está activo
(`devices_aps_enabled`) y pasó el intervalo configurado (`snmp_interval_minutes`).
"""
import asyncio
import logging
from datetime import UTC, datetime

from app.core import database
from app.services.snmp import ap_store
from app.workers.celery_app import celery_app
from app.workers.locks import single_instance

logger = logging.getLogger(__name__)

TASK_NAME = "app.workers.ap_snmp.poll_ap_snmp"


@celery_app.task(name=TASK_NAME)
@single_instance(TASK_NAME)
def poll_ap_snmp():
    db = database.SessionLocal()
    now = datetime.now(UTC)
    try:
        if not ap_store.is_aps_module_enabled(db):
            return
        targets, interval_minutes = ap_store.load_ap_targets(db)
        if not ap_store.is_ap_round_due(ap_store.last_ap_round_at(db), interval_minutes, now):
            return
        readings = asyncio.run(ap_store.poll_targets_async(targets)) if targets else {}
        transitions = ap_store.apply_ap_readings(db, readings, now, prune_untracked=True)
        db.commit()
        ap_store.log_ap_transitions(db, transitions)

        ok = sum(1 for r in readings.values() if r.reachable)
        logger.info("SNMP APs: %s sondeados, %s respondieron", len(targets), ok)

        if now.minute < 5:
            ap_store.purge_old_ap_samples(db, now)
    except Exception as exc:
        logger.error("Error en poll_ap_snmp: %s", exc, exc_info=True)
        db.rollback()
    finally:
        db.close()
