"""
Endpoints CRUD de balanceadores de carga.
"""
import json
import logging
import uuid
from datetime import UTC, datetime

from fastapi import APIRouter, Depends, HTTPException, Query, WebSocket, WebSocketDisconnect, status
from pydantic import ValidationError
from sqlalchemy.orm import Session

from app.core.deps import AdminOnly, AdminOrTechnician, CurrentUser, DBSession, get_db
from app.core.redis import LB_INTERFACES_PREFIX, redis_client
from app.core.security import decode_token, decrypt_secret, encrypt_secret
from app.models.audit_log import AuditLog
from app.models.load_balancer import LoadBalancer
from app.models.load_balancer_interface_hourly import LoadBalancerInterfaceHourly
from app.models.load_balancer_interface_sample import LoadBalancerInterfaceSample
from app.models.load_balancer_port_event import LoadBalancerPortEvent
from app.models.load_balancer_script_run import LoadBalancerScriptRun
from app.models.site import Site
from app.models.user import User
from app.schemas.load_balancer import (
    LoadBalancerBalancingUpdate,
    LoadBalancerConfig,
    LoadBalancerConfigPreview,
    LoadBalancerCreate,
    LoadBalancerInterfaceRead,
    LoadBalancerLanUpdate,
    LoadBalancerPortEventRead,
    LoadBalancerRead,
    LoadBalancerScriptApplyResult,
    LoadBalancerScriptRunRead,
    LoadBalancerStats,
    LoadBalancerStatus,
    LoadBalancerTestPayload,
    LoadBalancerTestResult,
    LoadBalancerUpdate,
)
from app.schemas.router import DeviceNetworkIdentityUpdate
from app.services.audit_service import AuditAction, audit_detail, log_event
from app.services.load_balancer.cleanup import (
    LoadBalancerCleanupError,
    cleanup_load_balancer_configuration,
)
from app.services.load_balancer.config_checks import check_against_device
from app.services.load_balancer.config_events import diff_balancing_config, diff_lan_config
from app.services.load_balancer.device_state import read_device_state
from app.services.load_balancer.health import (
    check_load_balancer_health,
    get_cached_load_balancer_status,
)
from app.services.load_balancer.lan_info import get_lan_details
from app.services.load_balancer.network_builder import build_network_plan
from app.services.load_balancer.script_builder import (
    ScriptBuilderError,
    build_script,
)
from app.services.load_balancer.script_builder import WanLink as WanLinkDC
from app.services.load_balancer.script_runner import (
    LoadBalancerScriptError,
    apply_built_script,
    apply_wizard_config,
    resolve_dhcp_gateways,
)
from app.services.load_balancer.stats import StatsRangeError, build_stats
from app.services.load_balancer.wizard_script import build_wizard_script
from app.services.router.network_fingerprint import (
    devices_share_physical_identity,
    lan_candidates_from_fingerprint,
    read_network_fingerprint,
)
from app.services.router.router_pool import RouterConnectionError, router_pool

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/load-balancers", tags=["load-balancers"])


def _resolve_site(db: DBSession, site_id: uuid.UUID | None, new_site_name: str | None) -> uuid.UUID | None:
    """Reutiliza o crea un Sitio, igual que el flujo de alta/edición de Router."""
    if new_site_name and new_site_name.strip():
        clean_name = new_site_name.strip()
        existing_site = db.query(Site).filter(Site.name == clean_name).first()
        if existing_site:
            return existing_site.id
        new_site = Site(name=clean_name)
        db.add(new_site)
        db.flush()
        return new_site.id
    return site_id


def _enrich_with_status(lb: LoadBalancer, cached: LoadBalancerStatus | None) -> dict:
    """Combina datos del modelo con el estado cacheado de Redis (igual que Router)."""
    data = LoadBalancerRead.model_validate(lb).model_dump()
    data["site_id"] = lb.site_id
    data["site_name"] = lb.site_name
    if cached:
        data["status"] = cached.status
        data["uptime"] = cached.uptime
        data["ros_version"] = cached.ros_version
        data["zerotier_online"] = cached.zerotier_online
        data["internet_ok"] = cached.internet_ok
        data["wans_down"] = cached.wans_down
        data["internet_checked_at"] = cached.internet_checked_at
    else:
        data["status"] = "unknown"
    return data


@router.get("", response_model=list[LoadBalancerRead])
async def list_load_balancers(db: DBSession, _: CurrentUser, include_inactive: bool = False) -> list:
    query = db.query(LoadBalancer)
    if not include_inactive:
        query = query.filter(LoadBalancer.active == True)
    load_balancers = query.order_by(LoadBalancer.name).all()
    result = []
    for lb in load_balancers:
        cached = await get_cached_load_balancer_status(str(lb.id))
        result.append(_enrich_with_status(lb, cached))
    return result


