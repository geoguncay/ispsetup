"""Clientes: listado, alta, edición, baja y exportación."""

import logging
import uuid
from datetime import datetime

from fastapi import APIRouter, HTTPException, status
from sqlalchemy.orm import Session, selectinload

from app.api.clients._helpers import (
    _enrich_client,
    _sync_client_ap_link,
    _validate_access_point,
)
from app.core import storage
from app.core.deps import AdminOrTechnician, DBSession
from app.core.security import decrypt_secret, encrypt_secret
from app.models.client import Client
from app.models.client_inventory import ClientInventoryItem
from app.models.client_plan import ClientPlan
from app.models.custom_service import CustomService
from app.models.inventory import InventoryItem
from app.models.plan import Plan
from app.models.pppoe_profile import PPPoEProfile
from app.models.pppoe_secret import PPPoESecret
from app.models.router import Router
from app.models.static_ip import StaticIP
from app.models.system_settings import SystemSettings
from app.schemas.client import (
    ClientCreate,
    ClientListResponse,
    ClientResponse,
    ClientUpdate,
)
from app.schemas.client_contract import BillingPreviewRequest, BillingPreviewResponse
from app.services import onboarding
from app.services.audit_service import AuditAction, audit_detail, log_event
from app.services.router.address_list import (
    get_clean_list_name,
    remove_ip_from_address_list,
    sync_ip_in_address_list,
)
from app.services.router.plan_params import plan_burst_kwargs
from app.services.router.pppoe import (
    disconnect_pppoe_session,
    remove_pppoe_secret_from_router,
    sync_pppoe_secret_in_router,
)
from app.services.router.queue import (
    get_clean_parent_name,
    remove_client_queue,
    sync_client_queue,
)
from app.services.traffic_ip_attribution import attribute_pending_ip

logger = logging.getLogger(__name__)

router = APIRouter()




@router.get("", response_model=ClientListResponse)
def list_clients(
    db: DBSession,
    _: AdminOrTechnician,
    router_id: uuid.UUID | None = None,
    access_point_id: uuid.UUID | None = None,
    plan_id: uuid.UUID | None = None,
    site_id: uuid.UUID | None = None,
    active: bool | None = None,
    retired: bool | None = None,
    access_method: str | None = None,
    medium: str | None = None,
    search: str | None = None,
    health_level: str | None = None,
    sort_by: str | None = None,
    sort_dir: str = "desc",
    skip: int = 0,
    limit: int = 10,
) -> ClientListResponse:
    """
    Lista clientes con filtros dinámicos (router, AP, plan, estado, tipo de conexión, búsqueda por texto, sitio)
    y paginación.
    """
    from app.services.client_export import apply_client_filters

    query = apply_client_filters(
        db.query(Client), router_id=router_id, access_point_id=access_point_id, plan_id=plan_id, site_id=site_id,
        active=active, retired=retired, access_method=access_method, medium=medium, search=search,
    )

    # Salud: último puntaje guardado. health_level = good | fair | poor | unknown (sin datos de red)
    # | at_risk (fair + poor) | none (sin puntaje todavía).
    from app.services.client_health import latest_health, latest_health_subquery
    health_sq = None
    if health_level or sort_by == "health":
        health_sq = latest_health_subquery()
        query = query.outerjoin(health_sq, health_sq.c.client_id == Client.id)
    if health_level == "at_risk":
        query = query.filter(health_sq.c.level.in_(["fair", "poor"]))
    elif health_level == "none":
        query = query.filter(health_sq.c.level.is_(None))
    elif health_level in ("good", "fair", "poor", "unknown"):
        query = query.filter(health_sq.c.level == health_level)
    elif health_level:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Nivel de salud no válido")

    # Ordenamiento dinámico
    sort_column = Client.created_at
    if sort_by == "health":
        sort_column = health_sq.c.score
    if sort_by == "last_name":
        sort_column = Client.last_name
    elif sort_by == "first_name":
        sort_column = Client.first_name
    elif sort_by == "full_name":
        sort_column = Client.full_name
    elif sort_by == "cedula":
        sort_column = Client.cedula
    elif sort_by == "email":
        sort_column = Client.email
    elif sort_by == "created_at":
        sort_column = Client.created_at
    elif sort_by == "access_method":
        sort_column = Client.access_method
    elif sort_by == "medium":
        sort_column = Client.medium
    elif sort_by == "active":
        from sqlalchemy import case
        sort_column = case(
            (Client.active == False, case(
                (Client.scheduled_reactivation.isnot(None), 3),
                else_=4,
            )),
            (Client.scheduled_suspension.isnot(None), 2),
            else_=1,
        )
    elif sort_by == "ip":
        from sqlalchemy.orm import aliased
        static_ip_alias = aliased(StaticIP)
        query = query.outerjoin(static_ip_alias, Client.id == static_ip_alias.client_id)
        sort_column = static_ip_alias.ip
    elif sort_by == "router":
        from sqlalchemy.orm import aliased
        router_alias = aliased(Router)
        query = query.outerjoin(router_alias, Client.router_id == router_alias.id)
        sort_column = router_alias.name
    elif sort_by == "plan":
        from sqlalchemy.orm import aliased
        client_plan_alias = aliased(ClientPlan)
        plan_alias = aliased(Plan)
        query = query.outerjoin(
            client_plan_alias,
            (Client.id == client_plan_alias.cliente_id) & (client_plan_alias.estado == "activo")
        ).outerjoin(plan_alias, client_plan_alias.plan_id == plan_alias.id)
        sort_column = plan_alias.name

    order = sort_column.asc() if sort_dir == "asc" else sort_column.desc()
    # Sin puntaje (cliente nuevo o sin calcular) siempre al final.
    query = query.order_by(order.nulls_last() if sort_by == "health" else order)

    total = query.count()
    items = query.options(
        selectinload(Client.connection_status),
        selectinload(Client.access_point),
    ).offset(skip).limit(limit).all()

    healths = latest_health(db, [c.id for c in items])
    enriched_items = [_enrich_client(item, db) for item in items]
    for data in enriched_items:
        h = healths.get(data["id"])
        data["health"] = h
    return ClientListResponse(items=enriched_items, total=total)



