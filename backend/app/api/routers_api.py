"""
Endpoints CRUD de routers.
"""
import uuid

from fastapi import APIRouter, HTTPException, Query, status

from app.core.deps import AdminOnly, AdminOrTechnician, CurrentUser, DBSession
from app.core.security import decrypt_secret, encrypt_secret
from app.models.audit_log import AuditLog
from app.models.client import Client
from app.models.pppoe_profile import PPPoEProfile
from app.models.pppoe_secret import PPPoESecret
from app.models.router import Router
from app.models.router_sync_queue import RouterSyncQueue
from app.models.site import Site
from app.models.static_ip import StaticIP
from app.models.traffic_sample import TrafficSample
from app.schemas.pppoe import PPPoEProfileRead, PPPoESessionActive
from app.schemas.router import (
    DeviceNetworkIdentityUpdate,
    RouterCreate,
    RouterRead,
    RouterSettingsUpdate,
    RouterStatus,
    RouterTestPayload,
    RouterTestResult,
    RouterUpdate,
    RouterUplinkUpdate,
    SecurityMode,
    SpeedControlType,
    TrafficAccounting,
)
from app.services.audit_service import AuditAction, audit_detail, log_event
from app.services.router import diagnostics
from app.services.router.address_list import fetch_clients_from_address_list
from app.services.router.health import check_router_health, get_cached_router_status
from app.services.router.network_fingerprint import (
    devices_share_physical_identity,
    lan_candidates_from_fingerprint,
    read_network_fingerprint,
    save_device_fingerprint,
)
from app.services.router.pppoe import (
    disconnect_pppoe_session,
    fetch_active_pppoe_sessions,
    sync_pppoe_profiles_from_router,
)
from app.services.router.queue import (
    fetch_queues,
    get_parent_queue_limit,
    update_parent_queue_limit,
)
from app.services.router.router_configuration import (
    RouterConfigurationError,
    apply_router_configuration,
    cleanup_router_configuration,
)
from app.services.router.router_pool import RouterConnectionError, router_pool

router = APIRouter(prefix="/routers", tags=["routers"])


def _enrich_with_status(r: Router, cached: RouterStatus | None) -> dict:
    """Combina datos del modelo con el estado cacheado de Redis."""
    data = RouterRead.model_validate(r).model_dump()
    data["site_id"] = r.site_id
    data["site_name"] = r.site_name
    if cached:
        data["status"] = cached.status
        data["uptime"] = cached.uptime
        data["ros_version"] = cached.ros_version
        data["zerotier_online"] = cached.zerotier_online
        data["internet_ok"] = cached.internet_ok
        data["internet_checked_at"] = cached.internet_checked_at
    else:
        data["status"] = "unknown"
    return data


@router.get("", response_model=list[RouterRead])
async def list_routers(db: DBSession, _: CurrentUser, include_inactive: bool = False) -> list:
    query = db.query(Router)
    if not include_inactive:
        query = query.filter(Router.active == True)
    routers = query.order_by(Router.name).all()
    result = []
    for r in routers:
        cached = await get_cached_router_status(str(r.id))
        result.append(_enrich_with_status(r, cached))
    return result


@router.post("", response_model=RouterRead, status_code=status.HTTP_201_CREATED)
def create_router(payload: RouterCreate, db: DBSession, current_user: AdminOnly) -> Router:
    # Manejar creación o asignación de Sitio
    site_id = payload.site_id
    if payload.new_site_name and payload.new_site_name.strip():
        new_site_name = payload.new_site_name.strip()
        existing_site = db.query(Site).filter(Site.name == new_site_name).first()
        if existing_site:
            site_id = existing_site.id
        else:
            new_site = Site(name=new_site_name)
            db.add(new_site)
            db.flush()
            site_id = new_site.id

    r = Router(
        name=payload.name,
        ip=payload.ip,
        api_port=payload.api_port,
        api_username=payload.api_username,
        password_enc=encrypt_secret(payload.password_api),
        api_timeout=payload.api_timeout,
        api_attempts=payload.api_attempts,
        api_ssl=payload.api_ssl,
        api_debug=payload.api_debug,
        active=payload.active,
        hw_model=payload.hw_model,
        notes=payload.notes,
        latitude=payload.latitude,
        longitude=payload.longitude,
        traffic_monitoring=payload.traffic_monitoring,
        speed_control=payload.speed_control,
        sync_logs=payload.sync_logs,
        alert_notifications=payload.alert_notifications,
        security_mode=payload.security_mode,
        traffic_accounting=payload.traffic_accounting,
        speed_control_type=payload.speed_control_type,
        settings_configured=False,
        resource_config=None,
        parent_queue=None,
        address_list=None,
        suspend_list=None,
        config_mode="system",
        bandwidth_up=payload.bandwidth_up or 0,
        bandwidth_down=payload.bandwidth_down or 0,
        default_wan_interface=(payload.default_wan_interface or "").strip() or None,
        ping_target=(payload.ping_target or "").strip() or None,
        site_id=site_id,
        zerotier_node_id=payload.zerotier_node_id,
        access_type=payload.access_type or ("zerotier" if payload.zerotier_node_id else None),
        lan_ip=payload.lan_ip,
    )
    db.add(r)
    db.commit()
    db.refresh(r)

    log_event(
        db, AuditAction.CREATE_GATEWAY,
        entity_type="Router", entity_id=str(r.id), entity_name=r.name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Router creado", ip=r.ip, api_port=r.api_port, site=r.site_name),
    )

    from app.workers.router_resources import enqueue_device_resource_sample
    enqueue_device_resource_sample("router", r.id)

    return r