@router.post("", response_model=LoadBalancerRead, status_code=status.HTTP_201_CREATED)
def create_load_balancer(payload: LoadBalancerCreate, db: DBSession, current_user: AdminOnly) -> LoadBalancer:
    site_id = _resolve_site(db, payload.site_id, payload.new_site_name)

    lb = LoadBalancer(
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
        alert_notifications=payload.alert_notifications,
        hw_model=payload.hw_model,
        notes=payload.notes,
        latitude=payload.latitude,
        longitude=payload.longitude,
        site_id=site_id,
        zerotier_node_id=payload.zerotier_node_id,
        access_type=payload.access_type or ("zerotier" if payload.zerotier_node_id else None),
        lan_ip=payload.lan_ip,
        default_wan_interface=(payload.default_wan_interface or "").strip() or None,
        ping_target=(payload.ping_target or "").strip() or None,
        bandwidth_up=payload.bandwidth_up or 0,
        bandwidth_down=payload.bandwidth_down or 0,
    )
    db.add(lb)
    db.commit()
    db.refresh(lb)

    log_event(
        db, AuditAction.CREATE_LOAD_BALANCER,
        entity_type="LoadBalancer", entity_id=str(lb.id), entity_name=lb.name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Balanceador de carga creado", ip=lb.ip, api_port=lb.api_port, site=lb.site_name),
    )

    from app.workers.router_resources import enqueue_device_resource_sample
    enqueue_device_resource_sample("load_balancer", lb.id)

    return lb


@router.post("/test-connection", response_model=LoadBalancerTestResult)
def test_unsaved_load_balancer_connection(
    payload: LoadBalancerTestPayload,
    db: DBSession,
    current_user: AdminOnly,
) -> LoadBalancerTestResult:
    """
    Prueba la conexión al balanceador usando datos del formulario (antes de guardar o al editar).
    """
    password = payload.password_api
    if not password:
        if payload.load_balancer_id:
            lb = db.get(LoadBalancer, payload.load_balancer_id)
            if not lb:
                raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Balanceador no encontrado")
            try:
                password = decrypt_secret(lb.password_enc)
            except Exception as e:
                return LoadBalancerTestResult(
                    success=False,
                    message="Error al descifrar la contraseña guardada en la base de datos",
                    error=str(e),
                )
        else:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Se requiere la contraseña para probar la conexión de un nuevo balanceador",
            )

    temp_lb = LoadBalancer(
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
        with router_pool.connect_to(temp_lb, bypass_breaker=True) as api_conn:
            sys_res = list(api_conn("/system/resource/print"))
            ros_version = sys_res[0].get("version") if sys_res else None
            uptime = sys_res[0].get("uptime") if sys_res else None
            try:
                fp = read_network_fingerprint(temp_lb, api=api_conn)
            except Exception:
                fp = None

        result = LoadBalancerTestResult(
            success=True,
            message=f"Conexión exitosa a {payload.ip}:{payload.api_port}",
            ros_version=ros_version,
            uptime=uptime,
            ros_identity=fp.get("ros_identity") if fp else None,
            management_interface=fp.get("management_interface") if fp else None,
            detected_access_type=fp.get("detected_access_type") if fp else None,
            lan_candidates=lan_candidates_from_fingerprint(fp),
        )
        log_event(
            db, AuditAction.TEST_LOAD_BALANCER_CONNECTION,
            entity_type="LoadBalancer", entity_id=payload.load_balancer_id or payload.ip,
            entity_name=temp_lb.name,
            user_id=current_user.id, user_name=current_user.name,
            detail=audit_detail("Prueba de conexión exitosa", ip=payload.ip, api_port=payload.api_port, success=True, ros_version=ros_version),
        )
        return result
    except RouterConnectionError as e:
        result = LoadBalancerTestResult(
            success=False,
            message=f"No se pudo conectar a {payload.ip}:{payload.api_port}",
            error=str(e),
        )
        log_event(
            db, AuditAction.TEST_LOAD_BALANCER_CONNECTION,
            entity_type="LoadBalancer", entity_id=payload.load_balancer_id or payload.ip,
            entity_name=temp_lb.name,
            user_id=current_user.id, user_name=current_user.name,
            detail=audit_detail("Prueba de conexión fallida", ip=payload.ip, api_port=payload.api_port, success=False, error=str(e)),
        )
        return result


@router.get("/{load_balancer_id}", response_model=LoadBalancerRead)
async def get_load_balancer(load_balancer_id: uuid.UUID, db: DBSession, _: CurrentUser) -> dict:
    lb = db.get(LoadBalancer, load_balancer_id)
    if not lb or not lb.active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Balanceador no encontrado")
    cached = await get_cached_load_balancer_status(str(lb.id))
    return _enrich_with_status(lb, cached)


@router.get("/{load_balancer_id}/overview")
async def get_load_balancer_overview(
    load_balancer_id: uuid.UUID, db: DBSession, _: AdminOrTechnician, period: str = "7d",
) -> dict:
    """Disponibilidad del equipo y routers que cuelgan de él (con su estado y clientes)."""

    from app.api.routers_api import _device_status
    from app.services.router.stats import PERIODS, availability
    from app.services.router.uplinks import (
        client_counts,
        get_downstream,
        resolve_downstream_link_info,
    )

    if period not in PERIODS:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Periodo no válido")
    lb = db.get(LoadBalancer, load_balancer_id)
    if not lb or not lb.active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Balanceador no encontrado")
    now = datetime.now(UTC)
    routers = []
    for child in get_downstream(db, lb):
        counts = client_counts(db, child)
        routers.append({
            "id": str(child.id), "name": child.name, "ip": child.ip,
            "lan_ip": child.effective_lan_ip,
            "access_type": child.effective_access_type,
            "link_info": resolve_downstream_link_info(lb, child),
            "status": await _device_status("router", str(child.id)),
            "clients": sum(counts.values()), "static": counts.get("static", 0), "pppoe": counts.get("pppoe", 0),
        })
    return {
        "period": period,
        "availability": availability(db, load_balancer_id, now - PERIODS[period], now, entity_type="LoadBalancer"),
        "routers": routers,
        "clients_total": sum(r["clients"] for r in routers),
    }


@router.put("/{load_balancer_id}/network-identity", response_model=LoadBalancerRead)
async def update_load_balancer_network_identity(
    load_balancer_id: uuid.UUID,
    payload: DeviceNetworkIdentityUpdate,
    db: DBSession,
    current_user: AdminOnly,
) -> dict:
    """Actualiza IP LAN principal y tipo de acceso sin tocar la configuración de RouterOS."""
    lb = db.get(LoadBalancer, load_balancer_id)
    if not lb or not lb.active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Balanceador no encontrado")

    before = {
        "lan_ip": lb.lan_ip,
        "access_type": lb.access_type,
        "alert_notifications": lb.alert_notifications,
        "alert_config": lb.alert_config,
    }
    fields_set = payload.model_fields_set
    if "lan_ip" in fields_set:
        lb.lan_ip = payload.lan_ip
    if "access_type" in fields_set:
        lb.access_type = payload.access_type
    if "alert_notifications" in fields_set and payload.alert_notifications is not None:
        lb.alert_notifications = payload.alert_notifications
    if "alert_config" in fields_set:
        lb.alert_config = payload.alert_config.model_dump() if payload.alert_config is not None else None
    db.commit()
    db.refresh(lb)
    log_event(
        db, AuditAction.UPDATE_LOAD_BALANCER,
        entity_type="LoadBalancer", entity_id=str(lb.id), entity_name=lb.name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail(
            "Identidad de red y alertas actualizadas",
            changes={"network_identity": {"before": before, "after": {
                "lan_ip": lb.lan_ip,
                "access_type": lb.access_type,
                "alert_notifications": lb.alert_notifications,
                "alert_config": lb.alert_config,
            }}},
        ),
    )
    cached = await get_cached_load_balancer_status(str(lb.id))
    return _enrich_with_status(lb, cached)


@router.post("/{load_balancer_id}/refresh-network", response_model=LoadBalancerRead)
async def refresh_load_balancer_network(
    load_balancer_id: uuid.UUID,
    db: DBSession,
    _: AdminOnly,
) -> dict:
    """Relee la huella de red desde RouterOS (identidad, MACs, IPs locales, interfaz de gestión)."""
    import asyncio

    lb = db.get(LoadBalancer, load_balancer_id)
    if not lb or not lb.active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Balanceador no encontrado")
    try:
        fp = await asyncio.to_thread(read_network_fingerprint, lb)
    except RouterConnectionError as exc:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=f"No se pudo leer el balanceador: {exc}") from exc
    except Exception as exc:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=f"No se pudo leer la red del balanceador: {exc}") from exc

    lb.network_fingerprint = fp
    if not lb.access_type and fp.get("detected_access_type"):
        lb.access_type = fp["detected_access_type"]
    db.commit()
    db.refresh(lb)
    cached = await get_cached_load_balancer_status(str(lb.id))
    return _enrich_with_status(lb, cached)