@router.post("/preview-billing", response_model=BillingPreviewResponse)
def preview_client_billing(payload: BillingPreviewRequest, db: DBSession, current_user: AdminOrTechnician) -> dict:
    """Resumen del alta calculado con la facturación real: mensualidad con y sin promoción, primera factura
    (prorrateo, descuento, instalación), factura de instalación aparte, la siguiente y la permanencia."""
    try:
        return onboarding.billing_preview(db, payload, user=current_user)
    except onboarding.OnboardingError as e:
        raise HTTPException(status_code=e.status_code, detail=e.detail) from e



@router.post("", response_model=ClientResponse, status_code=status.HTTP_201_CREATED)
def create_client(payload: ClientCreate, db: DBSession, current_user: AdminOrTechnician) -> dict:
    """Crea un nuevo cliente. Opcionalmente asigna un plan inicial y sincroniza IP estática en MikroTik."""
    # Verificar que el router exista y esté activo
    r = db.get(Router, payload.router_id)
    if not r or not r.active:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="El router especificado no existe o está inactivo.",
        )

    last_name = (payload.last_name or "").strip()
    first_name = (payload.first_name or "").strip()
    name = (payload.full_name or f"{last_name} {first_name}".strip()).strip()
    if not name:
        name = f"{last_name} {first_name}".strip()

    # Verificar cédula única
    exists = db.query(Client).filter(Client.cedula == payload.cedula).first()
    if exists:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Ya existe un cliente registrado con la cédula {payload.cedula}.",
        )

    # Si se envía plan_id, verificar que exista
    if payload.plan_id:
        p = db.get(Plan, payload.plan_id)
        if not p:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="El plan especificado no existe.",
            )

    # Si es access_method static, validar IP
    if payload.access_method == "static":
        if not payload.ip:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="La dirección IP es obligatoria para conexiones con IP Estática.",
            )
        # Validar IP única en este router
        exists_ip = db.query(StaticIP).filter(
            StaticIP.router_id == payload.router_id,
            StaticIP.ip == payload.ip
        ).first()
        if exists_ip:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"La dirección IP {payload.ip} ya está asignada a otro cliente en este router.",
            )
    elif payload.access_method == "pppoe":
        if not payload.ppp_username:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="El usuario PPPoE es obligatorio para conexiones PPPoE.",
            )
        if not payload.ppp_password:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="La contraseña PPPoE es obligatoria para conexiones PPPoE.",
            )
        if not payload.plan_id:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="El plan es obligatorio para conexiones PPPoE.",
            )
        # Validar usuario único
        exists_user = db.query(PPPoESecret).filter(
            PPPoESecret.router_id == payload.router_id,
            PPPoESecret.ppp_username == payload.ppp_username
        ).first()
        if exists_user:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"El usuario PPPoE '{payload.ppp_username}' ya está asignado a otro cliente en este router.",
            )
        
        # Obtener el plan seleccionado
        plan = db.get(Plan, payload.plan_id)
        
        # Buscar o crear el PPPoEProfile local para este router y plan
        profile = db.query(PPPoEProfile).filter(
            PPPoEProfile.router_id == payload.router_id,
            PPPoEProfile.name == plan.name
        ).first()
        if not profile:
            profile = PPPoEProfile(
                name=plan.name,
                speed_down_mbps=plan.speed_down_mbps,
                speed_up_mbps=plan.speed_up_mbps,
                router_id=payload.router_id
            )
            db.add(profile)
            db.flush()

        # Asegurar perfil en MikroTik
        try:
            from app.services.router.pppoe import sync_pppoe_profile_in_router
            sync_pppoe_profile_in_router(r, plan)
        except Exception as e:
            db.rollback()
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"No se pudo configurar el perfil PPPoE en el router MikroTik. Error: {str(e)}"
            ) from e

    resolved_ap_id = _validate_access_point(db, payload.access_point_id) if payload.medium == "radio" else None

    client = Client(
        full_name=name,
        last_name=last_name,
        first_name=first_name,
        cedula=payload.cedula,
        phone=payload.phone,
        address=payload.address,
        latitude=payload.latitude,
        longitude=payload.longitude,
        router_id=payload.router_id,
        access_point_id=resolved_ap_id,
        access_method=payload.access_method,
        medium=payload.medium,
        active=True,
        email=payload.email,
        billing_start=payload.billing_start,
        billing_period_start_day=payload.billing_period_start_day,
        invoice_advance_days=payload.invoice_advance_days,
        billing_type=payload.billing_type,
        auto_approve_send=payload.auto_approve_send,
        stop_billing_when_suspended=payload.stop_billing_when_suspended,
        auto_apply_payment=payload.auto_apply_payment,
        use_auto_credit=payload.use_auto_credit,
        separate_proration=payload.separate_proration,
    )
    if payload.custom_service_ids:
        client.custom_services = db.query(CustomService).filter(CustomService.id.in_(payload.custom_service_ids)).all()
    if payload.created_at:
        client.created_at = payload.created_at
    db.add(client)
    db.flush()  # Generar ID del cliente antes de asociar el plan e IP / secreto
    if resolved_ap_id is not None:
        _sync_client_ap_link(db, client.id, resolved_ap_id)

    # Registrar equipos asignados del inventario
    if payload.inventory_items:
        for item_data in payload.inventory_items:
            inv_item = db.get(InventoryItem, item_data.inventory_item_id)
            if not inv_item:
                db.rollback()
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"El artículo de inventario con ID {item_data.inventory_item_id} no existe.",
                )
            assignment = ClientInventoryItem(
                client_id=client.id,
                inventory_item_id=item_data.inventory_item_id,
                quantity=item_data.quantity,
                serial_number=item_data.serial_number,
                mac=item_data.mac,
                ip_address=None if item_data.uses_client_ip else item_data.ip_address,
                uses_client_ip=item_data.uses_client_ip,
                snmp_enabled=item_data.snmp_enabled,
                notes=item_data.notes,
            )
            db.add(assignment)

    # Crear el registro del plan inicial si se especificó
    if payload.plan_id:
        client_plan = ClientPlan(
            cliente_id=client.id,
            plan_id=payload.plan_id,
            fecha_inicio=datetime.now(),
            estado="activo",
        )
        db.add(client_plan)

    # Promoción e instalación del alta (antes de tocar MikroTik: si algo no cuadra, no queda nada a medias)
    signup_discount = signup_installation = separate_invoice = None
    if payload.promotion_id or payload.installation:
        db.flush()
        cfg = db.query(SystemSettings).first() or SystemSettings()
        try:
            signup_discount, signup_installation, separate_invoice = onboarding.apply_signup_terms(
                db, client, db.get(Plan, payload.plan_id) if payload.plan_id else None, cfg,
                promotion_id=payload.promotion_id, installation=payload.installation, user=current_user,
            )
        except onboarding.OnboardingError as e:
            db.rollback()
            raise HTTPException(status_code=e.status_code, detail=e.detail) from e

    # Crear el registro de IP estática si se especificó
    if payload.access_method == "static" and payload.ip:
        static_ip = StaticIP(
            client_id=client.id,
            ip=payload.ip,
            mac=payload.mac,
            router_id=payload.router_id,
            notes=payload.notes_ip,
        )
        db.add(static_ip)
        # El tráfico observado antes del alta se atribuye desde el primer instante al cliente.
        db.flush()
        _, _, observed_mac = attribute_pending_ip(
            db, router_id=payload.router_id, ip=payload.ip,
            client_id=client.id, client_mac=static_ip.mac,
        )
        if not static_ip.mac and observed_mac:
            static_ip.mac = observed_mac
        
        # Sincronizar con el router síncronamente (address-list y cola simple)
        try:
            p = db.get(Plan, payload.plan_id) if payload.plan_id else None
            addr_list_name = get_clean_list_name(r.address_list or (p.address_list if p else None))
            sync_ip_in_address_list(r, payload.ip, client.full_name, list_name=addr_list_name)
            if p:
                sync_client_queue(
                    router=r,
                    client_name=client.full_name,
                    ip=payload.ip,
                    speed_up=p.speed_up_kbps,
                    speed_down=p.speed_down_kbps,
                    plan_name=p.name,
                    burst_threshold_up=p.burst_threshold_up_kbps,
                    burst_threshold_down=p.burst_threshold_down_kbps,
                    **plan_burst_kwargs(p),
                    parent=get_clean_parent_name(r.parent_queue or p.parent),
                )
        except Exception as e:
            db.rollback()
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"No se pudo registrar la IP o la cola en el router MikroTik. Verifique conectividad. Error: {str(e)}"
            ) from e

    # Crear el registro PPPoE si se especificó
    elif payload.access_method == "pppoe" and payload.ppp_username and payload.ppp_password:
        pppoe_sec = PPPoESecret(
            client_id=client.id,
            ppp_username=payload.ppp_username,
            ppp_password=encrypt_secret(payload.ppp_password),
            profile_id=profile.id,
            router_id=payload.router_id,
        )
        db.add(pppoe_sec)
        
        # Sincronizar con el router
        try:
            sync_pppoe_secret_in_router(
                router=r,
                username=payload.ppp_username,
                password=payload.ppp_password,
                profile_name=profile.name,
                client_name=client.full_name,
                disabled=False
            )
        except Exception as e:
            db.rollback()
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"No se pudo registrar el secreto PPPoE en el router MikroTik. Verifique conectividad. Error: {str(e)}"
            ) from e

    db.commit()
    db.refresh(client)

    log_event(
        db, AuditAction.CREATE_CLIENT,
        entity_type="Client", entity_id=str(client.id), entity_name=client.full_name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail(
            "Cliente creado", access_method=client.access_method,
            router=client.router.name if client.router else None,
            plan_id=payload.plan_id,
            promotion=signup_discount.name if signup_discount else None,
            installation=signup_installation.name if signup_installation else None,
            installation_charged=float(signup_installation.charged_amount) if signup_installation else None,
            installation_price_reason=signup_installation.price_change_reason if signup_installation else None,
            installation_invoice=str(separate_invoice.id) if separate_invoice else None,
        ),
    )

    return _enrich_client(client, db)