@router.post("/test-connection", response_model=RouterTestResult)
def test_unsaved_router_connection(
    payload: RouterTestPayload,
    db: DBSession,
    current_user: AdminOnly,
) -> RouterTestResult:
    """
    Prueba la conexión al router usando datos del formulario (antes de guardar o al editar).
    """
    password = payload.password_api
    if not password:
        if payload.router_id:
            r = db.get(Router, payload.router_id)
            if not r:
                raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Router no encontrado")
            try:
                password = decrypt_secret(r.password_enc)
            except Exception as e:
                return RouterTestResult(
                    success=False,
                    message="Error al descifrar la contraseña guardada en la base de datos",
                    error=str(e),
                )
        else:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Se requiere la contraseña para probar la conexión de un nuevo router",
            )

    temp_router = Router(
        name=f"Test-{payload.ip}",
        ip=payload.ip,
        api_port=payload.api_port,
        api_username=payload.api_username,
        password_enc=encrypt_secret(password),
        api_timeout=payload.api_timeout,
        api_attempts=payload.api_attempts,
        api_ssl=payload.api_ssl,
    )

    try:
        fp = None
        interfaces: list[dict] = []
        with router_pool.connect_to(temp_router, bypass_breaker=True) as api_conn:
            sys_res = list(api_conn("/system/resource/print"))
            ros_version = sys_res[0].get("version") if sys_res else None
            uptime = sys_res[0].get("uptime") if sys_res else None
            try:
                fp = read_network_fingerprint(temp_router, api=api_conn)
            except Exception:
                fp = None
            try:
                interfaces = diagnostics.list_interfaces(api_conn)
            except Exception:  # la prueba de conexión sigue siendo válida sin la lista de interfaces
                interfaces = []

        result = RouterTestResult(
            success=True,
            message=f"Conexión exitosa a {payload.ip}:{payload.api_port}",
            ros_version=ros_version,
            uptime=uptime,
            ros_identity=fp.get("ros_identity") if fp else None,
            management_interface=fp.get("management_interface") if fp else None,
            detected_access_type=fp.get("detected_access_type") if fp else None,
            lan_candidates=lan_candidates_from_fingerprint(fp),
            interfaces=interfaces,
        )
        log_event(
            db, AuditAction.TEST_GATEWAY_CONNECTION,
            entity_type="Router", entity_id=payload.router_id or payload.ip,
            entity_name=temp_router.name,
            user_id=current_user.id, user_name=current_user.name,
            detail=audit_detail("Prueba de conexión exitosa", ip=payload.ip, api_port=payload.api_port, success=True, ros_version=ros_version),
        )
        return result
    except RouterConnectionError as e:
        result = RouterTestResult(
            success=False,
            message=f"No se pudo conectar a {payload.ip}:{payload.api_port}",
            error=str(e),
        )
        log_event(
            db, AuditAction.TEST_GATEWAY_CONNECTION,
            entity_type="Router", entity_id=payload.router_id or payload.ip,
            entity_name=temp_router.name,
            user_id=current_user.id, user_name=current_user.name,
            detail=audit_detail("Prueba de conexión fallida", ip=payload.ip, api_port=payload.api_port, success=False, error=str(e)),
        )
        return result


@router.get("/operation-profiles", response_model=dict)
def list_operation_profiles(_: CurrentUser) -> dict:
    """Perfiles de operación predefinidos (seguridad + tráfico + velocidad)."""
    from dataclasses import asdict

    from app.services.router.operation_profiles import PROFILES
    return {"profiles": [asdict(p) for p in PROFILES]}


@router.get("/settings-compatibility", response_model=dict)
def check_settings_compatibility(
    security_mode: SecurityMode,
    traffic_accounting: TrafficAccounting,
    speed_control_type: SpeedControlType,
    _: CurrentUser,
) -> dict:
    """Evalúa una combinación de modos: errores que la bloquean y advertencias."""
    from app.services.router.operation_profiles import check_compatibility
    return check_compatibility(security_mode, traffic_accounting, speed_control_type)


@router.get("/{router_id}", response_model=RouterRead)
async def get_router(router_id: uuid.UUID, db: DBSession, _: CurrentUser) -> dict:
    r = db.get(Router, router_id)
    if not r or not r.active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Router no encontrado")
    cached = await get_cached_router_status(str(r.id))
    return _enrich_with_status(r, cached)


@router.get("/{router_id}/connection-events")
def list_router_connection_events(
    router_id: uuid.UUID,
    db: DBSession,
    _: CurrentUser,
    limit: int = Query(100, ge=1, le=500),
) -> list[dict]:
    """Historial de conexión y desconexión del router (más recientes primero). Visible para cualquier usuario."""
    r = db.get(Router, router_id)
    if not r:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Router no encontrado")
    rows = (
        db.query(AuditLog)
        .filter(
            AuditLog.entity_type == "Router",
            AuditLog.entity_id == str(router_id),
            AuditLog.action.in_([AuditAction.GATEWAY_ONLINE, AuditAction.GATEWAY_OFFLINE]),
        )
        .order_by(AuditLog.created_at.desc())
        .limit(limit)
        .all()
    )
    return [
        {"id": str(row.id), "action": row.action, "detail": row.detail or {}, "created_at": row.created_at.isoformat()}
        for row in rows
    ]


