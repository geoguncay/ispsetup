"""
Servicio de health check para MikroTik.
Consulta estado en tiempo real y cachea resultado en Redis.
"""
import asyncio
import logging
from datetime import UTC, datetime
from typing import Any

from app.core.redis import (
    GATEWAY_HEALTH_PREFIX,
    HEALTH_FAILURE_ATTEMPTS,
    HEALTH_RETRY_DELAY_SECONDS,
    ROUTER_STATUS_TTL,
    redis_client,
)
from app.models.router import Router
from app.schemas.router import RouterStatus
from app.services.router.router_pool import router_pool

logger = logging.getLogger(__name__)


def _last_connectivity_online(router_id: str) -> bool | None:
    """Último estado de conectividad registrado en auditoría: True=en línea, False=caído, None=sin historial."""
    from sqlalchemy import select

    from app.core.database import SessionLocal
    from app.models.audit_log import AuditLog
    from app.services.audit_service import AuditAction

    db = SessionLocal()
    try:
        last_action = db.execute(
            select(AuditLog.action)
            .where(
                AuditLog.entity_type == "Router",
                AuditLog.entity_id == router_id,
                AuditLog.action.in_([AuditAction.GATEWAY_ONLINE, AuditAction.GATEWAY_OFFLINE]),
            )
            .order_by(AuditLog.created_at.desc())
            .limit(1)
        ).scalar()
    except Exception as exc:  # sin historial legible: se cae a la caché de Redis
        logger.warning("No se pudo leer el último evento de conectividad de %s: %s", router_id, exc)
        return None
    finally:
        db.close()
    if last_action is None:
        return None
    return last_action == AuditAction.GATEWAY_ONLINE


def _check_zerotier_tunnel_sync(node_id: str) -> bool | None:
    """
    Consulta a ZeroTier Central si el nodo vinculado a un Router está online.

    Devuelve:
      True  → el nodo reporta a ZeroTier Central (túnel operativo)
      False → el nodo no reporta (túnel caído / equipo apagado / sin enlace)
      None  → no se pudo determinar (integración deshabilitada, sin configurar,
              nodo no presente en la red o error de la API de ZeroTier)

    Abre su propia sesión de BD; es seguro llamarla desde un thread.
    """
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


def _load_internet_check_config_sync(router: Router) -> tuple[bool, list[str], int]:
    """Resuelve la configuración de chequeo de Internet propia del router (fallback a SystemSettings)."""
    from app.core.database import SessionLocal
    from app.models.system_settings import SystemSettings
    from app.services.router.internet_check import resolve_device_alert_config

    global_cfg = None
    try:
        with SessionLocal() as db:
            global_cfg = db.query(SystemSettings).first()
    except Exception:
        global_cfg = None

    resolved = resolve_device_alert_config(router, kind="router", global_cfg=global_cfg)
    return (
        bool(resolved["internet_check_enabled"]),
        list(resolved["internet_check_targets"]),
        int(resolved["internet_check_interval_seconds"]),
    )


async def _evaluate_router_alert_safe(
    router_id,
    old_status: str | None,
    new_status: str,
    now: datetime,
    cache,
    detail: str | None = None,
) -> None:
    if old_status is None and new_status != "online":
        return
    try:
        from app.core.database import SessionLocal
        from app.services.notifications.alert_engine import evaluate_device_alert

        with SessionLocal() as db:
            row = db.get(Router, router_id)
            if not row:
                return
            await evaluate_device_alert(
                db=db,
                kind="router",
                device=row,
                old_status=old_status,
                new_status=new_status,
                now=now,
                cache=cache,
                detail=detail,
            )
    except Exception as exc:
        logger.debug("No se pudo evaluar alerta Telegram para router %s: %s", router_id, exc)


