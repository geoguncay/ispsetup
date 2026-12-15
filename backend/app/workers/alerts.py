"""Tarea periódica: evaluación de las reglas de alerta por umbral (cada minuto)."""
from __future__ import annotations

import logging
from datetime import datetime, timezone

from app.core import database
from app.services.alerts.thresholds import evaluate_all
from app.workers.celery_app import celery_app
from app.workers.locks import single_instance

logger = logging.getLogger(__name__)

TASK_NAME = "app.workers.alerts.evaluate_alert_rules"


@celery_app.task(name=TASK_NAME)
@single_instance(TASK_NAME)
def evaluate_alert_rules():
    db = database.SessionLocal()
    try:
        summary = evaluate_all(db, datetime.now(timezone.utc))
        if summary.get("opened") or summary.get("resolved"):
            logger.info("Reglas de alerta: %s", summary)
        return summary
    finally:
        db.close()


DIGEST_TASK = "app.workers.alerts.send_alert_digest"


@celery_app.task(name=DIGEST_TASK)
@single_instance(DIGEST_TASK)
def send_alert_digest():
    from app.services.alerts.digest import send_digest

    db = database.SessionLocal()
    try:
        return send_digest(db, datetime.now(timezone.utc))
    finally:
        db.close()
