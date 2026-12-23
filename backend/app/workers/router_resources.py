"""Tarea Celery: muestreo por minuto de los recursos de cada router y balanceador activo."""
import asyncio
import logging
import uuid
from datetime import UTC, datetime
from typing import Any

from app.core import database
from app.models.load_balancer import LoadBalancer
from app.models.load_balancer_resource_sample import LoadBalancerResourceSample
from app.models.router import Router
from app.models.router_resource_sample import RouterResourceSample
from app.models.system_settings import SystemSettings
from app.services.router import resources
from app.workers.celery_app import celery_app
from app.workers.locks import single_instance

logger = logging.getLogger(__name__)

SAMPLE_TIMEOUT_SECONDS = 20


@celery_app.task(name="app.workers.router_resources.sample_router_resources")
@single_instance("app.workers.router_resources.sample_router_resources")
def sample_router_resources():
    """Lee CPU, memoria, disco, temperatura y sesiones/leases de cada router y balanceador activo."""
    db = database.SessionLocal()
    now = datetime.now(UTC).replace(second=0, microsecond=0)
    try:
        routers = db.query(Router).filter(Router.active == True).all()  # noqa: E712
        cfg = db.query(SystemSettings).first()
        lbs_enabled = cfg is None or cfg.devices_load_balancers_enabled
        load_balancers = (
            db.query(LoadBalancer).filter(LoadBalancer.active == True).all()  # noqa: E712
            if lbs_enabled else []
        )
        if not routers and not load_balancers:
            return

        devices = [*routers, *load_balancers]

        async def gather():
            loop = asyncio.get_running_loop()
            return await asyncio.gather(
                *[asyncio.wait_for(loop.run_in_executor(None, resources.collect, d), SAMPLE_TIMEOUT_SECONDS) for d in devices],
                return_exceptions=True,
            )

        results = asyncio.run(gather())
        saved_routers = 0
        for router, result in zip(routers, results[:len(routers)], strict=False):
            if isinstance(result, Exception) or not result:
                continue
            db.merge(RouterResourceSample(router_id=router.id, timestamp=now, **result))
            saved_routers += 1

        saved_lbs = 0
        for lb, result in zip(load_balancers, results[len(routers):], strict=False):
            if isinstance(result, Exception) or not result:
                continue
            db.merge(LoadBalancerResourceSample(load_balancer_id=lb.id, timestamp=now, **result))
            saved_lbs += 1

        db.commit()
        logger.info(
            "Recursos: %s/%s routers y %s/%s balanceadores muestreados",
            saved_routers, len(routers), saved_lbs, len(load_balancers),
        )

        if now.minute == 0:  # una vez por hora basta
            resources.purge_old(db, now)
    except Exception as exc:
        logger.error("Error en sample_router_resources: %s", exc, exc_info=True)
        db.rollback()
    finally:
        db.close()


@celery_app.task(name="app.workers.router_resources.sample_single_device_resources")
def sample_single_device_resources(kind: str, device_id: str) -> None:
    """Muestreo inmediato de recursos y latencia al crear o editar un router o balanceador."""
    db = database.SessionLocal()
    now = datetime.now(UTC).replace(microsecond=0)  # muestreo bajo demanda: marca exacta
    try:
        uid = uuid.UUID(str(device_id))
        if kind == "load_balancer":
            device = db.get(LoadBalancer, uid)
            if not device or not device.active:
                return
            result = resources.collect(device)
            if result:
                db.merge(LoadBalancerResourceSample(load_balancer_id=device.id, timestamp=now, **result))
                db.commit()
        else:
            device = db.get(Router, uid)
            if not device or not device.active:
                return
            result = resources.collect(device)
            if result:
                db.merge(RouterResourceSample(router_id=device.id, timestamp=now, **result))
                db.commit()
    except Exception as exc:
        logger.debug("Error en sample_single_device_resources (%s/%s): %s", kind, device_id, exc)
        db.rollback()
    finally:
        db.close()


def enqueue_device_resource_sample(kind: str, device_id: Any) -> None:
    """Encola un muestreo inmediato sin bloquear ni fallar si el broker no está disponible."""
    try:
        sample_single_device_resources.apply_async(args=[kind, str(device_id)])
    except Exception as exc:
        logger.debug("No se pudo encolar muestreo inmediato de %s %s: %s", kind, device_id, exc)