@router.get("/export/count")
def export_clients_count(
    db: DBSession,
    _: AdminOrTechnician,
    router_id: uuid.UUID | None = None,
    plan_id: uuid.UUID | None = None,
    site_id: uuid.UUID | None = None,
    active: bool | None = None,
    retired: bool | None = None,
    access_method: str | None = None,
    medium: str | None = None,
    search: str | None = None,
) -> dict:
    """Cuántos clientes coinciden con los filtros (para mostrarlo antes de exportar)."""
    from app.services.client_export import MAX_EXPORT_ROWS, apply_client_filters

    query = apply_client_filters(
        db.query(Client.id), router_id=router_id, plan_id=plan_id, site_id=site_id, active=active, retired=retired,
        access_method=access_method, medium=medium, search=search,
    )
    return {"count": query.count(), "max": MAX_EXPORT_ROWS}



@router.get("/export")
def export_clients(
    db: DBSession,
    current_user: AdminOrTechnician,
    format: str = "xlsx",
    detail: str = "basic",
    include_passwords: bool = False,
    router_id: uuid.UUID | None = None,
    plan_id: uuid.UUID | None = None,
    site_id: uuid.UUID | None = None,
    active: bool | None = None,
    retired: bool | None = None,
    access_method: str | None = None,
    medium: str | None = None,
    search: str | None = None,
):
    """Exporta clientes a Excel o CSV con los filtros de la lista. Las contraseñas PPPoE son solo para administradores."""
    from fastapi.responses import Response

    from app.services import client_export as svc

    if format not in ("xlsx", "csv"):
        raise HTTPException(status_code=400, detail="El formato debe ser 'xlsx' o 'csv'.")
    if detail not in ("basic", "full"):
        raise HTTPException(status_code=400, detail="El detalle debe ser 'basic' o 'full'.")
    if include_passwords and current_user.role != "admin":
        raise HTTPException(status_code=403, detail="Solo un administrador puede exportar contraseñas PPPoE.")

    query = svc.apply_client_filters(
        db.query(Client), router_id=router_id, plan_id=plan_id, site_id=site_id, active=active, retired=retired,
        access_method=access_method, medium=medium, search=search,
    )
    total = query.count()
    if total > svc.MAX_EXPORT_ROWS:
        raise HTTPException(
            status_code=413,
            detail=f"La exportación supera {svc.MAX_EXPORT_ROWS} clientes ({total}). Aplica filtros para reducirla.",
        )
    columns, rows = svc.build_export_rows(db, query, detail, include_passwords)

    log_event(
        db, AuditAction.EXPORT_CLIENTS,
        entity_type="ClientExport", entity_id=uuid.uuid4(),
        entity_name="Exportación de clientes",
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail(
            "Exportación de clientes",
            count=len(rows), format=format, level=detail, include_passwords=include_passwords,
            filters={k: str(v) for k, v in {
                "router_id": router_id, "plan_id": plan_id, "site_id": site_id, "active": active,
                "access_method": access_method, "medium": medium, "search": search,
            }.items() if v not in (None, "")},
        ),
    )

    stamp = datetime.now().strftime("%Y%m%d_%H%M")
    if format == "csv":
        return Response(
            svc.to_csv_bytes(columns, rows), media_type="text/csv; charset=utf-8",
            headers={"Content-Disposition": f'attachment; filename="clientes_{stamp}.csv"'},
        )
    return Response(
        svc.to_xlsx_bytes(columns, rows),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="clientes_{stamp}.xlsx"'},
    )