@router.put("/{router_id}", response_model=RouterRead)
def update_router(
    router_id: uuid.UUID, payload: RouterUpdate, db: DBSession, current_user: AdminOnly
) -> Router:
    r = db.get(Router, router_id)
    if not r:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Router no encontrado")

    # Guardar el nombre anterior de la cola padre antes de actualizar
    old_parent_queue = r.parent_queue

    update_data = payload.model_dump(exclude_unset=True)
    if "password_api" in update_data:
        update_data["password_enc"] = encrypt_secret(update_data.pop("password_api"))

    # Manejar creación o asignación de Sitio
    if "new_site_name" in update_data and update_data["new_site_name"] and update_data["new_site_name"].strip():
        new_site_name = update_data.pop("new_site_name").strip()
        existing_site = db.query(Site).filter(Site.name == new_site_name).first()
        if existing_site:
            r.site_id = existing_site.id
        else:
            new_site = Site(name=new_site_name)
            db.add(new_site)
            db.flush()
            r.site_id = new_site.id
        # Remover site_id si también viene en el dict para evitar sobreescribir
        update_data.pop("site_id", None)
    elif "site_id" in update_data:
        r.site_id = update_data.pop("site_id")

    if "default_wan_interface" in update_data:
        update_data["default_wan_interface"] = (update_data["default_wan_interface"] or "").strip() or None
    if "ping_target" in update_data:
        cleaned_ping = (update_data["ping_target"] or "").strip() or None
        update_data["ping_target"] = cleaned_ping
        if cleaned_ping and isinstance(r.alert_config, dict) and isinstance(r.alert_config.get("internet_check_targets"), list):
            others = [t for t in r.alert_config["internet_check_targets"] if t != cleaned_ping]
            r.alert_config = {**r.alert_config, "internet_check_targets": [cleaned_ping, *others][:5]}

    for field, value in update_data.items():
        setattr(r, field, value)

    # Saneamiento manual si cambian nombres
    if "name" in update_data and (not r.parent_queue or not r.address_list):
        clean_name = r.name.strip().lower().replace(" ", "_")
        import re
        clean_name = re.sub(r'[^a-z0-9_-]', '', clean_name)
        if not r.parent_queue:
            r.parent_queue = f"Clients{clean_name}"
        if not r.address_list:
            r.address_list = f"clients{clean_name}"

    router_mode = r.config_mode == 'router'
    if not router_mode:
        if "parent_queue" in update_data and r.parent_queue:
            if not r.parent_queue.startswith("isp_"):
                r.parent_queue = f"isp_{r.parent_queue}"

        if "address_list" in update_data and r.address_list:
            if not r.address_list.startswith("isp_"):
                r.address_list = f"isp_{r.address_list}"

        if "suspend_list" in update_data and r.suspend_list:
            if not r.suspend_list.startswith("isp_"):
                r.suspend_list = f"isp_{r.suspend_list}"

    try:
        apply_router_configuration(r, set(update_data))
    except RouterConfigurationError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"No se pudo aplicar la configuración en MikroTik: {exc}",
        ) from exc

    db.commit()
    db.refresh(r)

    # Sincronizar cola padre en MikroTik si el control de velocidad está activo
    if r.speed_control and r.speed_control_type == 'simple_queues':
        from app.services.router.queue import sync_router_parent_queue
        try:
            sync_router_parent_queue(r, old_parent_name=old_parent_queue)
        except Exception as e:
            import logging
            logging.getLogger(__name__).error(f"No se pudo actualizar la cola padre en MikroTik para el router: {e}")
            pass

    log_event(
        db, AuditAction.UPDATE_GATEWAY,
        entity_type="Router", entity_id=str(r.id), entity_name=r.name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Router actualizado", fields_changed=sorted(payload.model_fields_set)),
    )

    if any(k in update_data for k in ("ping_target", "ip", "api_port", "api_username", "password_enc", "api_ssl")):
        from app.workers.router_resources import enqueue_device_resource_sample
        enqueue_device_resource_sample("router", r.id)

    return r


@router.put("/{router_id}/settings", response_model=RouterRead)
def update_router_settings(
    router_id: uuid.UUID,
    payload: RouterSettingsUpdate,
    db: DBSession,
    current_user: AdminOnly,
) -> Router:
    """Guarda y aplica los tres modos operativos del Router."""
    router = db.get(Router, router_id)
    if not router or not router.active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Router no encontrado")

    from app.services.router.operation_profiles import check_compatibility
    compatibility = check_compatibility(
        payload.security_mode, payload.traffic_accounting, payload.speed_control_type
    )
    if not compatibility["valid"]:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=" ".join(compatibility["errors"]),
        )

    settings = payload.model_dump(exclude_none=True)
    resource_config_supplied = "resource_config" in settings
    old_parent_name = None
    old_resource_config = None
    if resource_config_supplied:
        from app.services.router.router_resources import get_router_resource_config
        old_resource_config = get_router_resource_config(router)
        old_parent_name = old_resource_config['speed_control']['parent_queue']
    changes = {
        field
        for field, value in settings.items()
        if getattr(router, field) != value
    }
    # El primer guardado debe aplicar los tres modos aunque coincidan con los
    # defaults almacenados al crear el router.
    if not router.settings_configured:
        changes.update(settings)

    for field, value in settings.items():
        setattr(router, field, value)

    # Mantener los campos anteriores sincronizados durante la transición.
    if resource_config_supplied:
        resources = settings["resource_config"]
        router.suspend_list = resources["security"]["suspend_list"]
        router.parent_queue = resources["speed_control"]["parent_queue"]
        router.address_list = resources["speed_control"]["client_address_list"]

    try:
        if resource_config_supplied and old_resource_config:
            from app.services.router.router_configuration import migrate_router_resource_names
            migrate_router_resource_names(router, old_resource_config)
        apply_router_configuration(router, changes)
    except RouterConfigurationError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"No se pudo aplicar la configuración en MikroTik: {exc}",
        ) from exc

    if resource_config_supplied and router.speed_control_type == 'simple_queues':
        from app.services.router.queue import apply_simple_queue_structure, sync_router_parent_queue
        try:
            client_ips = [
                row.ip
                for row in db.query(StaticIP).filter(StaticIP.router_id == router.id).all()
            ]
            apply_simple_queue_structure(router, client_ips)
            if resources['speed_control']['simple_queue_structure'] == 'parented':
                sync_router_parent_queue(router, old_parent_name=old_parent_name)
        except Exception as exc:
            db.rollback()
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"No se pudo aplicar la estructura de colas en MikroTik: {exc}",
            ) from exc

    router.settings_configured = True
    db.commit()
    db.refresh(router)
    log_event(
        db,
        AuditAction.UPDATE_GATEWAY,
        entity_type="Router",
        entity_id=str(router.id),
        entity_name=router.name,
        user_id=current_user.id,
        user_name=current_user.name,
        detail={"changed_settings": sorted(changes)},
    )
    return router


TOPOLOGY_CACHE_TTL = 15  # segundos: evita que varias pestañas abiertas consulten el router a la vez


async def _device_status(kind: str, device_id: str) -> str | None:
    """Estado cacheado (health check) de un router o balanceador; None si no hay dato."""
    if kind == "router":
        cached = await get_cached_router_status(device_id)
    else:
        from app.services.load_balancer.health import get_cached_load_balancer_status

        cached = await get_cached_load_balancer_status(device_id)
    return cached.status if cached else None