@router.get("/{load_balancer_id}/status", response_model=LoadBalancerStatus)
async def get_load_balancer_status(load_balancer_id: uuid.UUID, db: DBSession, _: CurrentUser) -> LoadBalancerStatus:
    """
    Devuelve el estado en tiempo real del balanceador (ping live a RouterOS).
    También actualiza la caché de Redis.
    """
    lb = db.get(LoadBalancer, load_balancer_id)
    if not lb or not lb.active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Balanceador no encontrado")
    return await check_load_balancer_health(lb)


@router.put("/{load_balancer_id}", response_model=LoadBalancerRead)
def update_load_balancer(
    load_balancer_id: uuid.UUID, payload: LoadBalancerUpdate, db: DBSession, current_user: AdminOnly
) -> LoadBalancer:
    lb = db.get(LoadBalancer, load_balancer_id)
    if not lb:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Balanceador no encontrado")

    update_data = payload.model_dump(exclude_unset=True)
    if "password_api" in update_data:
        update_data["password_enc"] = encrypt_secret(update_data.pop("password_api"))

    new_site_name = update_data.pop("new_site_name", None)
    if new_site_name and new_site_name.strip():
        lb.site_id = _resolve_site(db, None, new_site_name)
        update_data.pop("site_id", None)
    elif "site_id" in update_data:
        lb.site_id = update_data.pop("site_id")

    if "default_wan_interface" in update_data:
        update_data["default_wan_interface"] = (update_data["default_wan_interface"] or "").strip() or None
    if "ping_target" in update_data:
        cleaned_ping = (update_data["ping_target"] or "").strip() or None
        update_data["ping_target"] = cleaned_ping
        if cleaned_ping and isinstance(lb.alert_config, dict) and isinstance(lb.alert_config.get("internet_check_targets"), list):
            others = [t for t in lb.alert_config["internet_check_targets"] if t != cleaned_ping]
            lb.alert_config = {**lb.alert_config, "internet_check_targets": [cleaned_ping, *others][:5]}

    for field, value in update_data.items():
        setattr(lb, field, value)

    db.commit()
    db.refresh(lb)

    log_event(
        db, AuditAction.UPDATE_LOAD_BALANCER,
        entity_type="LoadBalancer", entity_id=str(lb.id), entity_name=lb.name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Balanceador de carga actualizado", fields_changed=sorted(payload.model_fields_set)),
    )

    if any(k in update_data for k in ("ping_target", "ip", "api_port", "api_username", "password_enc", "api_ssl")):
        from app.workers.router_resources import enqueue_device_resource_sample
        enqueue_device_resource_sample("load_balancer", lb.id)

    return lb