@router.get("/{client_id}", response_model=ClientResponse)
def get_client(client_id: uuid.UUID, db: DBSession, _: AdminOrTechnician) -> dict:
    """Obtiene el detalle de un cliente."""
    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")
    return _enrich_client(client, db)



def _apply_static_access_change(
    db: Session,
    client: Client,
    update_data: dict,
    *,
    new_router_id: uuid.UUID | None,
    old_ip: str | None,
    old_router: Router | None,
    old_router_id: uuid.UUID | None,
) -> None:
    """Aplica el acceso estático: IP en address-list, colas y limpieza de PPPoE en el router."""
    ip_val = update_data.get("ip") if "ip" in update_data else old_ip
    if not ip_val:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="La dirección IP es obligatoria para conexiones estáticas.",
        )
    # Validar IP única en el router de destino
    if "ip" in update_data or "router_id" in update_data:
        exists_ip = db.query(StaticIP).filter(
            StaticIP.router_id == new_router_id,
            StaticIP.ip == ip_val,
            StaticIP.client_id != client.id
        ).first()
        if exists_ip:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"La dirección IP {ip_val} ya está asignada a otro cliente en este router.",
            )
    new_router = db.get(Router, new_router_id)
    # Remover IP anterior si cambió de IP o de router
    if old_ip and (old_ip != ip_val or old_router_id != new_router_id):
        try:
            remove_ip_from_address_list(old_router, old_ip)
        except Exception as e:
            logger.warning(f"No se pudo remover la IP anterior en MikroTik: {e}")
        try:
            remove_client_queue(old_router, old_ip)
        except Exception as e:
            logger.warning(f"No se pudo remover la cola anterior en MikroTik: {e}")
    # Guardar en base de datos
    if client.static_ip:
        client.static_ip.ip = ip_val
        client.static_ip.mac = update_data.get("mac", client.static_ip.mac)
        client.static_ip.router_id = new_router_id
        client.static_ip.notes = update_data.get("notes_ip", client.static_ip.notes)
    else:
        client.static_ip = StaticIP(
            client_id=client.id,
            ip=ip_val,
            mac=update_data.get("mac"),
            router_id=new_router_id,
            notes=update_data.get("notes_ip"),
        )
    # Sincronizar o remover IP / queue en el router MikroTik según estado activo
    new_active_state = update_data.get("active", client.active)
    if new_active_state:
        try:
            active_client_plan = (
                db.query(ClientPlan)
                .filter(ClientPlan.cliente_id == client.id, ClientPlan.estado == "activo")
                .first()
            )
            p = active_client_plan.plan if active_client_plan else None
            addr_list_name = get_clean_list_name(new_router.address_list or (p.address_list if p else None))
            sync_ip_in_address_list(new_router, ip_val, update_data.get("full_name", client.full_name), list_name=addr_list_name)
            if p:
                sync_client_queue(
                    router=new_router,
                    client_name=update_data.get("full_name", client.full_name),
                    ip=ip_val,
                    speed_up=p.speed_up_kbps,
                    speed_down=p.speed_down_kbps,
                    plan_name=p.name,
                    burst_threshold_up=p.burst_threshold_up_kbps,
                    burst_threshold_down=p.burst_threshold_down_kbps,
                    **plan_burst_kwargs(p),
                    parent=get_clean_parent_name(new_router.parent_queue or p.parent),
                )
        except Exception as e:
            db.rollback()
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"Error al sincronizar con el router MikroTik: {str(e)}"
            ) from e
    else:
        try:
            if old_ip:
                remove_ip_from_address_list(old_router, old_ip)
                remove_client_queue(old_router, old_ip)
            if ip_val != old_ip:
                remove_ip_from_address_list(new_router, ip_val)
                remove_client_queue(new_router, ip_val)
        except Exception as e:
            logger.warning(f"No se pudo remover la IP o cola en MikroTik al desactivar cliente: {e}")