async def _topology_context(db, target: Router) -> dict:
    """Relaciones de la topología guardadas en la base (no vienen del router, no se cachean)."""
    from app.models.load_balancer import LoadBalancer
    from app.services.router.uplinks import (
        client_counts,
        get_downstream,
        get_upstream,
        resolve_downstream_link_info,
    )

    upstream = get_upstream(db, target)
    upstream_data = None
    if upstream is not None:
        kind = "load_balancer" if isinstance(upstream, LoadBalancer) else "router"
        upstream_data = {
            "type": kind, "id": str(upstream.id), "name": upstream.name, "ip": upstream.ip,
            "lan_ip": upstream.effective_lan_ip,
            "access_type": upstream.effective_access_type,
            "link_info": resolve_downstream_link_info(upstream, target),
            "status": await _device_status("router" if kind == "router" else "lb", str(upstream.id)),
        }
    downstream = []
    for child in get_downstream(db, target):
        counts = client_counts(db, child)
        downstream.append({
            "type": "router", "id": str(child.id), "name": child.name, "ip": child.ip,
            "lan_ip": child.effective_lan_ip,
            "access_type": child.effective_access_type,
            "link_info": resolve_downstream_link_info(target, child),
            "status": await _device_status("router", str(child.id)),
            "clients": sum(counts.values()),
        })
    return {"upstream": upstream_data, "downstream": downstream, "clients": client_counts(db, target)}


@router.get("/{router_id}/topology")
async def get_router_topology(router_id: uuid.UUID, db: DBSession, _: CurrentUser) -> dict:
    """Puertos del router, su función, y sus conexiones (aguas arriba y abajo). Solo lectura."""
    import asyncio
    import json

    from app.core.redis import redis_client
    from app.services.router.topology import read_router_topology

    target = db.get(Router, router_id)
    if not target or not target.active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Router no encontrado")
    cache_key = f"router:topology:{router_id}"
    cached = await redis_client.get(cache_key)
    fresh_read = False
    if cached:
        topology = json.loads(cached)
    else:
        try:
            topology = await asyncio.to_thread(read_router_topology, target)
            fresh_read = True
        except RouterConnectionError as exc:
            raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=f"No se pudo leer el router: {exc}") from exc
        except Exception as exc:
            raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=f"No se pudo leer la topología: {exc}") from exc
        await redis_client.setex(cache_key, TOPOLOGY_CACHE_TTL, json.dumps(topology))

    if fresh_read and isinstance(topology.get("fingerprint"), dict):
        try:
            save_device_fingerprint(db, target, topology["fingerprint"])
        except Exception:
            db.rollback()

    from app.services.router.topology_alerts import build_alerts
    from app.services.router.uplinks import infer_upstream_from_gateways, match_neighbors

    context = await _topology_context(db, target)
    management = {
        **(topology.get("management") or {}),
        "host": target.ip,
        "access_type": target.effective_access_type,
        "lan_ip": target.lan_ip,
        "effective_lan_ip": target.effective_lan_ip,
    }
    topology = {
        **topology,
        "management": management,
        "neighbors": match_neighbors(db, target, topology),
        "inferred_upstream": infer_upstream_from_gateways(db, target, topology),
    }
    alerts = build_alerts(topology, context["upstream"], context["downstream"], sum(context["clients"].values()))
    return {**topology, **context, "alerts": alerts}


@router.put("/{router_id}/network-identity", response_model=RouterRead)
async def update_router_network_identity(
    router_id: uuid.UUID,
    payload: DeviceNetworkIdentityUpdate,
    db: DBSession,
    current_user: AdminOnly,
) -> dict:
    """Actualiza IP LAN principal y tipo de acceso sin tocar la configuración de RouterOS."""
    from app.core.redis import redis_client

    target = db.get(Router, router_id)
    if not target or not target.active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Router no encontrado")

    before = {
        "lan_ip": target.lan_ip,
        "access_type": target.access_type,
        "alert_notifications": target.alert_notifications,
        "alert_config": target.alert_config,
    }
    fields_set = payload.model_fields_set
    if "lan_ip" in fields_set:
        target.lan_ip = payload.lan_ip
    if "access_type" in fields_set:
        target.access_type = payload.access_type
    if "alert_notifications" in fields_set and payload.alert_notifications is not None:
        target.alert_notifications = payload.alert_notifications
    if "alert_config" in fields_set:
        target.alert_config = payload.alert_config.model_dump() if payload.alert_config is not None else None
    db.commit()
    db.refresh(target)
    await redis_client.delete(f"router:topology:{router_id}")
    log_event(
        db, AuditAction.UPDATE_GATEWAY,
        entity_type="Router", entity_id=str(target.id), entity_name=target.name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail(
            "Identidad de red y alertas actualizadas",
            changes={"network_identity": {"before": before, "after": {
                "lan_ip": target.lan_ip,
                "access_type": target.access_type,
                "alert_notifications": target.alert_notifications,
                "alert_config": target.alert_config,
            }}},
        ),
    )
    cached = await get_cached_router_status(str(target.id))
    return _enrich_with_status(target, cached)


@router.post("/{router_id}/refresh-network", response_model=RouterRead)
async def refresh_router_network(
    router_id: uuid.UUID,
    db: DBSession,
    _: AdminOnly,
) -> dict:
    """Relee la huella de red desde RouterOS (identidad, MACs, IPs locales, interfaz de gestión)."""
    import asyncio

    from app.core.redis import redis_client

    target = db.get(Router, router_id)
    if not target or not target.active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Router no encontrado")
    try:
        fp = await asyncio.to_thread(read_network_fingerprint, target)
    except RouterConnectionError as exc:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=f"No se pudo leer el router: {exc}") from exc
    except Exception as exc:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=f"No se pudo leer la red del router: {exc}") from exc

    target.network_fingerprint = fp
    if not target.access_type and fp.get("detected_access_type"):
        target.access_type = fp["detected_access_type"]
    db.commit()
    db.refresh(target)
    await redis_client.delete(f"router:topology:{router_id}")
    cached = await get_cached_router_status(str(target.id))
    return _enrich_with_status(target, cached)


