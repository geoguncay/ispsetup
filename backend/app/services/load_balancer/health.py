"""
Servicio de health check para balanceadores de carga MikroTik.
Mismo patrón que app.services.router.health, pero sin el fetch de interfaces
(esa parte ya la cubre el sondeo de app.workers.lb_traffic cada 5s).
"""
import asyncio
import logging
from datetime import datetime, timezone

from app.core.redis import (
    HEALTH_FAILURE_ATTEMPTS,
    HEALTH_RETRY_DELAY_SECONDS,
    LB_HEALTH_PREFIX,
    LB_STATUS_TTL,
    redis_client,
)
from app.models.load_balancer import LoadBalancer
from app.schemas.load_balancer import LoadBalancerStatus
from app.services.router.router_pool import RouterConnectionError, router_pool

logger = logging.getLogger(__name__)


def _check_zerotier_tunnel_sync(node_id: str) -> bool | None:
    """Igual que router.health._check_zerotier_tunnel_sync — ver ese módulo para el detalle."""
    from app.core.database import SessionLocal
    from app.models.system_settings import SystemSettings
    from app.services.zerotier.zerotier_service import ZeroTierError, get_member

    with SessionLocal() as db:
        cfg = db.query(SystemSettings).first()
        if not cfg or not cfg.zt_enabled or not cfg.zt_network_id or not cfg.zt_api_token_encrypted:
            return None
        try:
            member = get_member(cfg, node_id)
        except ZeroTierError as exc:
            logger.warning(f"No se pudo consultar el nodo ZeroTier {node_id}: {exc}")
            return None

    if member is None:
        return None
    return member.online


async def check_load_balancer_health(load_balancer: LoadBalancer, cache=None) -> LoadBalancerStatus:
    """
    Conecta al balanceador, obtiene versión RouterOS y uptime, cachea en Redis.
    No lanza excepciones — siempre devuelve un LoadBalancerStatus.
    """
    now = datetime.now(timezone.utc)
    cache_key = f"{LB_HEALTH_PREFIX}{load_balancer.id}"

    cache = cache if cache is not None else redis_client
    # Si estaba en línea, un fallo se confirma con un segundo intento antes de darlo por caído.
    was_online = False
    has_previous = False
    previous = await cache.get(cache_key)
    if previous:
        try:
            was_online = LoadBalancerStatus.model_validate_json(previous).status == "online"
            has_previous = True
        except Exception:
            was_online = False
    attempts = HEALTH_FAILURE_ATTEMPTS if was_online else 1

    ros_version = None
    uptime = None
    fresh_fingerprint = None
    new_status_val = "offline"
    error_msg: str | None = None

    from app.services.router.network_fingerprint import (
        read_network_fingerprint,
        save_device_fingerprint,
        should_refresh_fingerprint,
    )
    wants_fingerprint = should_refresh_fingerprint(load_balancer, max_age_minutes=30)

    for attempt in range(1, attempts + 1):
        try:
            with router_pool.connect_to(load_balancer, bypass_breaker=True) as api:
                sys_resource = list(api("/system/resource/print"))
                ros_version = sys_resource[0].get("version") if sys_resource else None
                uptime = sys_resource[0].get("uptime") if sys_resource else None
                if wants_fingerprint and hasattr(api, "path"):
                    try:
                        fresh_fingerprint = read_network_fingerprint(load_balancer, api=api)
                    except Exception as fp_exc:
                        logger.debug(f"No se pudo leer huella de red de {load_balancer.name}: {fp_exc}")
            new_status_val = "online"
            error_msg = None
            break
        except Exception as e:
            logger.warning(f"Balanceador {load_balancer.name} sin respuesta (intento {attempt}/{attempts}): {e}")
            new_status_val = "offline"
            error_msg = str(e)
            ros_version = None
            uptime = None
            if attempt < attempts:
                await asyncio.sleep(HEALTH_RETRY_DELAY_SECONDS)

    if new_status_val == "online" and fresh_fingerprint:
        def _persist_fp():
            from app.core.database import SessionLocal
            with SessionLocal() as db:
                row = db.get(LoadBalancer, load_balancer.id)
                if row:
                    save_device_fingerprint(db, row, fresh_fingerprint)

        try:
            await asyncio.to_thread(_persist_fp)
        except Exception as exc:
            logger.debug(f"No se pudo guardar huella de red de {load_balancer.name}: {exc}")

    zerotier_checked = False
    zerotier_online: bool | None = None
    if new_status_val != "online" and load_balancer.zerotier_node_id:
        zerotier_online = await asyncio.to_thread(
            _check_zerotier_tunnel_sync, load_balancer.zerotier_node_id
        )
        zerotier_checked = zerotier_online is not None
        if zerotier_online is False:
            new_status_val = "tunnel_down"
            error_msg = (
                "Túnel ZeroTier caído: el nodo no reporta a ZeroTier Central. "
                f"(Detalle API: {error_msg})"
            )
        elif zerotier_online is True:
            error_msg = (
                "RouterOS no responde por la API pese a que el túnel ZeroTier está operativo. "
                f"(Detalle API: {error_msg})"
            )

    # Cambio de conectividad (en línea ↔ caído) → evento de auditoría con su contexto.
    # offline ↔ tunnel_down no genera ruido: se compara solo "en línea" o no.
    if has_previous and was_online != (new_status_val == "online"):
        try:
            from app.services.audit_service import AuditAction, log_connectivity_change

            is_online = new_status_val == "online"
            await asyncio.to_thread(
                log_connectivity_change,
                str(load_balancer.id),
                load_balancer.name,
                AuditAction.LOAD_BALANCER_ONLINE if is_online else AuditAction.LOAD_BALANCER_OFFLINE,
                None if is_online else new_status_val,
                error=error_msg,
                ip=load_balancer.ip,
                ros_version=ros_version,
                uptime=uptime,
                zerotier_online=zerotier_online,
                entity_type="LoadBalancer",
            )
        except Exception as exc:
            logger.error(f"Error al registrar cambio de conectividad de {load_balancer.name}: {exc}")

    status = LoadBalancerStatus(
        load_balancer_id=load_balancer.id,
        status=new_status_val,
        ip=load_balancer.ip,
        uptime=uptime if new_status_val == "online" else None,
        ros_version=ros_version if new_status_val == "online" else None,
        error=error_msg,
        checked_at=now,
        zerotier_checked=zerotier_checked,
        zerotier_online=zerotier_online,
    )

    await cache.setex(cache_key, LB_STATUS_TTL, status.model_dump_json())
    return status


async def get_cached_load_balancer_status(load_balancer_id: str) -> LoadBalancerStatus | None:
    """Lee el estado cacheado de Redis. Devuelve None si no hay caché."""
    data = await redis_client.get(f"{LB_HEALTH_PREFIX}{load_balancer_id}")
    if data is None:
        return None
    return LoadBalancerStatus.model_validate_json(data)