@router.put("/{client_id}", response_model=ClientResponse)
def update_client(
    client_id: uuid.UUID, payload: ClientUpdate, db: DBSession, current_user: AdminOrTechnician
) -> dict:
    """Edita datos básicos de un cliente y sincroniza cambios de IP/Router en MikroTik."""
    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")

    update_data = payload.model_dump(exclude_unset=True)

    if "full_name" in update_data:
        client.full_name = update_data.pop("full_name")
    elif "last_name" in update_data or "first_name" in update_data:
        last_name = update_data.get("last_name", client.last_name) or ""
        first_name = update_data.get("first_name", client.first_name) or ""
        client.full_name = f"{last_name} {first_name}".strip()

    # Validar cédula única si cambia
    if "cedula" in update_data and update_data["cedula"] != client.cedula:
        exists = db.query(Client).filter(Client.cedula == update_data["cedula"]).first()
        if exists:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Ya existe un cliente registrado con la cédula {update_data['cedula']}.",
            )

    # Validar router si cambia
    if "router_id" in update_data and update_data["router_id"] != client.router_id:
        r = db.get(Router, update_data["router_id"])
        if not r or not r.active:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="El router especificado no existe o está inactivo.",
            )

    old_ip = client.static_ip.ip if client.static_ip else None
    old_router = client.router
    old_router_id = client.router_id
    new_router_id = update_data.get("router_id", client.router_id)
    new_access_method = update_data.get("access_method", client.access_method)

    # Si el access_method cambia a pppoe y tenía una IP estática, removerla de MikroTik y BD
    if new_access_method == "pppoe" and client.static_ip:
        try:
            remove_ip_from_address_list(client.router, client.static_ip.ip)
        except Exception as e:
            logger.warning(f"No se pudo remover la IP en MikroTik al cambiar a PPPoE: {e}")
        try:
            remove_client_queue(client.router, client.static_ip.ip)
        except Exception as e:
            logger.warning(f"No se pudo remover la cola en MikroTik al cambiar a PPPoE: {e}")
        db.delete(client.static_ip)

    # Si el access_method cambia a static y tenía un secreto PPPoE, removerlo de MikroTik y BD
    if new_access_method == "static" and client.pppoe_secret:
        try:
            remove_pppoe_secret_from_router(client.router, client.pppoe_secret.ppp_username)
        except Exception as e:
            logger.warning(f"No se pudo remover el secreto PPPoE en MikroTik al cambiar a Estática: {e}")
        db.delete(client.pppoe_secret)

    # Si es static o cambia a static, validar y sincronizar IP
    if new_access_method == "static":
        _apply_static_access_change(
            db,
            client,
            update_data,
            new_router_id=new_router_id,
            old_ip=old_ip,
            old_router=old_router,
            old_router_id=old_router_id,
        )
        db.flush()
        assigned_ip = client.static_ip.ip if client.static_ip else None
        if assigned_ip:
            _, _, observed_mac = attribute_pending_ip(
                db, router_id=client.static_ip.router_id, ip=assigned_ip,
                client_id=client.id, client_mac=client.static_ip.mac,
            )
            if not client.static_ip.mac and observed_mac:
                client.static_ip.mac = observed_mac

    # Si es pppoe o cambia a pppoe, validar y sincronizar secreto
    elif new_access_method == "pppoe":
        user_val = update_data.get("ppp_username") or (client.pppoe_secret.ppp_username if client.pppoe_secret else None)
        pass_val = update_data.get("ppp_password") or (decrypt_secret(client.pppoe_secret.ppp_password) if client.pppoe_secret else None)

        if not user_val:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="El usuario PPPoE es obligatorio para conexiones PPPoE.",
            )
        if not pass_val:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="La contraseña PPPoE es obligatoria para conexiones PPPoE.",
            )

        # Validar usuario único en el router de destino
        if "ppp_username" in update_data or "router_id" in update_data:
            exists_user = db.query(PPPoESecret).filter(
                PPPoESecret.router_id == new_router_id,
                PPPoESecret.ppp_username == user_val,
                PPPoESecret.client_id != client.id
            ).first()
            if exists_user:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"El usuario PPPoE '{user_val}' ya está asignado a otro cliente en este router.",
                )

        # Obtener el plan activo del cliente para configurar el perfil PPPoE
        active_client_plan = (
            db.query(ClientPlan)
            .filter(ClientPlan.cliente_id == client.id, ClientPlan.estado == "activo")
            .first()
        )
        if not active_client_plan:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="El cliente debe tener un plan activo para configurar una conexión PPPoE.",
            )
        plan = active_client_plan.plan

        # Buscar o crear el PPPoEProfile local para este router y plan
        profile = db.query(PPPoEProfile).filter(
            PPPoEProfile.router_id == new_router_id,
            PPPoEProfile.name == plan.name
        ).first()
        if not profile:
            profile = PPPoEProfile(
                name=plan.name,
                speed_down_mbps=plan.speed_down_mbps,
                speed_up_mbps=plan.speed_up_mbps,
                router_id=new_router_id
            )
            db.add(profile)
            db.flush()

        perf_id = profile.id
        new_router = db.get(Router, new_router_id)

        # Asegurar perfil en MikroTik
        try:
            from app.services.router.pppoe import sync_pppoe_profile_in_router
            sync_pppoe_profile_in_router(new_router, plan)
        except Exception as e:
            db.rollback()
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"No se pudo configurar el perfil PPPoE en el router MikroTik. Error: {str(e)}"
            ) from e

        new_router = db.get(Router, new_router_id)

        # Remover secreto anterior si cambió de usuario o de router
        old_user = client.pppoe_secret.ppp_username if client.pppoe_secret else None
        if old_user and (old_user != user_val or old_router_id != new_router_id):
            try:
                remove_pppoe_secret_from_router(old_router, old_user)
            except Exception as e:
                logger.warning(f"No se pudo remover el secreto PPPoE anterior en MikroTik: {e}")

        # Guardar en base de datos
        if client.pppoe_secret:
            client.pppoe_secret.ppp_username = user_val
            if "ppp_password" in update_data:
                client.pppoe_secret.ppp_password = encrypt_secret(update_data["ppp_password"])
            client.pppoe_secret.profile_id = perf_id
            client.pppoe_secret.router_id = new_router_id
        else:
            client.pppoe_secret = PPPoESecret(
                client_id=client.id,
                ppp_username=user_val,
                ppp_password=encrypt_secret(pass_val),
                profile_id=perf_id,
                router_id=new_router_id,
            )

        # Sincronizar secreto PPPoE en el router MikroTik según estado activo
        new_active_state = update_data.get("active", client.active)
        if new_active_state:
            try:
                sync_pppoe_secret_in_router(
                    router=new_router,
                    username=user_val,
                    password=pass_val,
                    profile_name=profile.name,
                    client_name=update_data.get("full_name", client.full_name),
                    disabled=False
                )
            except Exception as e:
                db.rollback()
                raise HTTPException(
                    status_code=status.HTTP_502_BAD_GATEWAY,
                    detail=f"Error al sincronizar con el router MikroTik: {str(e)}"
                ) from e
        else:
            try:
                sync_pppoe_secret_in_router(
                    router=new_router,
                    username=user_val,
                    password=pass_val,
                    profile_name=profile.name,
                    client_name=update_data.get("full_name", client.full_name),
                    disabled=True
                )
                disconnect_pppoe_session(new_router, user_val)
            except Exception as e:
                logger.warning(f"No se pudo deshabilitar/desconectar la sesión PPPoE en MikroTik: {e}")

    # Actualizar campos básicos
    new_medium = update_data.get("medium", client.medium)
    sync_ap = False
    if new_medium != "radio":
        if client.access_point_id is not None or "access_point_id" in update_data:
            update_data["access_point_id"] = None
            sync_ap = True
    elif "access_point_id" in update_data:
        update_data["access_point_id"] = _validate_access_point(db, update_data["access_point_id"])
        sync_ap = True

    for field, value in update_data.items():
        if field not in ("ip", "mac", "notes_ip", "ppp_username", "ppp_password", "profile_id", "custom_service_ids", "inventory_items"):
            setattr(client, field, value)

    if sync_ap:
        _sync_client_ap_link(db, client.id, client.access_point_id)

    if "last_name" in update_data or "first_name" in update_data:
        client.full_name = f"{client.last_name} {client.first_name}".strip()

    if "custom_service_ids" in update_data:
        if update_data["custom_service_ids"]:
            client.custom_services = db.query(CustomService).filter(CustomService.id.in_(update_data["custom_service_ids"])).all()
        else:
            client.custom_services = []

    if "inventory_items" in update_data:
        # Reemplazar toda la lista de equipos asignados
        for existing in client.inventory_items:
            db.delete(existing)
        db.flush()
        for item_data in (update_data["inventory_items"] or []):
            inv_item = db.get(InventoryItem, item_data["inventory_item_id"])
            if not inv_item:
                db.rollback()
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"El artículo de inventario con ID {item_data['inventory_item_id']} no existe.",
                )
            assignment = ClientInventoryItem(
                client_id=client.id,
                inventory_item_id=item_data["inventory_item_id"],
                quantity=item_data.get("quantity", 1),
                serial_number=item_data.get("serial_number"),
                mac=item_data.get("mac"),
                ip_address=None if item_data.get("uses_client_ip") else item_data.get("ip_address"),
                uses_client_ip=bool(item_data.get("uses_client_ip")),
                snmp_enabled=bool(item_data.get("snmp_enabled")),
                notes=item_data.get("notes"),
            )
            db.add(assignment)

    db.commit()
    db.refresh(client)

    log_event(
        db, AuditAction.UPDATE_CLIENT,
        entity_type="Client", entity_id=client.id, entity_name=client.full_name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail(
            "Cliente actualizado",
            fields_changed=sorted(payload.model_fields_set),
            access_method=client.access_method,
            router=client.router.name if client.router else None,
        ),
    )

    return _enrich_client(client, db)