@router.put("/{router_id}/uplink", response_model=RouterRead)
async def set_router_uplink(
    router_id: uuid.UUID, payload: RouterUplinkUpdate, db: DBSession, current_user: AdminOnly
) -> dict:
    """Define de qué equipo cuelga el router (topología). No modifica ningún equipo."""
    from app.services.router.uplinks import UplinkError, validate_uplink

    target = db.get(Router, router_id)
    if not target or not target.active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Router no encontrado")
    try:
        validate_uplink(db, target, payload.uplink_type, payload.uplink_id)
    except UplinkError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    before = {"uplink_type": target.uplink_type, "uplink_id": str(target.uplink_id) if target.uplink_id else None}
    target.uplink_type, target.uplink_id = payload.uplink_type, payload.uplink_id
    db.commit()
    db.refresh(target)
    log_event(
        db, AuditAction.UPDATE_GATEWAY,
        entity_type="Router", entity_id=str(target.id), entity_name=target.name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail(
            "Conexión aguas arriba actualizada",
            changes={"uplink": {"before": before, "after": {"uplink_type": payload.uplink_type, "uplink_id": str(payload.uplink_id) if payload.uplink_id else None}}},
        ),
    )
    cached = await get_cached_router_status(str(target.id))
    return _enrich_with_status(target, cached)


@router.get("/{router_id}/stats")
def get_router_stats(
    router_id: uuid.UUID, db: DBSession, _: AdminOrTechnician, period: str = "24h",
) -> dict:
    """Disponibilidad del router y clientes con más consumo en el periodo (24h, 7d o 30d)."""
    from app.services.router.stats import PERIODS, router_stats

    if period not in PERIODS:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Periodo no válido")
    target = db.get(Router, router_id)
    if not target or not target.active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Router no encontrado")
    return router_stats(db, router_id, period)


@router.get("/{router_id}/stats/commercial")
def get_router_commercial_stats(
    router_id: uuid.UUID, db: DBSession, _: AdminOrTechnician, period: str = "7d",
) -> dict:
    """Planes e ingresos, clientes al tope de su plan, horas pico y clientes sin uso."""
    from app.services.router.stats import PERIODS, commercial_stats

    if period not in PERIODS:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Periodo no válido")
    target = db.get(Router, router_id)
    if not target or not target.active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Router no encontrado")
    return commercial_stats(db, router_id, period)


@router.get("/{router_id}/stats/resources")
def get_router_resources_history(
    router_id: uuid.UUID, db: DBSession, _: AdminOrTechnician, period: str = "24h",
) -> dict:
    """CPU, memoria, disco, temperatura, sesiones y latencia del router: valores actuales y serie del periodo."""
    from app.models.router_resource_sample import RouterResourceSample
    from app.services.router.resources import (
        PERIOD_DELTA,
        read_resources,
        request_fresh_sample,
        resolve_ping_target,
    )

    if period not in PERIOD_DELTA:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Periodo no válido")
    target = db.get(Router, router_id)
    if not target or not target.active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Router no encontrado")
    request_fresh_sample(db, "router", RouterResourceSample, RouterResourceSample.router_id, router_id)
    return read_resources(db, router_id, period, target=resolve_ping_target(target))


@router.post("/{router_id}/sync-clients", status_code=status.HTTP_202_ACCEPTED)
def start_router_client_sync(router_id: uuid.UUID, db: DBSession, current_user: AdminOrTechnician) -> dict:
    """Reconcilia en segundo plano los clientes del router con MikroTik; devuelve el trabajo para ver su avance.

    Recrea las colas y listas que falten (p. ej. borradas a mano). El primer guardado de ajustes
    incluye también a los clientes PPPoE.
    """
    from app.api.clients import _enqueue_job
    from app.models.client_import_job import ClientImportJob
    from app.services.router.client_backfill import count_router_clients

    target = db.get(Router, router_id)
    if not target:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Router no encontrado")
    if not target.settings_configured:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Configura y aplica los ajustes del router primero.")
    include_pppoe = db.query(ClientImportJob).filter(
        ClientImportJob.kind == "router_sync",
        ClientImportJob.status == "done",
        ClientImportJob.params["router_id"].as_string() == str(router_id),
    ).first() is None
    job = ClientImportJob(
        user_id=current_user.id, kind="router_sync",
        total=count_router_clients(db, target, include_pppoe),
        params={"router_id": str(router_id), "router_name": target.name, "include_pppoe": include_pppoe},
    )
    db.add(job)
    db.commit()
    return _enqueue_job(db, job, [str(job.id)])


@router.delete("/{router_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_router(
    router_id: uuid.UUID,
    db: DBSession,
    current_user: AdminOnly,
    cleanup_routeros: bool = False,
    delete_historical_data: bool = False,
    confirmation: str | None = None,
) -> None:
    router = db.get(Router, router_id)
    if not router:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Router no encontrado")
    if delete_historical_data and confirmation != router.name:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="La confirmación no coincide con el nombre del Router.",
        )

    cleanup_summary = None
    if cleanup_routeros:
        others = db.query(Router).filter(Router.id != router.id, Router.active == True).all()
        twin = next((other for other in others if devices_share_physical_identity(router, other)), None)
        if twin:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"El router activo {twin.name} usa el mismo equipo ({router.ip}): limpiarlo afectaría su configuración.",
            )
        client_ips = [
            row.ip for row in db.query(StaticIP).filter(StaticIP.router_id == router_id).all()
        ]
        ppp_usernames = [
            row.ppp_username
            for row in db.query(PPPoESecret).filter(PPPoESecret.router_id == router_id).all()
        ]
        ppp_profile_names = [
            row.name
            for row in db.query(PPPoEProfile).filter(PPPoEProfile.router_id == router_id).all()
        ]
        try:
            cleanup_summary = cleanup_router_configuration(
                router, client_ips, ppp_usernames, ppp_profile_names
            )
        except RouterConfigurationError as exc:
            db.rollback()
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"No se pudo limpiar la configuración en RouterOS: {exc}",
            ) from exc

    router_name = router.name
    client_ids = [row.id for row in db.query(Client).filter(Client.router_id == router_id).all()]

    if delete_historical_data:
        # TrafficSample usa particiones en PostgreSQL; se elimina explícitamente antes
        # de borrar clientes y Router para que el flujo también funcione en SQLite tests.
        db.query(TrafficSample).filter(TrafficSample.router_id == router_id).delete(
            synchronize_session=False
        )
        db.query(RouterSyncQueue).filter(RouterSyncQueue.router_id == router_id).delete(
            synchronize_session=False
        )
        related_entity_ids = [str(router_id), *(str(client_id) for client_id in client_ids)]
        db.query(AuditLog).filter(AuditLog.entity_id.in_(related_entity_ids)).delete(
            synchronize_session=False
        )
        for client in db.query(Client).filter(Client.router_id == router_id).all():
            db.delete(client)
        db.flush()
        db.delete(router)
    else:
        router.active = False
    db.commit()
    log_event(
        db, AuditAction.DELETE_GATEWAY,
        entity_type="Router", entity_id=str(router_id), entity_name=router_name,
        user_id=current_user.id, user_name=current_user.name,
        detail={
            "routeros_configuration": "removed" if cleanup_routeros else "preserved",
            "historical_data": "removed" if delete_historical_data else "preserved",
            "cleanup_summary": cleanup_summary,
            "deleted_clients": len(client_ids) if delete_historical_data else 0,
        },
    )