@router.delete("/{load_balancer_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_load_balancer(
    load_balancer_id: uuid.UUID,
    db: DBSession,
    current_user: AdminOnly,
    cleanup_routeros: bool = False,
    delete_historical_data: bool = False,
    confirmation: str | None = None,
) -> None:
    """Sin opciones solo desactiva. Desde Ajustes puede además limpiar el equipo y borrar los datos."""
    lb = db.get(LoadBalancer, load_balancer_id)
    if not lb:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Balanceador no encontrado")
    if delete_historical_data and confirmation != lb.name:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="La confirmación no coincide con el nombre del balanceador.",
        )

    cleanup_summary = None
    if cleanup_routeros:
        others = db.query(LoadBalancer).filter(LoadBalancer.id != lb.id, LoadBalancer.active == True).all()
        twin = next((other for other in others if devices_share_physical_identity(lb, other)), None)
        if twin:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"El balanceador activo {twin.name} usa el mismo equipo ({lb.ip}): limpiarlo le quitaría su balanceo.",
            )
        try:
            cleanup_summary = cleanup_load_balancer_configuration(lb)
        except LoadBalancerCleanupError as exc:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"No se pudo limpiar la configuración en RouterOS: {exc}",
            ) from exc

    name = lb.name
    if delete_historical_data:
        # Se borran explícitamente: no todas las bases tienen la cascada en estas tablas.
        for model in (
            LoadBalancerInterfaceSample, LoadBalancerInterfaceHourly,
            LoadBalancerPortEvent, LoadBalancerScriptRun,
        ):
            db.query(model).filter(model.load_balancer_id == load_balancer_id).delete(synchronize_session=False)
        db.query(AuditLog).filter(AuditLog.entity_id == str(load_balancer_id)).delete(synchronize_session=False)
        db.delete(lb)
    else:
        lb.active = False
    db.commit()

    log_event(
        db, AuditAction.DELETE_LOAD_BALANCER,
        entity_type="LoadBalancer", entity_id=str(load_balancer_id), entity_name=name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail(
            "Balanceador de carga eliminado",
            routeros_configuration="removed" if cleanup_routeros else "preserved",
            historical_data="removed" if delete_historical_data else "preserved",
            cleanup_summary=cleanup_summary,
        ),
    )


@router.post("/{load_balancer_id}/reactivate", status_code=status.HTTP_204_NO_CONTENT)
def reactivate_load_balancer(load_balancer_id: uuid.UUID, db: DBSession, current_user: AdminOnly) -> None:
    """Vuelve a activar un balanceador desactivado. No modifica el equipo."""
    lb = db.get(LoadBalancer, load_balancer_id)
    if not lb:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Balanceador no encontrado")
    lb.active = True
    db.commit()
    log_event(
        db, AuditAction.UPDATE_LOAD_BALANCER,
        entity_type="LoadBalancer", entity_id=str(lb.id), entity_name=lb.name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Balanceador de carga reactivado"),
    )


@router.post("/{load_balancer_id}/test-connection", response_model=LoadBalancerTestResult)
def test_load_balancer_connection(load_balancer_id: uuid.UUID, db: DBSession, current_user: AdminOnly) -> LoadBalancerTestResult:
    """
    Prueba la conexión al balanceador ya guardado, desde el formulario UI.
    """
    lb = db.get(LoadBalancer, load_balancer_id)
    if not lb:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Balanceador no encontrado")

    try:
        with router_pool.connect_to(lb, bypass_breaker=True) as api:
            sys_res = list(api("/system/resource/print"))
            ros_version = sys_res[0].get("version") if sys_res else None
            uptime = sys_res[0].get("uptime") if sys_res else None

        result = LoadBalancerTestResult(
            success=True,
            message=f"Conexión exitosa a {lb.name} ({lb.ip}:{lb.api_port})",
            ros_version=ros_version,
            uptime=uptime,
        )
        log_event(
            db, AuditAction.TEST_LOAD_BALANCER_CONNECTION,
            entity_type="LoadBalancer", entity_id=lb.id, entity_name=lb.name,
            user_id=current_user.id, user_name=current_user.name,
            detail=audit_detail("Prueba de conexión exitosa", ip=lb.ip, api_port=lb.api_port, success=True, ros_version=ros_version),
        )
        return result
    except RouterConnectionError as e:
        result = LoadBalancerTestResult(
            success=False,
            message=f"No se pudo conectar a {lb.name}",
            error=str(e),
        )
        log_event(
            db, AuditAction.TEST_LOAD_BALANCER_CONNECTION,
            entity_type="LoadBalancer", entity_id=lb.id, entity_name=lb.name,
            user_id=current_user.id, user_name=current_user.name,
            detail=audit_detail("Prueba de conexión fallida", ip=lb.ip, api_port=lb.api_port, success=False, error=str(e)),
        )
        return result


