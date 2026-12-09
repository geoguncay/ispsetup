"""Tarea Celery: muestreo por minuto de los recursos de cada router activo."""
import asyncio
import logging
from datetime import datetime, timezone

from app.core import database
from app.models.router import Router
from app.models.router_resource_sample import RouterResourceSample
from app.services.router import resources
from app.workers.celery_app import celery_app
from app.workers.locks import single_instance

logger = logging.getLogger(__name__)

SAMPLE_TIMEOUT_SECONDS = 20


@celery_app.task(name="app.workers.router_resources.sample_router_resources")
@single_instance("app.workers.router_resources.sample_router_resources")
def sample_router_resources():
    """Lee CPU, memoria, disco, temperatura y sesiones de cada router y guarda una muestra."""
    db = database.SessionLocal()
    now = datetime.now(timezone.utc).replace(second=0, microsecond=0)
    try:
        routers = db.query(Router).filter(Router.active == True).all()  # noqa: E712
        if not routers:
            return

        async def gather():
            loop = asyncio.get_running_loop()
            return await asyncio.gather(
                *[asyncio.wait_for(loop.run_in_executor(None, resources.collect, r), SAMPLE_TIMEOUT_SECONDS) for r in routers],
                return_exceptions=True,
            )

        saved = 0
        for router, result in zip(routers, asyncio.run(gather())):
            if isinstance(result, Exception) or not result:
                continue
            db.merge(RouterResourceSample(router_id=router.id, timestamp=now, **result))
            saved += 1
        db.commit()
        logger.info("Recursos: %s muestras guardadas de %s routers", saved, len(routers))

        if now.minute == 0:  # una vez por hora basta
            resources.purge_old(db, now)
    except Exception as exc:
        logger.error("Error en sample_router_resources: %s", exc, exc_info=True)
        db.rollback()
    finally:
        db.close()
