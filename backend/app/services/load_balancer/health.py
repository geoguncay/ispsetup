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


def _load_internet_check_config_sync(load_balancer: LoadBalancer) -> tuple[bool, list[str], int]:
    """Resuelve la configuración de chequeo de Internet propia del balanceador (fallback a SystemSettings)."""
    from app.core.database import SessionLocal
    from app.models.system_settings import SystemSettings
    from app.services.router.internet_check import resolve_device_alert_config

    global_cfg = None
    try:
        with SessionLocal() as db:
            global_cfg = db.query(SystemSettings).first()
    except Exception:
        global_cfg = None

    resolved = resolve_device_alert_config(load_balancer, kind="load_balancer", global_cfg=global_cfg)
    return (
        bool(resolved["internet_check_enabled"]),
        list(resolved["internet_check_targets"]),
        int(resolved["internet_check_interval_seconds"]),
    )


async def _evaluate_lb_alert_safe(
    lb_id,
    old_status: str | None,
    new_status: str,
    now: datetime,
    cache,
    wans_down: list[str] | None = None,
    detail: str | None = None,
) -> None:
    if old_status is None and new_status != "online":
        return
    try:
        from app.core.database import SessionLocal
        from app.services.notifications.alert_engine import evaluate_device_alert

        with SessionLocal() as db:
            row = db.get(LoadBalancer, lb_id)
            if not row:
                return
            await evaluate_device_alert(
                db=db,
                kind="load_balancer",
                device=row,
                old_status=old_status,
                new_status=new_status,
                now=now,
                cache=cache,
                wans_down=wans_down,
                detail=detail,
            )
    except Exception as exc:
        logger.debug("No se pudo evaluar alerta Telegram para balanceador %s: %s", lb_id, exc)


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
    old_cached: LoadBalancerStatus | None = None
    previous = await cache.get(cache_key)
    if previous:
        try:
            old_cached = LoadBalancerStatus.model_validate_json(previous)
            was_online = old_cached.status in ("online", "degraded", "no_internet")
            has_previous = True
        except Exception:
            old_cached = None
            was_online = False
    old_status = old_cached.status if old_cached else None
    attempts = HEALTH_FAILURE_ATTEMPTS if was_online else 1

    ros_version = None
    uptime = None
    fresh_fingerprint = None
    internet_ok: bool | None = old_cached.internet_ok if old_cached else None
    wans_down: list[str] = list(old_cached.wans_down) if old_cached else []
    internet_checked_at: datetime | None = old_cached.internet_checked_at if old_cached else None
    internet_detail: str | None = None
    new_status_val = "offline"
    error_msg: str | None = None

    from app.services.router.internet_check import check_device_internet
    from app.services.router.network_fingerprint import (
        read_network_fingerprint,
        save_device_fingerprint,
        should_refresh_fingerprint,
    )
    wants_fingerprint = should_refresh_fingerprint(load_balancer, max_age_minutes=30)

    inet_enabled, inet_targets, inet_interval = await asyncio.to_thread(_load_internet_check_config_sync, load_balancer)
    ping_due = False
    if inet_enabled:
        if old_status in ("no_internet", "degraded") or internet_checked_at is None:
            ping_due = True
        else:
            prev_ts = internet_checked_at if internet_checked_at.tzinfo else internet_checked_at.replace(tzinfo=timezone.utc)
            ping_due = (now - prev_ts).total_seconds() >= inet_interval

    inet_check_result = None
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
                if inet_enabled:
                    try:
                        inet_check_result = check_device_internet(
                            api,
                            wan_links=load_balancer.wan_links,
                            targets=inet_targets,
                            allow_ping_fallback=ping_due,
                        )
                    except Exception as inet_exc:
                        logger.debug(f"No se pudo comprobar salida a Internet en {load_balancer.name}: {inet_exc}")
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

    # ── Evaluar estado de WANs y salida a Internet ───────────────────────────
    if new_status_val == "online":
        fail_key = f"lb:inet_fail:{load_balancer.id}"
        if inet_check_result and inet_check_result.checked:
            internet_checked_at = now
            wans_down = list(inet_check_result.wans_down)
            if inet_check_result.internet_ok is False:
                # Netwatch ya aplicó su propio intervalo/confirmación en RouterOS; ping usa 2 fallos.
                confirmed = inet_check_result.source == "netwatch"
                if not confirmed:
                    raw_fails = await cache.get(fail_key)
                    try:
                        fail_count = int(raw_fails) + 1 if raw_fails else 1
                    except (TypeError, ValueError):
                        fail_count = 1
                    await cache.setex(fail_key, 300, str(fail_count))
                    confirmed = fail_count >= HEALTH_FAILURE_ATTEMPTS
                internet_detail = inet_check_result.detail
                if confirmed or old_status == "no_internet":
                    internet_ok = False
                    new_status_val = "no_internet"
                    error_msg = inet_check_result.detail
            elif wans_down:
                internet_ok = True
                new_status_val = "degraded"
                internet_detail = inet_check_result.detail
                error_msg = inet_check_result.detail
                if hasattr(cache, "delete"):
                    await cache.delete(fail_key)
            else:
                internet_ok = True
                wans_down = []
                if hasattr(cache, "delete"):
                    await cache.delete(fail_key)
        elif old_status in ("no_internet", "degraded") and not ping_due:
            new_status_val = old_status
            error_msg = old_cached.error if old_cached else None

    if new_status_val in ("online", "degraded", "no_internet") and fresh_fingerprint:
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
    if new_status_val in ("offline", "tunnel_down") and load_balancer.zerotier_node_id:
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
    api_reachable = new_status_val in ("online", "degraded", "no_internet")
    if has_previous and was_online != api_reachable:
        try:
            from app.services.audit_service import AuditAction, log_connectivity_change

            await asyncio.to_thread(
                log_connectivity_change,
                str(load_balancer.id),
                load_balancer.name,
                AuditAction.LOAD_BALANCER_ONLINE if api_reachable else AuditAction.LOAD_BALANCER_OFFLINE,
                None if api_reachable else new_status_val,
                error=error_msg,
                ip=load_balancer.ip,
                ros_version=ros_version,
                uptime=uptime,
                zerotier_online=zerotier_online,
                entity_type="LoadBalancer",
            )
        except Exception as exc:
            logger.error(f"Error al registrar cambio de conectividad de {load_balancer.name}: {exc}")

    # WAN que caen o vuelven, con su nombre. Solo si el equipo ya estaba en línea y responde:
    # al volver a línea, las WAN caídas se consideran nuevas y no generan ruido.
    if has_previous and was_online and api_reachable:
        previous_wans = set(old_cached.wans_down) if old_cached else set()
        current_wans = set(wans_down)
        if previous_wans != current_wans:
            try:
                from app.services.audit_service import log_wan_transitions

                await asyncio.to_thread(
                    log_wan_transitions,
                    str(load_balancer.id),
                    load_balancer.name,
                    went_down=sorted(current_wans - previous_wans),
                    came_up=sorted(previous_wans - current_wans),
                    still_down=sorted(current_wans),
                    ip=load_balancer.ip,
                )
            except Exception as exc:
                logger.error(f"Error al registrar cambios de WAN de {load_balancer.name}: {exc}")

    status = LoadBalancerStatus(
        load_balancer_id=load_balancer.id,
        status=new_status_val,
        ip=load_balancer.ip,
        uptime=uptime if api_reachable else None,
        ros_version=ros_version if api_reachable else None,
        error=error_msg,
        checked_at=now,
        zerotier_checked=zerotier_checked,
        zerotier_online=zerotier_online,
        internet_ok=internet_ok if api_reachable else False,
        wans_down=wans_down if api_reachable else [],
        internet_checked_at=internet_checked_at,
    )

    await cache.setex(cache_key, LB_STATUS_TTL, status.model_dump_json())

    # Evaluar alertas salientes (Telegram Bot)
    await _evaluate_lb_alert_safe(
        load_balancer.id,
        old_status=old_status,
        new_status=new_status_val,
        now=now,
        cache=cache,
        wans_down=wans_down if api_reachable else [],
        detail=internet_detail or error_msg,
    )
    return status


async def get_cached_load_balancer_status(load_balancer_id: str) -> LoadBalancerStatus | None:
    """Lee el estado cacheado de Redis. Devuelve None si no hay caché."""
    data = await redis_client.get(f"{LB_HEALTH_PREFIX}{load_balancer_id}")
    if data is None:
        return None
    return LoadBalancerStatus.model_validate_json(data)