async def check_router_health(router: Router, cache=None) -> RouterStatus:
    """
    Conecta al router, obtiene versión ROS e interfaces, cachea en Redis.
    No lanza excepciones — siempre devuelve un RouterStatus.

    Si el router no responde y tiene un nodo ZeroTier vinculado, se cruza el
    estado con ZeroTier Central para distinguir "túnel caído" de "RouterOS caído".
    """
    # Los workers corren cada ciclo en un event loop nuevo (asyncio.run): deben pasar un cliente
    # propio, porque el global queda atado al primer loop y falla con "Event loop is closed".
    cache = cache if cache is not None else redis_client
    now = datetime.now(UTC)
    cache_key = f"{GATEWAY_HEALTH_PREFIX}{router.id}"

    # Si estaba en línea, un fallo se confirma con un segundo intento antes de darlo por caído.
    old_data = await cache.get(cache_key)
    old_cached: RouterStatus | None = None
    was_online = False
    if old_data:
        try:
            old_cached = RouterStatus.model_validate_json(old_data)
            was_online = old_cached.status in ("online", "degraded", "no_internet")
        except Exception:
            old_cached = None
            was_online = False
    old_status = old_cached.status if old_cached else None
    attempts = HEALTH_FAILURE_ATTEMPTS if was_online else 1

    ros_version: str | None = None
    uptime: str | None = None
    interfaces: list[dict[str, Any]] = []
    fresh_fingerprint: dict[str, Any] | None = None
    internet_ok: bool | None = old_cached.internet_ok if old_cached else None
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
    wants_fingerprint = should_refresh_fingerprint(router, max_age_minutes=30)

    inet_enabled, inet_targets, inet_interval = await asyncio.to_thread(_load_internet_check_config_sync, router)
    inet_due = False
    if inet_enabled:
        if old_status == "no_internet" or internet_checked_at is None:
            inet_due = True
        else:
            prev_ts = internet_checked_at if internet_checked_at.tzinfo else internet_checked_at.replace(tzinfo=UTC)
            inet_due = (now - prev_ts).total_seconds() >= inet_interval

    inet_check_result = None
    for attempt in range(1, attempts + 1):
        try:
            with router_pool.connect_to(router, bypass_breaker=True) as api:
                sys_resource = list(api("/system/resource/print"))
                if sys_resource:
                    resource = sys_resource[0]
                    ros_version = resource.get("version")
                    uptime = resource.get("uptime")

                iface_list = list(api("/interface/print"))
                interfaces = [
                    {
                        "name": iface.get("name"),
                        "type": iface.get("type"),
                        "running": iface.get("running") == "true" or iface.get("running") is True,
                        "disabled": iface.get("disabled") == "true" or iface.get("disabled") is True,
                        "rx_byte": iface.get("rx-byte"),
                        "tx_byte": iface.get("tx-byte"),
                    }
                    for iface in iface_list[:20]
                ]
                if wants_fingerprint and hasattr(api, "path"):
                    try:
                        fresh_fingerprint = read_network_fingerprint(router, api=api)
                    except Exception as fp_exc:
                        logger.debug(f"No se pudo leer huella de red de {router.name}: {fp_exc}")
                if inet_due:
                    try:
                        inet_check_result = check_device_internet(api, targets=inet_targets, allow_ping_fallback=True)
                    except Exception as inet_exc:
                        logger.debug(f"No se pudo comprobar salida a Internet en {router.name}: {inet_exc}")
            new_status_val = "online"
            error_msg = None
            break
        except Exception as e:
            # RouterConnectionError u otro error de librouteros (conexión caída a mitad de un comando).
            logger.warning(f"Router {router.name} sin respuesta (intento {attempt}/{attempts}): {e}")
            new_status_val = "offline"
            error_msg = str(e)
            ros_version = None
            uptime = None
            interfaces = []
            if attempt < attempts:
                await asyncio.sleep(HEALTH_RETRY_DELAY_SECONDS)

    # ── Evaluar salida real a Internet (con histéresis de 2 fallos seguidos) ──
    if new_status_val == "online":
        fail_key = f"router:inet_fail:{router.id}"
        if inet_check_result and inet_check_result.checked:
            internet_checked_at = now
            if inet_check_result.internet_ok is False:
                raw_fails = await cache.get(fail_key)
                try:
                    fail_count = int(raw_fails) + 1 if raw_fails else 1
                except (TypeError, ValueError):
                    fail_count = 1
                await cache.setex(fail_key, 300, str(fail_count))
                internet_detail = inet_check_result.detail
                if fail_count >= HEALTH_FAILURE_ATTEMPTS:
                    internet_ok = False
                    new_status_val = "no_internet"
                    error_msg = inet_check_result.detail
                else:
                    # Primer fallo: conservar estado anterior hasta confirmar en el siguiente ciclo
                    if old_status == "no_internet":
                        internet_ok = False
                        new_status_val = "no_internet"
                        error_msg = inet_check_result.detail
            elif inet_check_result.internet_ok is True:
                internet_ok = True
                if hasattr(cache, "delete"):
                    await cache.delete(fail_key)
        elif old_status == "no_internet" and not inet_due:
            internet_ok = False
            new_status_val = "no_internet"
            error_msg = old_cached.error if old_cached else None

    # Persistir huella de red si se recolectó (máx. cada 30 min, en sesión propia)
    if new_status_val in ("online", "no_internet") and fresh_fingerprint:
        def _persist_fp():
            from app.core.database import SessionLocal
            with SessionLocal() as db:
                row = db.get(Router, router.id)
                if row:
                    save_device_fingerprint(db, row, fresh_fingerprint)

        try:
            await asyncio.to_thread(_persist_fp)
        except Exception as exc:
            logger.debug(f"No se pudo guardar huella de red de {router.name}: {exc}")

    # ── Cruce con ZeroTier: túnel caído vs. RouterOS caído ──────────────────
    zerotier_checked = False
    zerotier_online: bool | None = None
    if new_status_val in ("offline", "tunnel_down") and router.zerotier_node_id:
        zerotier_online = await asyncio.to_thread(
            _check_zerotier_tunnel_sync, router.zerotier_node_id
        )
        zerotier_checked = zerotier_online is not None
        if zerotier_online is False:
            new_status_val = "tunnel_down"
            error_msg = (
                "Túnel ZeroTier caído: el nodo no reporta a ZeroTier Central. "
                "RouterOS podría seguir operativo — revisa enlace/energía del sitio. "
                f"(Detalle API: {error_msg})"
            )
        elif zerotier_online is True:
            error_msg = (
                "RouterOS no responde por la API pese a que el túnel ZeroTier está operativo. "
                f"(Detalle API: {error_msg})"
            )

    # ── Detectar cambio de conectividad y registrar en audit log ────────────
    # Se compara el booleano "en línea" (no el string) para que las
    # transiciones offline ↔ tunnel_down no generen ruido en la auditoría.
    # El estado previo sale del último evento de auditoría (fuente de verdad): si la caché de
    # Redis expiró, una caída ya registrada se cierra igualmente al volver el router.
    is_online = new_status_val in ("online", "degraded", "no_internet")
    previous_online = await asyncio.to_thread(_last_connectivity_online, str(router.id))
    if previous_online is None and old_data:
        previous_online = was_online
    if previous_online is not None:
        try:
            if previous_online != is_online:
                from app.services.audit_service import AuditAction, log_connectivity_change
                action = AuditAction.GATEWAY_ONLINE if is_online else AuditAction.GATEWAY_OFFLINE
                reason = new_status_val if not is_online else None
                await asyncio.to_thread(
                    log_connectivity_change,
                    str(router.id),
                    router.name,
                    action,
                    reason,
                    error=error_msg,
                    ip=router.ip,
                    ros_version=ros_version,
                    uptime=uptime,
                    zerotier_online=zerotier_online,
                )
                logger.info(
                    f"Connectivity change logged: {router.name} "
                    f"{'online' if previous_online else 'offline'} → {new_status_val}"
                )

                # ── Al recuperar conexión, procesar la cola de sync pendiente ──
                if is_online:
                    await asyncio.to_thread(_process_sync_queue_for_router, router)

        except Exception as exc:
            logger.error(f"Error al registrar cambio de conectividad para {router.name}: {exc}")

    api_reachable = new_status_val in ("online", "degraded", "no_internet")
    status = RouterStatus(
        router_id=router.id,
        status=new_status_val,
        ip=router.ip,
        uptime=uptime if api_reachable else None,
        ros_version=ros_version if api_reachable else None,
        interfaces=interfaces if api_reachable else [],
        error=error_msg,
        checked_at=now,
        zerotier_checked=zerotier_checked,
        zerotier_online=zerotier_online,
        internet_ok=internet_ok if api_reachable else False,
        internet_checked_at=internet_checked_at,
    )

    # Cachear en Redis
    await cache.setex(
        cache_key,
        ROUTER_STATUS_TTL,
        status.model_dump_json(),
    )

    # Evaluar alertas salientes (Telegram Bot) con correlación topológica
    await _evaluate_router_alert_safe(
        router.id,
        old_status=old_status,
        new_status=new_status_val,
        now=now,
        cache=cache,
        detail=internet_detail or error_msg,
    )

    return status


async def get_cached_router_status(router_id: str) -> RouterStatus | None:
    """Lee el estado cacheado de Redis. Devuelve None si no hay caché."""
    data = await redis_client.get(f"{GATEWAY_HEALTH_PREFIX}{router_id}")
    if data is None:
        return None
    return RouterStatus.model_validate_json(data)


def _process_sync_queue_for_router(router: Router) -> None:
    """
    Lanzado en un thread cuando el router pasa de offline → online.
    Abre su propia sesión de BD para no interferir con el contexto async.
    """
    try:
        from app.core.database import SessionLocal
        from app.services.router.sync_queue import process_pending_queue
        with SessionLocal() as db:
            result = process_pending_queue(router, db)
            if result["total"] > 0:
                logger.info(
                    f"[SyncQueue auto] {router.name}: "
                    f"{result['processed']} procesados, {result['failed']} fallidos de {result['total']}"
                )
    except Exception as exc:
        logger.error(f"[SyncQueue auto] Error procesando cola para {router.name}: {exc}")