@router.delete("/{client_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_client(client_id: uuid.UUID, db: DBSession, current_user: AdminOrTechnician) -> None:
    """
    Elimina un cliente de la base de datos (hard-delete).
    Remueve su IP estática del router.
    """
    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")

    if client.static_ip:
        try:
            remove_ip_from_address_list(client.router, client.static_ip.ip)
        except Exception as e:
            logger.warning(f"No se pudo remover la IP en MikroTik al borrar cliente: {e}")
        try:
            remove_client_queue(client.router, client.static_ip.ip)
        except Exception as e:
            logger.warning(f"No se pudo remover la cola en MikroTik al borrar cliente: {e}")

    if client.access_method == "pppoe" and client.pppoe_secret:
        try:
            remove_pppoe_secret_from_router(client.router, client.pppoe_secret.ppp_username)
        except Exception as e:
            logger.warning(f"No se pudo remover el secreto PPPoE en MikroTik al borrar cliente: {e}")

    client_name = client.full_name
    client_detail = {
        "cedula": client.cedula,
        "access_method": client.access_method,
        "router": client.router.name if client.router else None,
    }
    db.delete(client)
    db.commit()
    storage.delete_owner_documents(client_id)
    log_event(
        db, AuditAction.DELETE_CLIENT,
        entity_type="Client", entity_id=client_id, entity_name=client_name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Cliente eliminado", **client_detail),
    )