@router.post("/{router_id}/reactivate", status_code=status.HTTP_204_NO_CONTENT)
def reactivate_router(router_id: uuid.UUID, db: DBSession, current_user: AdminOnly) -> None:
    """Vuelve a activar un router desactivado. No modifica el equipo."""
    r = db.get(Router, router_id)
    if not r:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Router no encontrado")
    r.active = True
    db.commit()
    log_event(
        db, AuditAction.UPDATE_GATEWAY,
        entity_type="Router", entity_id=str(r.id), entity_name=r.name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Router reactivado"),
    )


@router.get("/{router_id}/status", response_model=RouterStatus)
async def get_router_status(router_id: uuid.UUID, db: DBSession, _: AdminOrTechnician) -> RouterStatus:
    """
    Devuelve el estado en tiempo real del router (ping live a RouterOS).
    También actualiza la caché de Redis.
    """
    r = db.get(Router, router_id)
    if not r or not r.active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Router no encontrado")
    return await check_router_health(r)


@router.post("/{router_id}/test-connection", response_model=RouterTestResult)
def test_router_connection(router_id: uuid.UUID, db: DBSession, current_user: AdminOnly) -> RouterTestResult:
    """
    Prueba la conexión al router desde el formulario UI.
    Respuesta síncrona para feedback inmediato.
    """
    r = db.get(Router, router_id)
    if not r:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Router no encontrado")

    try:
        with router_pool.connect_to(r, bypass_breaker=True) as api:
            sys_res = list(api("/system/resource/print"))
            ros_version = sys_res[0].get("version") if sys_res else None
            uptime = sys_res[0].get("uptime") if sys_res else None

        result = RouterTestResult(
            success=True,
            message=f"Conexión exitosa a {r.name} ({r.ip}:{r.api_port})",
            ros_version=ros_version,
            uptime=uptime,
        )
        log_event(
            db, AuditAction.TEST_GATEWAY_CONNECTION,
            entity_type="Router", entity_id=r.id, entity_name=r.name,
            user_id=current_user.id, user_name=current_user.name,
            detail=audit_detail("Prueba de conexión exitosa", ip=r.ip, api_port=r.api_port, success=True, ros_version=ros_version),
        )
        return result
    except RouterConnectionError as e:
        result = RouterTestResult(
            success=False,
            message=f"No se pudo conectar a {r.name}",
            error=str(e),
        )
        log_event(
            db, AuditAction.TEST_GATEWAY_CONNECTION,
            entity_type="Router", entity_id=r.id, entity_name=r.name,
            user_id=current_user.id, user_name=current_user.name,
            detail=audit_detail("Prueba de conexión fallida", ip=r.ip, api_port=r.api_port, success=False, error=str(e)),
        )
        return result


@router.get("/{router_id}/logs")
def get_router_logs(
    router_id: uuid.UUID,
    db: DBSession,
    _: AdminOrTechnician,
    limit: int = 100,
) -> dict:
    """
    Obtiene las últimas entradas del log del sistema RouterOS.
    Solo disponible cuando el router tiene Debug activo en sus credenciales API.
    """
    r = db.get(Router, router_id)
    if not r or not r.active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Router no encontrado")
    if not r.api_debug:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="El router no tiene Debug activo")

    try:
        with router_pool.connect_to(r) as api_conn:
            raw = list(api_conn("/log/print"))
        entries = raw[-limit:] if len(raw) > limit else raw
        return {"logs": entries, "total": len(raw)}
    except RouterConnectionError as e:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=str(e)) from e


@router.get("/{router_id}/resources", response_model=dict)
def get_router_resources(router_id: uuid.UUID, db: DBSession, _: AdminOrTechnician) -> dict:
    """Address-lists, Queue Types y colas simples del router, para elegirlos o crear nuevos."""
    r = db.get(Router, router_id)
    if not r or not r.active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Router no encontrado")

    from app.services.router.router_inventory import list_router_resources
    try:
        with router_pool.connect_to(r) as api_conn:
            return list_router_resources(api_conn)
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Fallo al conectar con el router MikroTik: {str(e)}"
        ) from e


@router.get("/{router_id}/address-lists", response_model=list[str])
def get_router_address_lists(router_id: uuid.UUID, db: DBSession, _: AdminOrTechnician) -> list[str]:
    """
    Obtiene los nombres de todas las address-lists del router.
    """
    r = db.get(Router, router_id)
    if not r or not r.active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Router no encontrado")

    try:
        with router_pool.connect_to(r) as api_conn:
            entries = list(api_conn.path('/ip/firewall/address-list'))
            lists = sorted({entry.get("list") for entry in entries if entry.get("list")})
            return lists
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Fallo al conectar con el router MikroTik: {str(e)}"
        ) from e