@router.put("/{load_balancer_id}/balancing", response_model=LoadBalancerRead)
def update_load_balancing_config(
    load_balancer_id: uuid.UUID, payload: LoadBalancerBalancingUpdate, db: DBSession, current_user: AdminOnly
) -> LoadBalancer:
    """
    Guarda el algoritmo y los enlaces WAN del balanceador. No toca RouterOS —
    para aplicar la configuración en el equipo, ver POST .../apply-template.
    """
    lb = db.get(LoadBalancer, load_balancer_id)
    if not lb or not lb.active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Balanceador no encontrado")

    new_links = [link.model_dump() for link in payload.wan_links]
    lan_interfaces = {lnk["interface"] for lnk in (lb.lan_links or [])}
    clash = sorted(lnk["interface"] for lnk in new_links if lnk["interface"] in lan_interfaces)
    if clash:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"La interfaz {', '.join(clash)} ya está definida como LAN; no puede ser también un enlace WAN",
        )
    for interface, event_type, detail in diff_balancing_config(lb.algorithm, lb.wan_links, payload.algorithm, new_links):
        db.add(LoadBalancerPortEvent(
            load_balancer_id=lb.id, interface_name=interface, event_type=event_type,
            detail=detail, actor_name=current_user.name,
        ))

    lb.algorithm = payload.algorithm
    lb.wan_links = new_links
    db.commit()
    db.refresh(lb)

    log_event(
        db, AuditAction.UPDATE_LOAD_BALANCER,
        entity_type="LoadBalancer", entity_id=str(lb.id), entity_name=lb.name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Configuración de balanceo actualizada", algorithm=lb.algorithm, wan_links=lb.wan_links),
    )
    return lb


@router.put("/{load_balancer_id}/lan", response_model=LoadBalancerRead)
def update_lan_config(
    load_balancer_id: uuid.UUID, payload: LoadBalancerLanUpdate, db: DBSession, current_user: AdminOnly
) -> LoadBalancer:
    """Guarda las interfaces LAN. No toca RouterOS; se usan al aplicar la plantilla (PCC)."""
    lb = db.get(LoadBalancer, load_balancer_id)
    if not lb or not lb.active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Balanceador no encontrado")

    new_links = [link.model_dump() for link in payload.lan_links]
    interfaces = [lnk["interface"] for lnk in new_links]
    if len(interfaces) != len(set(interfaces)):
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="No se puede repetir la misma interfaz LAN")
    wan_interfaces = {lnk["interface"] for lnk in (lb.wan_links or [])}
    clash = sorted(i for i in interfaces if i in wan_interfaces)
    if clash:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"La interfaz {', '.join(clash)} ya es un enlace WAN; no puede ser también LAN",
        )

    for interface, event_type, detail in diff_lan_config(lb.lan_links, new_links):
        db.add(LoadBalancerPortEvent(
            load_balancer_id=lb.id, interface_name=interface, event_type=event_type,
            detail=detail, actor_name=current_user.name,
        ))
    lb.lan_links = new_links
    db.commit()
    db.refresh(lb)

    log_event(
        db, AuditAction.UPDATE_LOAD_BALANCER,
        entity_type="LoadBalancer", entity_id=str(lb.id), entity_name=lb.name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Configuración de LAN actualizada", lan_links=lb.lan_links),
    )
    return lb


def _get_active_load_balancer(db: Session, load_balancer_id: uuid.UUID) -> LoadBalancer:
    lb = db.get(LoadBalancer, load_balancer_id)
    if not lb or not lb.active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Balanceador no encontrado")
    return lb


def _read_state_or_502(lb: LoadBalancer) -> dict:
    try:
        return read_device_state(lb)
    except Exception as exc:
        logger.warning("No se pudo leer el estado de %s: %s", lb.name, exc)
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail="No se pudo consultar el balanceador") from exc


@router.get("/{load_balancer_id}/device-state")
def get_device_state(load_balancer_id: uuid.UUID, db: DBSession, _: AdminOnly) -> dict:
    """Estado actual del equipo para precargar el asistente. Solo lectura."""
    return _read_state_or_502(_get_active_load_balancer(db, load_balancer_id))


@router.put("/{load_balancer_id}/config", response_model=LoadBalancerRead)
def save_wizard_config(
    load_balancer_id: uuid.UUID, payload: LoadBalancerConfig, db: DBSession, current_user: AdminOnly
) -> LoadBalancer:
    """Guarda toda la configuración del asistente. No toca RouterOS."""
    lb = _get_active_load_balancer(db, load_balancer_id)
    new_wan = [link.model_dump() for link in payload.wan_links]
    # Las reglas PCC y la sección LAN del perfil trabajan sobre la interfaz efectiva de cada LAN
    # (bridge, VLAN o puerto).
    previous_names = {lnk["interface"]: lnk.get("name") for lnk in (lb.lan_links or [])}
    new_lan = [
        {"interface": lan.effective_interface, "name": lan.name or previous_names.get(lan.effective_interface)}
        for lan in payload.lans
    ]

    events = diff_balancing_config(lb.algorithm, lb.wan_links, payload.algorithm, new_wan)
    events += diff_lan_config(lb.lan_links, new_lan)
    for iface, event_type, detail in events:
        db.add(LoadBalancerPortEvent(
            load_balancer_id=lb.id, interface_name=iface, event_type=event_type,
            detail=detail, actor_name=current_user.name,
        ))

    lb.algorithm = payload.algorithm
    lb.wan_links = new_wan
    lb.lan_links = new_lan
    lb.network_config = payload.to_network_config()
    db.commit()
    db.refresh(lb)

    log_event(
        db, AuditAction.UPDATE_LOAD_BALANCER,
        entity_type="LoadBalancer", entity_id=str(lb.id), entity_name=lb.name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail(
            "Configuración del asistente guardada",
            algorithm=lb.algorithm, wan_links=lb.wan_links, network_config=lb.network_config,
        ),
    )
    return lb


