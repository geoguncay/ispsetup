"""Tarea Celery: sondeo SNMP de los equipos de clientes (antenas/CPE).

Beat la dispara cada minuto; la ronda solo corre si pasó el intervalo de Ajustes
(`snmp_interval_minutes`) desde la anterior.
"""
import asyncio
import logging
from datetime import datetime, timezone

from app.core import database
from app.services.snmp import store
from app.services.snmp.cpe import SnmpClient
from app.workers.celery_app import celery_app
from app.workers.locks import single_instance

logger = logging.getLogger(__name__)

TASK_NAME = "app.workers.cpe_snmp.poll_cpe_snmp"


@celery_app.task(name=TASK_NAME)
@single_instance(TASK_NAME)
def poll_cpe_snmp():
    db = database.SessionLocal()
    now = datetime.now(timezone.utc)
    try:
        config = store.load_config(db)
        if config is None or not store.is_due(store.last_round_at(db), config.interval_minutes, now):
            return
        targets = sorted(store.load_targets(db), key=lambda t: (str(t[0]), t[1]))
        ips = sorted({ip for _, ip in targets})
        readings_by_ip = {}
        if ips:
            client = SnmpClient(config.community, port=config.port, timeout=config.timeout)
            try:
                readings_by_ip = asyncio.run(client.read_many(ips))
            finally:
                client.close()
        store.apply(db, {t: readings_by_ip[t[1]] for t in targets}, now)
        db.commit()
        ok = sum(1 for r in readings_by_ip.values() if r.reachable)
        logger.info("SNMP: %s equipos sondeados, %s respondieron", len(ips), ok)

        if now.minute < 5:  # una vez por hora basta
            store.purge_old(db, now)
    except Exception as exc:
        logger.error("Error en poll_cpe_snmp: %s", exc, exc_info=True)
        db.rollback()
    finally:
        db.close()