@router.post("/{router_id}/import-clients", response_model=dict)
def import_clients_from_router(
    router_id: uuid.UUID,
    db: DBSession,
    current_user: AdminOnly,
    list_name: str = "clientes"
) -> dict:
    """
    Importa clientes de una address-list de MikroTik especificada a la base de datos,
    y los agrega a la lista 'clientes' del router como clientes nuevos.
    Genera cédulas ecuatorianas válidas de forma determinista para cumplir con el esquema.
    """
    r = db.get(Router, router_id)
    if not r or not r.active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Router no encontrado")

    try:
        raw_clients = fetch_clients_from_address_list(r, list_name)
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Fallo al conectar con el router MikroTik: {str(e)}"
        ) from e

    imported_count = 0
    from app.services.router.address_list import sync_ip_in_address_list

    def generate_dummy_cedula(idx: int) -> str:
        # Generar una cédula válida ecuatoriana con prefijo 30
        base = f"3099999{idx:02d}"
        coefs = [2, 1, 2, 1, 2, 1, 2, 1, 2]
        suma = 0
        for i in range(9):
            val = int(base[i]) * coefs[i]
            if val >= 10:
                val -= 9
            suma += val
        residuo = suma % 10
        check_digit = 0 if residuo == 0 else 10 - residuo
        return f"{base}{check_digit}"

    existing_imported_count = db.query(Client).filter(Client.cedula.like("3099999%")).count()

    for rc in raw_clients:
        ip = rc["ip"]
        comment = rc["comment"]

        # Validar si la IP ya existe registrada en este router
        exists_ip = db.query(StaticIP).filter(
            StaticIP.router_id == router_id,
            StaticIP.ip == ip
        ).first()

        if exists_ip:
            continue

        name = comment if comment else f"Importado IP {ip}"
        cedula = generate_dummy_cedula(existing_imported_count + imported_count)

        # Crear Cliente
        client = Client(
            full_name=name,
            cedula=cedula,
            phone="0999999999",
            address="Importado desde el router",
            router_id=router_id,
            access_method="static",
            medium="unspecified",
            active=True,
        )
        db.add(client)
        db.flush()

        # Crear StaticIP
        static_ip = StaticIP(
            client_id=client.id,
            ip=ip,
            router_id=router_id,
            notes=f"Importado automáticamente desde lista '{list_name}'"
        )
        db.add(static_ip)

        # Sincronizar (agregar) a la lista 'clientes' en MikroTik si no es la misma
        try:
            sync_ip_in_address_list(r, ip, name)
        except Exception:
            # Continuar incluso si falla la escritura en el router para no romper la importación
            pass

        imported_count += 1

    db.commit()
    log_event(
        db, AuditAction.IMPORT_CLIENTS,
        entity_type="Router", entity_id=str(router_id), entity_name=r.name,
        user_id=current_user.id, user_name=current_user.name,
        detail={"imported_count": imported_count, "list_name": list_name},
    )
    return {"status": "success", "imported_count": imported_count}


@router.get("/{router_id}/queues", response_model=list[dict])
def get_router_queues(router_id: uuid.UUID, db: DBSession, _: AdminOrTechnician) -> list[dict]:
    """
    Obtiene la lista de colas del router, enriqueciéndolas con el cliente_id,
    nombre de cliente y plan_activo de la base de datos basándose en el target IP.
    """
    r = db.get(Router, router_id)
    if not r or not r.active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Router no encontrado")

    try:
        queues = fetch_queues(r)
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Fallo al conectar con el router MikroTik: {str(e)}"
        ) from e

    # Obtener todos los clientes asociados a este router que tengan IP estática
    db_clients = (
        db.query(Client)
        .join(StaticIP, Client.id == StaticIP.client_id)
        .filter(Client.router_id == router_id)
        .all()
    )

    # Mapeo de IP -> Datos del cliente
    from app.models.client_plan import ClientPlan
    client_map = {}
    for client in db_clients:
        if client.static_ip:
            active_plan = (
                db.query(ClientPlan)
                .filter(ClientPlan.cliente_id == client.id, ClientPlan.estado == "activo")
                .first()
            )
            plan_info = {
                "id": active_plan.plan.id if active_plan and active_plan.plan else None,
                "name": active_plan.plan.name if active_plan and active_plan.plan else "Sin plan"
            }
            client_map[client.static_ip.ip] = {
                "id": client.id,
                "name": client.full_name,
                "plan": plan_info
            }

    def format_bps(bps_str: str) -> str:
        try:
            up, down = bps_str.split('/')
            up_val = int(up)
            down_val = int(down)
            
            def to_human(val: int) -> str:
                if val >= 1000000:
                    return f"{val / 1000000:.1f} Mbps"
                elif val >= 1000:
                    return f"{val / 1000:.1f} Kbps"
                else:
                    return f"{val} bps"
            
            return f"↑ {to_human(up_val)} / ↓ {to_human(down_val)}"
        except Exception:
            return bps_str

    enriched_queues = []
    for q in queues:
        target = q.get("target", "")
        ip = target.split('/')[0] if '/' in target else target
        
        client_info = client_map.get(ip)
        
        q_data = {
            "id": q.get("id"),
            "name": q.get("name"),
            "target": target,
            "max_limit": q.get("max_limit"),
            "rate": q.get("rate"),
            "rate_human": format_bps(q.get("rate", "0/0")),
            "parent": q.get("parent"),
            "queue_type": q.get("queue_type"),
            "comment": q.get("comment"),
            "disabled": q.get("disabled"),
            "client_id": client_info["id"] if client_info else None,
            "client_name": client_info["name"] if client_info else None,
            "plan_activo": client_info["plan"] if client_info else None,
        }
        enriched_queues.append(q_data)

    return enriched_queues


@router.get("/{router_id}/parent-queue", response_model=dict)
def get_parent_queue(router_id: uuid.UUID, db: DBSession, _: AdminOrTechnician) -> dict:
    """
    Obtiene el límite de velocidad actual de la cola simple padre ('PADRE' o 'total').
    """
    r = db.get(Router, router_id)
    if not r or not r.active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Router no encontrado")
    from app.services.router.router_resources import get_router_resource_config
    if get_router_resource_config(r)['speed_control']['simple_queue_structure'] != 'parented':
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Este router utiliza colas simples independientes y no tiene cola padre",
        )

    try:
        return get_parent_queue_limit(r)
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Fallo al conectar con el router MikroTik: {str(e)}"
        ) from e