@router.post("/{load_balancer_id}/preview", response_model=LoadBalancerConfigPreview)
def preview_wizard_config(
    load_balancer_id: uuid.UUID, payload: LoadBalancerConfig, db: DBSession, _: AdminOnly
) -> LoadBalancerConfigPreview:
    """Genera el script de una configuración sin guardarla ni modificar el equipo."""
    lb = _get_active_load_balancer(db, load_balancer_id)
    state = _read_state_or_502(lb)
    if not state["supported"]:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"El asistente solo admite RouterOS 7 (el equipo tiene {state['ros_version'] or 'una versión desconocida'})",
        )
    errors, warnings = check_against_device(payload, state)

    gateways = {c["interface"]: c["gateway"] for c in state["dhcp_clients"]}
    wan_links = []
    for link in payload.wan_links:
        data = link.model_dump()
        if link.mode == "dhcp":
            data["gateway"] = gateways.get(link.interface)
            if not data["gateway"]:
                data["gateway"] = "<gateway-dhcp>"
                warnings.append(f"{link.interface} aún no tiene gateway DHCP: se completará al aplicar")
        wan_links.append(WanLinkDC(**data))

    script = ""
    if not errors:
        try:
            plan = build_network_plan(payload, state, "vista-previa")
            script = build_wizard_script(payload, wan_links, plan).text
            removed = [f"Se quitará {r.label} (creado antes por ISPSETUP)" for r in plan.removals]
            warnings.extend(removed)
        except ScriptBuilderError as exc:
            errors.append(str(exc))

    return LoadBalancerConfigPreview(
        ros_version=state["ros_version"], script=script, errors=errors, warnings=warnings,
    )


@router.get("/{load_balancer_id}/lan-details")
def get_lan_details_endpoint(load_balancer_id: uuid.UUID, db: DBSession, _: CurrentUser) -> list[dict]:
    """Estado en vivo de cada LAN: IP, servidor DHCP (si existe) y clientes que más consumen."""
    lb = db.get(LoadBalancer, load_balancer_id)
    if not lb or not lb.active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Balanceador no encontrado")
    interfaces = [link["interface"] for link in (lb.lan_links or [])]
    if not interfaces:
        return []
    try:
        return get_lan_details(lb, interfaces)
    except Exception as exc:
        logger.warning("No se pudo consultar el detalle de LAN de %s: %s", lb.name, exc)
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail="No se pudo consultar el balanceador") from exc



def _record_script_run(
    db: DBSession,
    lb: LoadBalancer,
    *,
    origin: str,
    algorithm: str | None,
    source: str,
    success: bool,
    output: str | None,
    current_user,
) -> LoadBalancerScriptRun:
    run = LoadBalancerScriptRun(
        load_balancer_id=lb.id,
        origin=origin,
        algorithm=algorithm,
        source=source,
        success=success,
        output=output,
        executed_by_id=current_user.id,
        executed_by_name=current_user.name,
    )
    db.add(run)
    lb.last_script_source = source
    lb.last_script_applied_at = datetime.now(UTC)
    lb.last_script_status = "success" if success else "error"
    db.commit()
    db.refresh(run)
    return run


def _apply_wizard(db: Session, lb: LoadBalancer, current_user) -> LoadBalancerScriptApplyResult:
    try:
        config = LoadBalancerConfig(algorithm=lb.algorithm, wan_links=lb.wan_links or [], **lb.network_config)
    except ValidationError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"La configuración guardada no es válida: {exc.errors()[0]['msg']}",
        ) from exc
    state = _read_state_or_502(lb)
    if not state["supported"]:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="El asistente solo admite RouterOS 7")
    errors, _ = check_against_device(config, state)
    if errors:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=". ".join(errors))

    output = None
    try:
        source = apply_wizard_config(lb, config, state).text
        lb.last_applied_config = {
            "algorithm": lb.algorithm, "wan_links": lb.wan_links,
            "lan_links": lb.lan_links or [], "network_config": lb.network_config,
        }
    except ScriptBuilderError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc
    except LoadBalancerScriptError as exc:
        source, output = getattr(exc, "source", ""), str(exc)

    success = output is None
    _record_script_run(
        db, lb, origin="template", algorithm=lb.algorithm,
        source=source, success=success, output=output, current_user=current_user,
    )
    log_event(
        db, AuditAction.APPLY_LOAD_BALANCER_SCRIPT,
        entity_type="LoadBalancer", entity_id=lb.id, entity_name=lb.name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Configuración del asistente aplicada" if success else "Configuración del asistente fallida",
                            algorithm=lb.algorithm, success=success, error=output),
    )
    return LoadBalancerScriptApplyResult(
        success=success,
        message="Configuración aplicada correctamente" if success else "No se pudo aplicar la configuración",
        source=source,
        output=output,
    )


@router.post("/{load_balancer_id}/apply-template", response_model=LoadBalancerScriptApplyResult)
def apply_balancing_template(
    load_balancer_id: uuid.UUID, db: DBSession, current_user: AdminOnly
) -> LoadBalancerScriptApplyResult:
    """
    Genera el script RouterOS según el algoritmo y los enlaces WAN ya guardados
    (ver PUT .../balancing) y lo aplica en el balanceador.

    Si la configuración se guardó con el asistente se aplica completa (red y balanceo),
    con reversión automática.
    """
    lb = _get_active_load_balancer(db, load_balancer_id)
    if lb.network_config:
        return _apply_wizard(db, lb, current_user)
    if not lb.wan_links or len(lb.wan_links) < 2:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Configura al menos 2 enlaces WAN antes de aplicar una plantilla de balanceo",
        )

    wan_links = [WanLinkDC(**link) for link in lb.wan_links]
    try:
        wan_links = resolve_dhcp_gateways(lb, wan_links)
        built = build_script(lb.algorithm, wan_links, [lnk["interface"] for lnk in (lb.lan_links or [])])
    except LoadBalancerScriptError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    except ScriptBuilderError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc

    try:
        apply_built_script(lb, built)
    except LoadBalancerScriptError as exc:
        _record_script_run(
            db, lb, origin="template", algorithm=lb.algorithm,
            source=built.text, success=False, output=str(exc), current_user=current_user,
        )
        log_event(
            db, AuditAction.APPLY_LOAD_BALANCER_SCRIPT,
            entity_type="LoadBalancer", entity_id=lb.id, entity_name=lb.name,
            user_id=current_user.id, user_name=current_user.name,
            detail=audit_detail("Plantilla de balanceo fallida", algorithm=lb.algorithm, success=False, error=str(exc)),
        )
        return LoadBalancerScriptApplyResult(
            success=False,
            message="No se pudo aplicar la plantilla en el balanceador",
            source=built.text,
            output=str(exc),
        )

    lb.last_applied_config = {"algorithm": lb.algorithm, "wan_links": lb.wan_links, "lan_links": lb.lan_links or []}
    _record_script_run(
        db, lb, origin="template", algorithm=lb.algorithm,
        source=built.text, success=True, output=None, current_user=current_user,
    )
    log_event(
        db, AuditAction.APPLY_LOAD_BALANCER_SCRIPT,
        entity_type="LoadBalancer", entity_id=lb.id, entity_name=lb.name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Plantilla de balanceo aplicada", algorithm=lb.algorithm, success=True),
    )
    return LoadBalancerScriptApplyResult(
        success=True,
        message="Plantilla de balanceo aplicada correctamente",
        source=built.text,
    )


@router.get("/{load_balancer_id}/script-runs", response_model=list[LoadBalancerScriptRunRead])
def list_script_runs(
    load_balancer_id: uuid.UUID, db: DBSession, _: CurrentUser, limit: int = 50
) -> list:
    lb = db.get(LoadBalancer, load_balancer_id)
    if not lb:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Balanceador no encontrado")
    return (
        db.query(LoadBalancerScriptRun)
        .filter(LoadBalancerScriptRun.load_balancer_id == load_balancer_id)
        .order_by(LoadBalancerScriptRun.created_at.desc())
        .limit(limit)
        .all()
    )


@router.get("/{load_balancer_id}/port-events", response_model=list[LoadBalancerPortEventRead])
def list_port_events(
    load_balancer_id: uuid.UUID,
    db: DBSession,
    _: CurrentUser,
    limit: int = Query(100, ge=1, le=500),
    interface: str | None = None,
) -> list:
    """Historial de cambios de estado de puertos (enlace caído/restablecido, deshabilitado/habilitado)."""
    lb = db.get(LoadBalancer, load_balancer_id)
    if not lb:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Balanceador no encontrado")
    query = db.query(LoadBalancerPortEvent).filter(LoadBalancerPortEvent.load_balancer_id == load_balancer_id)
    if interface:
        query = query.filter(LoadBalancerPortEvent.interface_name == interface)
    return query.order_by(LoadBalancerPortEvent.created_at.desc()).limit(limit).all()


@router.get("/{load_balancer_id}/connection-events")
def list_connection_events(
    load_balancer_id: uuid.UUID,
    db: DBSession,
    _: CurrentUser,
    limit: int = Query(100, ge=1, le=500),
) -> list[dict]:
    """Historial de conexiones, desconexiones y caídas/recuperaciones de WAN del balanceador (más recientes primero)."""
    lb = db.get(LoadBalancer, load_balancer_id)
    if not lb:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Balanceador no encontrado")
    rows = (
        db.query(AuditLog)
        .filter(
            AuditLog.entity_type == "LoadBalancer",
            AuditLog.entity_id == str(load_balancer_id),
            AuditLog.action.in_([
                AuditAction.LOAD_BALANCER_ONLINE,
                AuditAction.LOAD_BALANCER_OFFLINE,
                AuditAction.LOAD_BALANCER_WAN_DOWN,
                AuditAction.LOAD_BALANCER_WAN_UP,
            ]),
        )
        .order_by(AuditLog.created_at.desc())
        .limit(limit)
        .all()
    )
    return [
        {"id": str(r.id), "action": r.action, "detail": r.detail or {}, "created_at": r.created_at.isoformat()}
        for r in rows
    ]