@router.post("/{router_id}/parent-queue", response_model=dict)
def set_parent_queue_limit(
    router_id: uuid.UUID,
    limit_up_mbps: int,
    limit_down_mbps: int,
    db: DBSession,
    current_user: AdminOnly
) -> dict:
    """
    Establece los límites de velocidad de subida/bajada de la cola simple padre en MikroTik.
    """
    r = db.get(Router, router_id)
    if not r or not r.active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Router no encontrado")
    from app.services.router.router_resources import get_router_resource_config
    if get_router_resource_config(r)['speed_control']['simple_queue_structure'] != 'parented':
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Este router utiliza colas simples independientes y no tiene cola padre",
        )

    try:
        update_parent_queue_limit(r, limit_up_mbps, limit_down_mbps)
        log_event(
            db, AuditAction.UPDATE_GATEWAY_QUEUE,
            entity_type="Router", entity_id=r.id, entity_name=r.name,
            user_id=current_user.id, user_name=current_user.name,
            detail=audit_detail("Límite de cola padre actualizado", limit_up_mbps=limit_up_mbps, limit_down_mbps=limit_down_mbps),
        )
        return {"status": "success", "message": f"Cola padre configurada a {limit_up_mbps}M/{limit_down_mbps}M"}
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Fallo al aplicar cambios en el router: {str(e)}"
        ) from e


@router.post("/{router_id}/sync-pppoe-profiles", response_model=dict)
def sync_router_pppoe_profiles(router_id: uuid.UUID, db: DBSession, current_user: AdminOnly) -> dict:
    """
    Sincroniza perfiles PPPoE desde el router MikroTik y los guarda en la base de datos.
    """
    r = db.get(Router, router_id)
    if not r or not r.active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Router no encontrado")

    try:
        count = sync_pppoe_profiles_from_router(db, r)
        log_event(
            db, AuditAction.SYNC_PPPOE_PROFILES,
            entity_type="Router", entity_id=r.id, entity_name=r.name,
            user_id=current_user.id, user_name=current_user.name,
            detail=audit_detail("Perfiles PPPoE sincronizados", synchronized_count=count),
        )
        return {"status": "success", "message": f"Sincronizados {count} perfiles PPPoE exitosamente."}
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Fallo al conectar con el router MikroTik: {str(e)}"
        ) from e


@router.get("/{router_id}/pppoe-profiles", response_model=list[PPPoEProfileRead])
def get_router_pppoe_profiles(router_id: uuid.UUID, db: DBSession, _: AdminOrTechnician) -> list:
    """
    Devuelve los perfiles PPPoE guardados en la BD para el router especificado.
    """
    r = db.get(Router, router_id)
    if not r or not r.active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Router no encontrado")

    return db.query(PPPoEProfile).filter(PPPoEProfile.router_id == router_id).order_by(PPPoEProfile.name).all()


@router.get("/{router_id}/pppoe-sessions", response_model=list[PPPoESessionActive])
def get_router_pppoe_sessions(router_id: uuid.UUID, db: DBSession, _: AdminOrTechnician) -> list:
    """
    Obtiene la lista de sesiones PPPoE activas en tiempo real desde el router.
    """
    r = db.get(Router, router_id)
    if not r or not r.active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Router no encontrado")
    
    try:
        return fetch_active_pppoe_sessions(r)
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Fallo al obtener sesiones activas desde el router MikroTik: {str(e)}"
        ) from e


@router.post("/{router_id}/sync-pending", response_model=dict)
def sync_pending_router(router_id: uuid.UUID, db: DBSession, current_user: AdminOrTechnician) -> dict:
    """
    Procesa la cola de operaciones MikroTik pendientes para este router.
    Se invoca manualmente o de forma automática al detectar que el router volvió a estar en línea.
    """
    from app.services.router.sync_queue import get_pending_count, process_pending_queue
    r = db.get(Router, router_id)
    if not r or not r.active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Router no encontrado")
    pending_before = get_pending_count(router_id, db)
    if pending_before == 0:
        log_event(
            db, AuditAction.SYNC_GATEWAY,
            entity_type="Router", entity_id=r.id, entity_name=r.name,
            user_id=current_user.id, user_name=current_user.name,
            detail=audit_detail("Sincronización manual ejecutada", pending_before=0, processed=0, failed=0),
        )
        return {"processed": 0, "failed": 0, "total": 0, "message": "No hay operaciones pendientes."}
    result = process_pending_queue(r, db)
    log_event(
        db, AuditAction.SYNC_GATEWAY,
        entity_type="Router", entity_id=r.id, entity_name=r.name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Cola de sincronización procesada", pending_before=pending_before, **result),
    )
    return {**result, "message": f"Cola procesada: {result['processed']} exitosos, {result['failed']} fallidos."}


@router.get("/{router_id}/sync-pending", response_model=dict)
async def get_sync_pending_count(router_id: uuid.UUID, db: DBSession, _: AdminOrTechnician) -> dict:
    """Devuelve el número de operaciones MikroTik pendientes para este router."""
    from app.models.router_sync_queue import RouterSyncQueue
    from app.services.router.sync_queue import get_pending_count
    r = db.get(Router, router_id)
    if not r:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Router no encontrado")
    items = (
        db.query(RouterSyncQueue)
        .filter(RouterSyncQueue.router_id == router_id)
        .filter(RouterSyncQueue.status.in_(["pending", "failed", "done"]))
        .order_by(RouterSyncQueue.created_at.desc())
        .limit(50)
        .all()
    )
    return {
        "pending_count": get_pending_count(router_id, db),
        "items": [
            {
                "id": str(i.id),
                "operation": i.operation,
                "status": i.status,
                "attempts": i.attempts,
                "last_error": i.last_error,
                "created_at": i.created_at.isoformat() if i.created_at else None,
                "next_retry_at": i.next_retry_at.isoformat() if i.next_retry_at else None,
            }
            for i in items
        ],
    }


@router.delete("/{router_id}/pppoe-sessions/{username}", response_model=dict)
def delete_router_pppoe_session(router_id: uuid.UUID, username: str, db: DBSession, current_user: AdminOrTechnician) -> dict:
    """
    Desconecta una sesión PPPoE activa (kick) en el router especificado.
    """
    r = db.get(Router, router_id)
    if not r or not r.active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Router no encontrado")
    
    try:
        success = disconnect_pppoe_session(r, username)
        if success:
            log_event(
                db, AuditAction.TERMINATE_PPPOE_SESSION,
                entity_type="Router", entity_id=r.id, entity_name=r.name,
                user_id=current_user.id, user_name=current_user.name,
                detail=audit_detail("Sesión PPPoE terminada", pppoe_username=username),
            )
            return {"status": "success", "message": f"Sesión del usuario {username} desconectada."}
        else:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"No se encontró una sesión activa para el usuario {username}."
            )
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Fallo al desconectar la sesión activa: {str(e)}"
        ) from e