@router.get("/{load_balancer_id}/interfaces", response_model=list[LoadBalancerInterfaceRead])
async def get_load_balancer_interfaces(load_balancer_id: uuid.UUID, db: DBSession, _: CurrentUser) -> list:
    """
    Devuelve el último snapshot de TODAS las interfaces del balanceador (estado
    up/down, consumo acumulado, tasa bps actual), cacheado en Redis por la tarea
    Celery `poll_lb_interfaces` (cada 5s). Lista vacía si aún no se ha sondeado.
    """
    lb = db.get(LoadBalancer, load_balancer_id)
    if not lb or not lb.active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Balanceador no encontrado")

    cached = await redis_client.get(f"{LB_INTERFACES_PREFIX}{load_balancer_id}")
    if cached is None:
        return []
    return json.loads(cached)


@router.get("/{load_balancer_id}/logs")
def get_load_balancer_logs(
    load_balancer_id: uuid.UUID,
    db: DBSession,
    _: AdminOrTechnician,
    limit: int = 100,
) -> dict:
    """
    Últimas entradas del log del sistema RouterOS del balanceador.
    Solo disponible cuando el balanceador tiene Debug activo en sus credenciales API.
    """
    lb = db.get(LoadBalancer, load_balancer_id)
    if not lb or not lb.active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Balanceador no encontrado")
    if not lb.api_debug:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="El balanceador no tiene Debug activo")

    try:
        with router_pool.connect_to(lb) as api_conn:
            raw = list(api_conn("/log/print"))
    except RouterConnectionError as e:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=str(e)) from e
    return {"logs": raw[-limit:] if len(raw) > limit else raw, "total": len(raw)}


@router.get("/{load_balancer_id}/stats/resources")
def get_load_balancer_resources_history(
    load_balancer_id: uuid.UUID, db: DBSession, _: AdminOrTechnician, period: str = "24h",
) -> dict:
    """CPU, memoria, disco, temperatura, DHCP y latencia del balanceador: valores actuales y serie del periodo."""
    from app.models.load_balancer_resource_sample import LoadBalancerResourceSample
    from app.services.router.resources import (
        PERIOD_DELTA,
        read_lb_resources,
        request_fresh_sample,
        resolve_ping_target,
    )

    if period not in PERIOD_DELTA:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Periodo no válido")
    lb = db.get(LoadBalancer, load_balancer_id)
    if not lb or not lb.active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Balanceador no encontrado")
    request_fresh_sample(db, "load_balancer", LoadBalancerResourceSample, LoadBalancerResourceSample.load_balancer_id, load_balancer_id)
    return read_lb_resources(db, load_balancer_id, period, target=resolve_ping_target(lb))


@router.get("/{load_balancer_id}/stats", response_model=LoadBalancerStats)
def get_load_balancer_stats(
    load_balancer_id: uuid.UUID,
    db: DBSession,
    _: CurrentUser,
    period: str = Query("24h", alias="range", pattern="^(1h|24h|7d|30d|month|custom)$"),
    start: datetime | None = None,
    end: datetime | None = None,
) -> dict:
    """
    Tráfico, consumo y disponibilidad de las interfaces configuradas en un periodo.
    Lee solo la base de datos: funciona aunque el equipo esté sin conexión.
    """
    lb = db.get(LoadBalancer, load_balancer_id)
    if not lb or not lb.active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Balanceador no encontrado")
    try:
        return build_stats(db, lb, period, datetime.now(UTC), start, end)
    except StatsRangeError as e:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(e)) from e


@router.websocket("/ws/{load_balancer_id}")
async def websocket_lb_traffic_endpoint(
    websocket: WebSocket,
    load_balancer_id: uuid.UUID,
    token: str | None = Query(None),
    db: Session = Depends(get_db),
):
    """
    WebSocket que retransmite en tiempo real el snapshot de interfaces del
    balanceador, publicado por la tarea Celery `poll_lb_interfaces` en Redis
    Pub/Sub. Mismo patrón que traffic_api.websocket_traffic_endpoint.
    """
    await websocket.accept()

    if not token:
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
        return

    try:
        payload = decode_token(token)
        if payload.get("type") != "access":
            await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
            return

        user_id_str = payload.get("sub")
        if not user_id_str:
            await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
            return

        user_id = uuid.UUID(user_id_str)
        user = db.query(User).filter(User.id == user_id, User.active == True).first()
        if not user:
            await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
            return

        if user.role not in ("admin", "technician"):
            await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
            return
    except Exception as auth_err:
        logger.warning(f"Fallo de autenticación en WebSocket para balanceador {load_balancer_id}: {auth_err}")
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
        return

    channel_name = f"lb_traffic:{load_balancer_id}"
    pubsub = redis_client.pubsub()
    await pubsub.subscribe(channel_name)

    try:
        async for message in pubsub.listen():
            if message and message["type"] == "message":
                data = message["data"]
                if isinstance(data, bytes):
                    data = data.decode("utf-8")
                await websocket.send_text(data)
    except WebSocketDisconnect:
        logger.debug(f"Conexión WebSocket cerrada por el cliente para balanceador: {load_balancer_id}")
    except Exception as e:
        logger.error(f"Error en WebSocket de tráfico para balanceador {load_balancer_id}: {e}")
    finally:
        try:
            await pubsub.unsubscribe(channel_name)
            await pubsub.close()
        except Exception:
            pass
