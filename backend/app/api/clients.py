"""
Endpoints CRUD de Clientes, historial de planes y asignación de planes.
"""
import ipaddress
import re
import uuid
import logging
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, File, HTTPException, Query, Response, UploadFile, status
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session, selectinload

from app.services.router.plan_params import plan_burst_kwargs
from app.core.deps import AdminOnly, AdminOrTechnician, CurrentUser, DBSession
from app.models.client import Client
from app.models.plan import Plan
from app.models.router import Router
from app.models.client_plan import ClientPlan
from app.models.static_ip import StaticIP
from app.models.payment import ClientPayment
from app.models.ticket import ClientTicket
from app.models.client_document import ClientDocument
from app.models.suspension_log import SuspensionLog
from app.models.pppoe_secret import PPPoESecret
from app.models.pppoe_profile import PPPoEProfile
from app.models.invoice import Invoice, periodic_clause
from app.models.custom_service import CustomService
from app.models.inventory import InventoryItem
from app.models.client_inventory import ClientInventoryItem
from app.models.map_topology import MapAccessPoint, MapLink
from app.models.system_settings import SystemSettings
from app.services.billing_cycle import (
    advance_period,
    billing_day_for,
    compute_invoice_amount,
    compute_plan_change_proration,
    current_period_bounds,
    client_plan_amount,
    item_price,
    generate_invoice_for_client,
    oldest_pending_period,
    oldest_unpaid_period,
    period_bounds_for,
    resolve_due_date,
)
from app.services.plan_change import apply_plan_change
from app.services.router.pppoe import (
    sync_pppoe_secret_in_router,
    remove_pppoe_secret_from_router,
    disconnect_pppoe_session,
)
from app.core.security import encrypt_secret, decrypt_secret
from app.services.router.address_list import (
    sync_ip_in_address_list,
    remove_ip_from_address_list,
    suspend_ip_in_firewall,
    unsuspend_ip_in_firewall,
    get_clean_list_name,
)
from app.services.router.queue import (
    sync_client_queue,
    remove_client_queue,
    toggle_client_queue,
    get_clean_parent_name,
)
from app.schemas.client import (
    ClientConnectionStatus,
    ClientCreate,
    ClientListResponse,
    ClientPlanResponse,
    ClientResponse,
    ClientUpdate,
    InvoicePeriodPreview,
    NextInvoicePreview,
    PlanChangePreview,
    PlanChangeResult,
    SuspensionLogResponse,
)
from app.schemas.payment import PaymentResponse
from app.schemas.ticket import TicketCreate, TicketResponse
from app.schemas.client_document import ClientDocumentResponse
from app.core import storage
from app.core.config import settings
from app.schemas.traffic import TrafficResponse
from app.schemas.invoice import InvoiceResponse
from app.services import onboarding, reconnection
from app.schemas.client_contract import BillingPreviewRequest, BillingPreviewResponse
from app.services.discounts import discounts_lost_by
from app.services.audit_service import AuditAction, audit_detail, log_event

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/clients", tags=["clients"])


def _is_in_the_past(dt: datetime) -> bool:
    """
    Compara una fecha con el momento actual de forma segura frente a zonas horarias:
    el navegador del usuario envía la fecha ya convertida a UTC (con offset), mientras
    que el reloj del servidor puede estar en cualquier zona horaria local. Normalizamos
    ambos lados a UTC antes de comparar para evitar falsos "la fecha ya pasó".
    """
    if dt.tzinfo is not None:
        return dt.astimezone(timezone.utc) <= datetime.now(timezone.utc)
    return dt <= datetime.now()


def _enrich_client(client: Client, db: Session) -> dict:
    """Enriquece el modelo Client con información de su plan activo, el router y la IP estática."""
    data = ClientResponse.model_validate(client).model_dump()

    # Buscar plan activo (estado == 'activo')
    active_client_plan = (
        db.query(ClientPlan)
        .filter(ClientPlan.cliente_id == client.id, ClientPlan.estado == "activo")
        .first()
    )

    if active_client_plan and active_client_plan.plan:
        data["plan_activo"] = active_client_plan.plan
    else:
        data["plan_activo"] = None

    if client.router:
        data["router_name"] = client.router.name
        data["site_id"] = client.router.site_id
        data["site_name"] = client.router.site_name
    else:
        data["router_name"] = None
        data["site_id"] = None
        data["site_name"] = None

    data["access_point_name"] = client.access_point_name

    # Static IP
    if client.static_ip:
        data["static_ip"] = client.static_ip
    else:
        data["static_ip"] = None

    # PPPoE Secret
    if client.pppoe_secret:
        try:
            decrypted_password = decrypt_secret(client.pppoe_secret.ppp_password)
        except Exception:
            decrypted_password = "[Error al descifrar]"

        data["pppoe_secret"] = {
            "id": client.pppoe_secret.id,
            "client_id": client.pppoe_secret.client_id,
            "router_id": client.pppoe_secret.router_id,
            "ppp_username": client.pppoe_secret.ppp_username,
            "profile_id": client.pppoe_secret.profile_id,
            "ppp_password": decrypted_password,
            "created_at": client.pppoe_secret.created_at,
            "updated_at": client.pppoe_secret.updated_at,
        }
    else:
        data["pppoe_secret"] = None

    # Equipos de inventario asignados
    inventory_items = []
    for assignment in client.inventory_items:
        item = assignment.inventory_item
        inventory_items.append({
            "id": assignment.id,
            "inventory_item_id": assignment.inventory_item_id,
            "quantity": assignment.quantity,
            "serial_number": assignment.serial_number,
            "mac": assignment.mac,
            # Con "usa la IP del cliente" se muestra siempre la IP vigente de la conexión.
            "ip_address": (
                client.static_ip.ip
                if assignment.uses_client_ip and client.static_ip
                else assignment.ip_address
            ),
            "uses_client_ip": assignment.uses_client_ip,
            "snmp_enabled": assignment.snmp_enabled,
            "notes": assignment.notes,
            "assigned_at": assignment.assigned_at,
            "item_name": item.name if item else None,
            "item_code": item.code if item else None,
            "item_model": item.model if item else None,
            "item_category": item.category if item else None,
        })
    data["inventory_items"] = inventory_items
    data["connection_status"] = _connection_status(client)

    return data


# Más de esto sin una ronda del worker de presencia (cada 60 s) = datos viejos.
CONNECTION_STATUS_STALE_AFTER = timedelta(minutes=5)


def _connection_status(client: Client) -> dict | None:
    status = client.connection_status
    if status is None:
        return None
    data = ClientConnectionStatus.model_validate(status).model_dump()
    checked_at = status.checked_at if status.checked_at.tzinfo else status.checked_at.replace(tzinfo=timezone.utc)
    data["stale"] = datetime.now(timezone.utc) - checked_at > CONNECTION_STATUS_STALE_AFTER
    return data


def _validate_access_point(db: Session, ap_id: uuid.UUID | None) -> uuid.UUID | None:
    if ap_id is None:
        return None
    ap = db.get(MapAccessPoint, ap_id)
    if not ap or not ap.active:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="El punto de acceso (AP) especificado no existe o está inactivo.",
        )
    return ap.id


def _sync_client_ap_link(db: Session, client_id: uuid.UUID, ap_id: uuid.UUID | None) -> None:
    """Mantiene sincronizado el enlace en MapLink (ap -> client) con `Client.access_point_id`."""
    existing_links = (
        db.query(MapLink)
        .filter(
            ((MapLink.source_type == "ap") & (MapLink.target_type == "client") & (MapLink.target_id == client_id))
            | ((MapLink.target_type == "ap") & (MapLink.source_type == "client") & (MapLink.source_id == client_id))
        )
        .all()
    )
    already_linked = False
    for link in existing_links:
        link_ap_id = link.source_id if link.source_type == "ap" else link.target_id
        if ap_id is not None and link_ap_id == ap_id and not already_linked:
            already_linked = True
        else:
            db.delete(link)
    if ap_id is not None and not already_linked:
        db.add(MapLink(
            kind="ap",
            source_type="ap",
            source_id=ap_id,
            target_type="client",
            target_id=client_id,
        ))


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
        raise HTTPException(status_code=e.status_code, detail=e.detail)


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
            )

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
            raise HTTPException(status_code=e.status_code, detail=e.detail)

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
            )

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
            )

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
                )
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
            )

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
                )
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


@router.get("/{client_id}/plans", response_model=list[ClientPlanResponse])
def get_client_plan_history(
    client_id: uuid.UUID, db: DBSession, _: AdminOrTechnician
) -> list[ClientPlan]:
    """Obtiene el historial de planes de un cliente."""
    # Verificar que el cliente exista
    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")

    return (
        db.query(ClientPlan)
        .filter(ClientPlan.cliente_id == client_id)
        .order_by(ClientPlan.fecha_inicio.desc(), ClientPlan.estado.asc())
        .all()
    )


@router.get("/{client_id}/plan-change-preview", response_model=PlanChangePreview)
def preview_plan_change(
    client_id: uuid.UUID, plan_id: uuid.UUID, db: DBSession, _: AdminOrTechnician
) -> PlanChangePreview:
    """
    Calcula, sin aplicar nada, el detalle de cambiar al cliente al plan `plan_id`:
    plan actual vs. nuevo, días restantes del periodo de facturación vigente, y el
    monto del ajuste que se generaría con cada modo ("immediate"/"next_period").
    Usado por los modales de cambio de plan para mostrar el cálculo antes de confirmar.
    """
    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")

    new_plan = db.get(Plan, plan_id)
    if not new_plan:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Plan no encontrado")

    current_client_plan = (
        db.query(ClientPlan)
        .filter(ClientPlan.cliente_id == client_id, ClientPlan.estado == "activo")
        .first()
    )
    old_plan = current_client_plan.plan if current_client_plan else None

    cfg = db.query(SystemSettings).first() or SystemSettings()
    now = datetime.now()
    period_start, period_end = current_period_bounds(client, cfg, now)

    new_plan_effective_price = item_price(new_plan, cfg.fiscal_tax_rate)

    old_plan_effective_price = None
    if old_plan:
        old_plan_effective_price = client_plan_amount(client, old_plan, cfg.fiscal_tax_rate, now)
        immediate_adjustment_amount, days_remaining, days_in_period = compute_plan_change_proration(
            old_plan_effective_price, new_plan_effective_price, client, cfg, now
        )
    else:
        immediate_adjustment_amount = 0.0
        days_remaining = 0
        days_in_period = max((period_end - period_start).days, 1)

    return PlanChangePreview(
        old_plan=old_plan,
        new_plan=new_plan,
        is_same_plan=bool(old_plan and old_plan.id == new_plan.id),
        days_remaining=days_remaining,
        days_in_period=days_in_period,
        period_start=period_start,
        period_end=period_end,
        immediate_adjustment_amount=immediate_adjustment_amount,
        next_period_amount=new_plan_effective_price,
        old_plan_amount=old_plan_effective_price,
        discounts_lost=[d.name for d in discounts_lost_by(db, client.id, new_plan)]
        if not (old_plan and old_plan.id == new_plan.id) else [],
    )


@router.post("/{client_id}/assign-plan", response_model=PlanChangeResult)
def assign_client_plan(
    client_id: uuid.UUID, plan_id: uuid.UUID, db: DBSession, current_user: AdminOrTechnician,
    mode: str = "immediate",
) -> PlanChangeResult:
    """
    Asigna un nuevo plan a un cliente, con dos modos quando ya tiene un plan activo:

    - "immediate": aplica el cambio ahora mismo (cancela el plan activo anterior,
      sincroniza MikroTik y activa el nuevo). Si el cliente ya tenía un plan activo
      distinto, genera además una factura de ajuste prorrateada por los días que
      quedan del periodo de facturación vigente (puede ser un cargo o un crédito).
    - "next_period": el cliente conserva su plan y velocidad actuales; el cambio
      queda guardado como pendiente y se aplica automáticamente justo antes de
      generar su próxima factura mensual (sin prorrateo: se factura el plan nuevo
      completo desde ese periodo). Requiere que el cliente ya tenga un plan activo.
    """
    from app.services.plan_assignment import PlanAssignmentError, assign_plan

    if mode not in ("immediate", "next_period"):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="El modo debe ser 'immediate' o 'next_period'.")

    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")

    if client.terminated_at is not None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="El cliente está dado de baja.")
    new_plan = db.get(Plan, plan_id)
    if not new_plan:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Plan no encontrado")

    try:
        result = assign_plan(db, client, new_plan, mode)
    except PlanAssignmentError as e:
        raise HTTPException(status_code=e.status_code, detail=e.detail)

    if mode == "next_period":
        log_event(
            db, AuditAction.ASSIGN_PLAN,
            entity_type="Client", entity_id=str(client_id), entity_name=client.full_name,
            user_id=current_user.id, user_name=current_user.name,
            detail={"plan_name": new_plan.name, "plan_id": str(plan_id), "type": "schedule_next_period"},
        )
        return PlanChangeResult(mode="next_period", message=result.message)

    log_event(
        db, AuditAction.ASSIGN_PLAN,
        entity_type="Client", entity_id=str(client_id), entity_name=client.full_name,
        user_id=current_user.id, user_name=current_user.name,
        detail={"plan_name": new_plan.name, "plan_id": str(plan_id), "adjustment_amount": result.adjustment_amount},
    )
    return PlanChangeResult(
        mode="immediate",
        message=result.message,
        adjustment_invoice_id=result.adjustment_invoice.id if result.adjustment_invoice else None,
        adjustment_amount=result.adjustment_amount,
    )


@router.delete("/{client_id}/pending-plan-change")
def cancel_pending_plan_change(
    client_id: uuid.UUID, db: DBSession, current_user: CurrentUser,
) -> dict:
    """Cancela un cambio de plan programado ("al iniciar nuevo periodo"), dejando el plan actual sin cambios futuros."""
    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")
    if not client.pending_plan_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="El cliente no tiene ningún cambio de plan programado.")

    pending_plan_name = client.pending_plan.name if client.pending_plan else None
    client.pending_plan_id = None
    client.pending_plan_requested_at = None
    db.commit()

    log_event(
        db, AuditAction.ASSIGN_PLAN,
        entity_type="Client", entity_id=str(client_id), entity_name=client.full_name,
        user_id=current_user.id, user_name=current_user.name,
        detail={"type": "cancel_scheduled_plan_change", "plan_name": pending_plan_name},
    )

    return {"detail": "Cambio de plan programado cancelado correctamente."}


@router.post("/{client_id}/sync-router")
def sync_client_router(client_id: uuid.UUID, db: DBSession, current_user: AdminOrTechnician) -> dict:
    """Sincroniza manualmente la dirección IP estática y la cola de ancho de banda en el MikroTik."""
    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")
    if not client.active:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="El cliente está inactivo.")
    if client.access_method != "static" or not client.static_ip:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="El cliente no posee IP estática activa.")

    active_client_plan = (
        db.query(ClientPlan)
        .filter(ClientPlan.cliente_id == client.id, ClientPlan.estado == "activo")
        .first()
    )

    try:
        p = active_client_plan.plan if active_client_plan else None
        addr_list_name = get_clean_list_name(client.router.address_list or (p.address_list if p else None))
        sync_ip_in_address_list(client.router, client.static_ip.ip, client.full_name, list_name=addr_list_name)
        if p:
            sync_client_queue(
                router=client.router,
                client_name=client.full_name,
                ip=client.static_ip.ip,
                speed_up=p.speed_up_kbps,
                speed_down=p.speed_down_kbps,
                plan_name=p.name,
                burst_threshold_up=p.burst_threshold_up_kbps,
                burst_threshold_down=p.burst_threshold_down_kbps,
                **plan_burst_kwargs(p),
                parent=get_clean_parent_name(client.router.parent_queue or p.parent),
            )
        log_event(
            db, AuditAction.SYNC_CLIENT,
            entity_type="Client", entity_id=client.id, entity_name=client.full_name,
            user_id=current_user.id, user_name=current_user.name,
            detail=audit_detail(
                "Cliente sincronizado con el router",
                router=client.router.name, ip=client.static_ip.ip,
                plan=p.name if p else None,
            ),
        )
        return {"status": "success", "message": "Sincronización de IP y cola exitosa en el router MikroTik."}
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Fallo al contactar el router MikroTik: {str(e)}"
        )


@router.post("/{client_id}/toggle-queue")
def toggle_client_queue_endpoint(
    client_id: uuid.UUID,
    disabled: bool,
    db: DBSession,
    current_user: AdminOrTechnician
) -> dict:
    """Habilita o desactiva la cola simple del cliente en MikroTik."""
    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")
    if client.access_method != "static" or not client.static_ip:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="El cliente no posee IP estática configurada."
        )

    try:
        toggle_client_queue(client.router, client.static_ip.ip, disabled)
        log_event(
            db, AuditAction.TOGGLE_QUEUE,
            entity_type="Client", entity_id=str(client_id), entity_name=client.full_name,
            user_id=current_user.id, user_name=current_user.name,
            detail={"disabled": disabled, "ip": client.static_ip.ip},
        )
        return {
            "status": "success",
            "message": f"Cola {'deshabilitada' if disabled else 'habilitada'} exitosamente en MikroTik."
        }
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Fallo al actualizar el estado de la cola en MikroTik: {str(e)}"
        )


@router.post("/{client_id}/suspend", response_model=SuspensionLogResponse)
def suspend_client(
    client_id: uuid.UUID,
    reason: str,
    db: DBSession,
    current_user: CurrentUser,
    reactivate_at: datetime | None = None,
) -> SuspensionLog:
    """
    Suspende a un cliente:
    - Cambia estado a inactivo (client.active = False).
    - Cambia estado del plan activo a 'suspendido'.
    - Agrega IP a address-list 'suspendidos' en MikroTik (si es static).
    - Deshabilita la cola simple en MikroTik (si es static).
    - Crea un registro en SuspensionLog.
    - Si se indica reactivate_at, programa la reactivación automática a esa fecha.
    """
    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")
    if client.terminated_at is not None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="El cliente está dado de baja.")
    if not client.active:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="El cliente ya está suspendido o inactivo.")
    if reactivate_at is not None and _is_in_the_past(reactivate_at):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="La fecha de reactivación debe ser futura.")

    # 1. Actualizar estado del cliente y su plan
    client.active = False
    client.scheduled_reactivation = reactivate_at

    active_plan = (
        db.query(ClientPlan)
        .filter(ClientPlan.cliente_id == client.id, ClientPlan.estado == "activo")
        .first()
    )
    if active_plan:
        active_plan.estado = "suspendido"

    # 2. Lógica de MikroTik (si es static y tiene IP, o pppoe con secret)
    if client.access_method == "static" and client.static_ip:
        try:
            suspend_ip_in_firewall(client.router, client.static_ip.ip, client.full_name)
            toggle_client_queue(client.router, client.static_ip.ip, disabled=True)
        except Exception as e:
            db.rollback()
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"Fallo al aplicar suspensión en MikroTik: {str(e)}"
            )
    elif client.access_method == "pppoe" and client.pppoe_secret:
        try:
            password_dec = decrypt_secret(client.pppoe_secret.ppp_password)
            profile_name = client.pppoe_secret.profile.name if client.pppoe_secret.profile else "default"
            sync_pppoe_secret_in_router(
                router=client.router,
                username=client.pppoe_secret.ppp_username,
                password=password_dec,
                profile_name=profile_name,
                client_name=client.full_name,
                disabled=True
            )
            disconnect_pppoe_session(client.router, client.pppoe_secret.ppp_username)
        except Exception as e:
            db.rollback()
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"Fallo al aplicar suspensión en MikroTik para cuenta PPPoE: {str(e)}"
            )

    # 3. Crear registro de log
    log = SuspensionLog(
        client_id=client.id,
        reason=reason,
        suspended_at=datetime.now(),
        user_id=current_user.id
    )
    db.add(log)
    db.commit()
    db.refresh(log)

    log_event(
        db, AuditAction.SUSPEND_CLIENT,
        entity_type="Client", entity_id=str(client.id), entity_name=client.full_name,
        user_id=current_user.id, user_name=current_user.name,
        detail={"reason": reason, "reactivate_at": reactivate_at.isoformat() if reactivate_at else None},
    )

    return log


@router.post("/{client_id}/reactivate", response_model=SuspensionLogResponse)
def reactivate_client(
    client_id: uuid.UUID,
    db: DBSession,
    current_user: CurrentUser,
    waive_reconnection: bool = False,
    waive_reason: str | None = None,
) -> SuspensionLog:
    """
    Reactiva a un cliente suspendido:
    - Cambia estado a activo (client.active = True).
    - Cambia estado del plan suspendido de vuelta a 'activo'.
    - Remueve IP de address-list 'suspendidos' en MikroTik.
    - Habilita la cola simple en MikroTik.
    - Cierra el registro en SuspensionLog.
    - Si estaba suspendido por mora y el cargo por reconexión está activo, lo deja para la próxima
      factura mensual. Un administrador puede exonerarlo (`waive_reconnection`, con motivo).
    """
    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")
    if client.terminated_at is not None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="El cliente está dado de baja.")
    if client.active:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="El cliente ya está activo.")
    waive_reason = (waive_reason or "").strip() or None
    if waive_reconnection:
        if current_user.role != "admin":
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN, detail="Solo un administrador puede exonerar el cargo por reconexión."
            )
        if not waive_reason:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST, detail="Indica el motivo para exonerar el cargo por reconexión."
            )
    reconnection_charge = reconnection.charge_on_reactivation(
        db, client, reconnection.open_suspension(db, client), user=current_user,
        waive_reason=waive_reason if waive_reconnection else None,
    )

    # 1. Actualizar estado
    client.active = True
    client.scheduled_reactivation = None

    suspended_plan = (
        db.query(ClientPlan)
        .filter(ClientPlan.cliente_id == client.id, ClientPlan.estado == "suspendido")
        .first()
    )
    if suspended_plan:
        suspended_plan.estado = "activo"

    # 2. Lógica de MikroTik (si es static y tiene IP, o pppoe con secret)
    if client.access_method == "static" and client.static_ip:
        try:
            unsuspend_ip_in_firewall(client.router, client.static_ip.ip)
            toggle_client_queue(client.router, client.static_ip.ip, disabled=False)
        except Exception as e:
            db.rollback()
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"Fallo al revertir suspensión en MikroTik: {str(e)}"
            )
    elif client.access_method == "pppoe" and client.pppoe_secret:
        try:
            password_dec = decrypt_secret(client.pppoe_secret.ppp_password)
            profile_name = client.pppoe_secret.profile.name if client.pppoe_secret.profile else "default"
            sync_pppoe_secret_in_router(
                router=client.router,
                username=client.pppoe_secret.ppp_username,
                password=password_dec,
                profile_name=profile_name,
                client_name=client.full_name,
                disabled=False
            )
        except Exception as e:
            db.rollback()
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"Fallo al reactivar cuenta PPPoE en MikroTik: {str(e)}"
            )

    # 3. Actualizar registro de log activo (el último con reactivated_at nula)
    log = (
        db.query(SuspensionLog)
        .filter(SuspensionLog.client_id == client.id, SuspensionLog.reactivated_at == None)
        .order_by(SuspensionLog.suspended_at.desc())
        .first()
    )
    if not log:
        # Si no había un log de suspensión activo por algún motivo, crear uno vacío para retornar
        log = SuspensionLog(
            client_id=client.id,
            reason="Reactivación sin log de suspensión previo",
            suspended_at=datetime.now(),
        )
        db.add(log)

    log.reactivated_at = datetime.now()
    log.user_id = current_user.id  # Usuario que reactiva
    db.commit()
    db.refresh(log)

    detail = None
    if reconnection_charge is not None:
        detail = {
            "reconnection_fee": float(reconnection_charge.amount),
            "reconnection_waived": reconnection_charge.status == "waived",
            "waive_reason": reconnection_charge.waive_reason,
        }
    log_event(
        db, AuditAction.ACTIVATE_CLIENT,
        entity_type="Client", entity_id=str(client.id), entity_name=client.full_name,
        user_id=current_user.id, user_name=current_user.name, detail=detail,
    )

    return log


@router.get("/{client_id}/reconnection-fee")
def get_reconnection_fee(client_id: uuid.UUID, db: DBSession, _: CurrentUser) -> dict:
    """Si reactivar ahora al cliente genera cargo por reconexión y de cuánto (para el diálogo de reactivar)."""
    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")
    return reconnection.preview(db, client)


@router.post("/{client_id}/defer-suspension")
def defer_client_suspension(
    client_id: uuid.UUID,
    defer_until: datetime,
    reason: str,
    db: DBSession,
    current_user: CurrentUser,
) -> dict:
    """
    Programa una suspensión futura para el cliente:
    - El cliente permanece activo.
    - Se guarda la fecha programada en scheduled_suspension.
    - El scheduler ejecutará la suspensión cuando llegue esa fecha.
    """
    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")
    if not client.active:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="El cliente ya está suspendido.")
    if _is_in_the_past(defer_until):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="La fecha de aplazamiento debe ser futura.")

    client.scheduled_suspension = defer_until
    client.scheduled_suspension_reason = reason
    db.commit()

    log_event(
        db, AuditAction.SUSPEND_CLIENT,
        entity_type="Client", entity_id=str(client.id), entity_name=client.full_name,
        user_id=current_user.id, user_name=current_user.name,
        detail={"reason": reason, "deferred_until": defer_until.isoformat(), "type": "deferral"},
    )

    return {"detail": "Suspensión programada correctamente.", "defer_until": defer_until.isoformat()}


@router.delete("/{client_id}/defer-suspension")
def cancel_deferred_suspension(
    client_id: uuid.UUID,
    db: DBSession,
    current_user: CurrentUser,
) -> dict:
    """Cancela una suspensión programada, dejando al cliente activo sin fecha de corte."""
    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")
    if not client.scheduled_suspension:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="El cliente no tiene ninguna suspensión programada.")

    client.scheduled_suspension = None
    client.scheduled_suspension_reason = None
    db.commit()

    log_event(
        db, AuditAction.ACTIVATE_CLIENT,
        entity_type="Client", entity_id=str(client.id), entity_name=client.full_name,
        user_id=current_user.id, user_name=current_user.name,
        detail={"type": "cancel_deferral"},
    )

    return {"detail": "Suspensión programada cancelada correctamente."}


@router.post("/{client_id}/scheduled-reactivation")
def schedule_reactivation(
    client_id: uuid.UUID,
    reactivate_at: datetime,
    db: DBSession,
    current_user: CurrentUser,
) -> dict:
    """
    Programa (o reprograma) la reactivación automática de un cliente que ya está suspendido:
    - El cliente permanece suspendido.
    - Se guarda la fecha en scheduled_reactivation.
    - La tarea process_scheduled_reactivations lo reactivará automáticamente al llegar esa fecha.
    """
    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")
    if client.active:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="El cliente no está suspendido.")
    if _is_in_the_past(reactivate_at):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="La fecha de reactivación debe ser futura.")

    client.scheduled_reactivation = reactivate_at
    db.commit()

    log_event(
        db, AuditAction.ACTIVATE_CLIENT,
        entity_type="Client", entity_id=str(client.id), entity_name=client.full_name,
        user_id=current_user.id, user_name=current_user.name,
        detail={"type": "schedule_reactivation", "reactivate_at": reactivate_at.isoformat()},
    )

    return {"detail": "Reactivación programada correctamente.", "reactivate_at": reactivate_at.isoformat()}


@router.delete("/{client_id}/scheduled-reactivation")
def cancel_scheduled_reactivation(
    client_id: uuid.UUID,
    db: DBSession,
    current_user: CurrentUser,
) -> dict:
    """Cancela la reactivación automática programada de un cliente suspendido, dejándolo suspendido indefinidamente."""
    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")
    if not client.scheduled_reactivation:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="El cliente no tiene ninguna reactivación programada.")

    client.scheduled_reactivation = None
    db.commit()

    log_event(
        db, AuditAction.SUSPEND_CLIENT,
        entity_type="Client", entity_id=str(client.id), entity_name=client.full_name,
        user_id=current_user.id, user_name=current_user.name,
        detail={"type": "cancel_scheduled_reactivation"},
    )

    return {"detail": "Reactivación programada cancelada correctamente."}


@router.get("/{client_id}/suspensions", response_model=list[SuspensionLogResponse])
def get_client_suspension_history(
    client_id: uuid.UUID,
    db: DBSession,
    _: AdminOrTechnician
) -> list[SuspensionLog]:
    """Obtiene el historial de suspensiones de un cliente."""
    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")

    return (
        db.query(SuspensionLog)
        .filter(SuspensionLog.client_id == client_id)
        .order_by(SuspensionLog.suspended_at.desc())
        .all()
    )


@router.get("/{client_id}/payments", response_model=list[PaymentResponse])
def get_client_payments(client_id: uuid.UUID, db: DBSession, _: AdminOrTechnician) -> list[ClientPayment]:
    """Obtiene el historial de pagos real del cliente ordenado por fecha de pago desc."""
    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")
        
    payments = (
        db.query(ClientPayment)
        .filter(ClientPayment.client_id == client_id)
        .order_by(ClientPayment.payment_date.desc())
        .all()
    )
    return payments


@router.get("/{client_id}/invoices", response_model=list[InvoiceResponse])
def get_client_invoices(client_id: uuid.UUID, db: DBSession, _: AdminOrTechnician) -> list[Invoice]:
    """Obtiene el historial de facturas emitidas al cliente ordenado por fecha de emisión desc."""
    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")
        
    invoices = (
        db.query(Invoice)
        .filter(Invoice.client_id == client_id)
        .order_by(Invoice.issue_date.desc())
        .all()
    )
    return invoices


@router.get("/{client_id}/next-invoice-preview", response_model=NextInvoicePreview)
def preview_client_next_invoice(client_id: uuid.UUID, db: DBSession, _: AdminOrTechnician) -> NextInvoicePreview:
    """
    Vista previa de Facturación Proyectada en el modal de cliente: cuál es la
    factura "actual" (el periodo más antiguo aún sin pagar, ya generada o no)
    y la proyección del periodo siguiente. Usa el mismo cálculo que la
    generación real (`compute_invoice_amount`, con prorrateo si corresponde),
    así el monto mostrado siempre coincide con el que produciría el botón
    "Generar Factura". No crea ni modifica nada.
    """
    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")

    active_client_plan = (
        db.query(ClientPlan)
        .filter(ClientPlan.cliente_id == client_id, ClientPlan.estado == "activo")
        .first()
    )
    if not active_client_plan or not active_client_plan.plan:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="El cliente no tiene un plan activo asignado.",
        )
    plan = active_client_plan.plan

    now = datetime.now()
    start_date = client.billing_start or client.created_at or now
    cfg = db.query(SystemSettings).first() or SystemSettings()

    now_key = (now.year, now.month)

    def _preview_for(period: str, estimated_issue_date: datetime) -> InvoicePeriodPreview:
        existing = (
            db.query(Invoice)
            .filter(Invoice.client_id == client_id, Invoice.period == period, Invoice.status != "cancelled", periodic_clause())
            .first()
        )
        if existing:
            return InvoicePeriodPreview(
                period=period, amount=float(existing.amount), due_date=existing.due_date,
                is_prorated=False, can_generate=False,
                invoice_id=existing.id, invoice_status=existing.status,
            )
        amount, is_prorated = compute_invoice_amount(client, plan, cfg, period)
        month, year = int(period[:2]), int(period[3:])
        # Nunca se puede generar un periodo futuro por adelantado, aunque no
        # tenga factura todavía (ej. cuando ya está todo pagado hasta hoy y
        # esto es solo la proyección del próximo periodo).
        can_generate = (year, month) <= now_key
        return InvoicePeriodPreview(
            period=period, amount=amount, due_date=resolve_due_date(estimated_issue_date, client, cfg),
            is_prorated=is_prorated, can_generate=can_generate,
        )

    current_period = oldest_unpaid_period(db, client_id, start_date, now)
    next_period = advance_period(current_period)
    next_month, next_year = int(next_period[:2]), int(next_period[3:])
    target_day = billing_day_for(client, cfg)
    next_period_start, _ = period_bounds_for(target_day, next_year, next_month)

    return NextInvoicePreview(
        plan_name=plan.name,
        current=_preview_for(current_period, now),
        next=_preview_for(next_period, next_period_start),
    )


@router.post("/{client_id}/generate-invoice", response_model=InvoiceResponse, status_code=status.HTTP_201_CREATED)
def generate_client_invoice(client_id: uuid.UUID, db: DBSession, current_user: AdminOrTechnician) -> Invoice:
    """
    Genera de forma manual e inmediata una factura para el cliente, sin esperar
    al día/hora configurados en Ajustes > Facturación.

    Usado por el botón "Generar Factura" de Facturación Proyectada, en el modal
    de edición del cliente. Requiere que el cliente tenga un plan activo
    asignado. Si tiene periodos atrasados sin facturar (ej. se le asignó el
    plan varios meses después de su fecha de alta/inicio de facturación),
    genera el más antiguo primero; solo se rechaza si el cliente ya tiene
    facturados todos los periodos hasta el actual inclusive.
    """
    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")

    active_client_plan = (
        db.query(ClientPlan)
        .filter(ClientPlan.cliente_id == client_id, ClientPlan.estado == "activo")
        .first()
    )
    if not active_client_plan or not active_client_plan.plan:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="El cliente no tiene un plan activo asignado.",
        )

    now = datetime.now()
    start_date = client.billing_start or client.created_at or now
    target_period = oldest_pending_period(db, client_id, start_date, now)

    existing_invoice = (
        db.query(Invoice)
        .filter(
            Invoice.client_id == client_id, Invoice.period == target_period,
            Invoice.status != "cancelled", periodic_clause(),
        )
        .first()
    )
    if existing_invoice:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"El cliente ya tiene una factura para el periodo {target_period}.",
        )

    cfg = db.query(SystemSettings).first() or SystemSettings()
    new_invoice = generate_invoice_for_client(db, client, active_client_plan.plan, cfg, now, period=target_period)
    db.commit()
    db.refresh(new_invoice)

    log_event(
        db, AuditAction.CREATE_INVOICE,
        entity_type="Invoice", entity_id=new_invoice.id,
        entity_name=f"Factura {new_invoice.period} · {client.full_name}",
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail(
            "Factura generada manualmente desde Facturación Proyectada",
            client=client.full_name, period=new_invoice.period, amount=new_invoice.amount,
        ),
    )
    return new_invoice


@router.get("/{client_id}/tickets", response_model=list[TicketResponse])
def get_client_tickets(client_id: uuid.UUID, db: DBSession, _: AdminOrTechnician) -> list[ClientTicket]:
    """Obtiene los tickets de soporte del cliente, sembrando un mock si está vacío."""
    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")
        
    tickets = db.query(ClientTicket).filter(ClientTicket.client_id == client_id).all()

    if not tickets:
        from datetime import datetime, timedelta
        t = ClientTicket(
            client_id=client_id,
            title="Intermitencia de señal por la tarde",
            description="El cliente reporta que la señal de internet se vuelve lenta e intermitente de 6 PM a 8 PM.",
            priority="medium",
            status="resolved",
            created_at=datetime.now() - timedelta(days=12),
            updated_at=datetime.now() - timedelta(days=10)
        )
        db.add(t)
        db.commit()
        tickets = [t]

    return tickets


@router.post("/{client_id}/tickets", response_model=TicketResponse, status_code=status.HTTP_201_CREATED)
def create_client_ticket(client_id: uuid.UUID, payload: TicketCreate, db: DBSession, current_user: AdminOrTechnician) -> ClientTicket:
    """Crea un nuevo ticket de soporte para el cliente."""
    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")

    ticket = ClientTicket(
        client_id=client_id,
        title=payload.title,
        description=payload.description,
        status="open",
    )
    db.add(ticket)
    db.commit()
    db.refresh(ticket)
    log_event(
        db, AuditAction.CREATE_TICKET,
        entity_type="Ticket", entity_id=ticket.id,
        entity_name=ticket.title,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail(
            "Ticket de soporte creado", client=client.full_name,
            priority=ticket.priority, status=ticket.status,
        ),
    )
    return ticket


# ── Documentos del cliente ────────────────────────────────────────────────────
# Extensión → tipo MIME. El tipo servido sale de aquí, nunca de lo que declare el cliente.
DOCUMENT_TYPES = {
    ".pdf": "application/pdf",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".doc": "application/msword",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".xls": "application/vnd.ms-excel",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".txt": "text/plain",
}


def _get_client_document(db: Session, client_id: uuid.UUID, document_id: uuid.UUID) -> ClientDocument:
    doc = db.get(ClientDocument, document_id)
    if not doc or doc.client_id != client_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Documento no encontrado")
    return doc


@router.get("/{client_id}/documents", response_model=list[ClientDocumentResponse])
def list_client_documents(client_id: uuid.UUID, db: DBSession, _: AdminOrTechnician) -> list[ClientDocument]:
    """Lista los documentos del cliente, el más reciente primero."""
    if not db.get(Client, client_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")
    return (
        db.query(ClientDocument)
        .filter(ClientDocument.client_id == client_id)
        .order_by(ClientDocument.created_at.desc())
        .all()
    )


@router.post("/{client_id}/documents", response_model=ClientDocumentResponse, status_code=status.HTTP_201_CREATED)
def upload_client_document(
    client_id: uuid.UUID, db: DBSession, current_user: AdminOrTechnician, file: UploadFile = File(...),
) -> ClientDocument:
    """Sube un documento del cliente (PDF, imagen, Office o texto; máximo DOCUMENT_MAX_BYTES)."""
    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")

    stored_path, size = storage.save_private_document(
        file.file,
        file.filename,
        owner_id=client_id,
        allowed_ext=tuple(DOCUMENT_TYPES),
        max_bytes=settings.DOCUMENT_MAX_BYTES,
    )
    ext = "." + stored_path.rsplit(".", 1)[-1]
    # Solo el nombre base: se descarta cualquier ruta que venga en el nombre original.
    display_name = (file.filename or f"documento{ext}").replace("\\", "/").rsplit("/", 1)[-1][:255]
    doc = ClientDocument(
        client_id=client_id,
        filename=display_name,
        stored_path=stored_path,
        content_type=DOCUMENT_TYPES[ext],
        size_bytes=size,
        uploaded_by=current_user.id,
    )
    try:
        db.add(doc)
        db.commit()
    except Exception:
        db.rollback()
        storage.delete_private_document(stored_path)
        raise
    db.refresh(doc)
    log_event(
        db, AuditAction.UPLOAD_CLIENT_DOCUMENT,
        entity_type="Client", entity_id=client_id, entity_name=client.full_name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Documento subido", filename=doc.filename, size_bytes=size),
    )
    return doc


@router.get("/{client_id}/documents/{document_id}/download")
def download_client_document(
    client_id: uuid.UUID, document_id: uuid.UUID, db: DBSession, _: AdminOrTechnician,
) -> FileResponse:
    """Descarga el documento. Siempre como adjunto, para que el navegador nunca lo ejecute."""
    doc = _get_client_document(db, client_id, document_id)
    path = storage.private_document_path(doc.stored_path)
    if path is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="El archivo ya no existe en el servidor")
    return FileResponse(
        path,
        media_type=doc.content_type,
        filename=doc.filename,
        content_disposition_type="attachment",
        headers={"X-Content-Type-Options": "nosniff"},
    )


@router.delete("/{client_id}/documents/{document_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_client_document(
    client_id: uuid.UUID, document_id: uuid.UUID, db: DBSession, current_user: AdminOrTechnician,
) -> None:
    """Elimina el documento (registro y archivo)."""
    doc = _get_client_document(db, client_id, document_id)
    client = db.get(Client, client_id)
    filename, stored_path = doc.filename, doc.stored_path
    db.delete(doc)
    db.commit()
    storage.delete_private_document(stored_path)
    log_event(
        db, AuditAction.DELETE_CLIENT_DOCUMENT,
        entity_type="Client", entity_id=client_id, entity_name=client.full_name if client else "",
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Documento eliminado", filename=filename),
    )


SNMP_RANGES = {"24h": timedelta(hours=24), "7d": timedelta(days=7)}


@router.get("/{client_id}/equipment-snmp")
def get_client_equipment_snmp(
    client_id: uuid.UUID, db: DBSession, _: AdminOrTechnician, range: str = "24h"
) -> dict:
    """Última lectura SNMP y serie de señal/CCQ/tasas de los equipos del cliente."""
    from app.models.equipment_snmp import EquipmentSnmpSample, EquipmentSnmpStatus
    from app.services.snmp.store import SAMPLE_FIELDS, equipment_ip

    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")
    if range not in SNMP_RANGES:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Rango no válido (24h o 7d)")
    cfg = db.query(SystemSettings).first()
    since = datetime.now(timezone.utc) - SNMP_RANGES[range]
    statuses = {s.ip: s for s in db.query(EquipmentSnmpStatus).filter(EquipmentSnmpStatus.client_id == client_id)}

    devices = []
    for item in client.inventory_items:
        if not item.snmp_enabled:
            continue
        ip = equipment_ip(item, client)
        st = statuses.get(ip) if ip else None
        samples = []
        if ip:
            rows = (
                db.query(EquipmentSnmpSample)
                .filter(EquipmentSnmpSample.client_id == client_id, EquipmentSnmpSample.ip == ip,
                        EquipmentSnmpSample.timestamp >= since)
                .order_by(EquipmentSnmpSample.timestamp)
                .all()
            )
            samples = [{"timestamp": r.timestamp, **{f: getattr(r, f) for f in SAMPLE_FIELDS}} for r in rows]
        devices.append({
            "inventory_assignment_id": item.id,
            "item_name": item.inventory_item.name if item.inventory_item else None,
            "ip": ip,
            "status": None if st is None else {
                c.name: getattr(st, c.name) for c in EquipmentSnmpStatus.__table__.columns if c.name != "client_id"
            },
            "samples": samples,
        })
    return {
        "enabled": bool(cfg and cfg.snmp_enabled and cfg.snmp_community_encrypted),
        "interval_minutes": (cfg.snmp_interval_minutes if cfg else None) or 5,
        "range": range,
        "devices": devices,
    }


def _stats_request(db, client_id: uuid.UUID, range_: str, start: datetime | None, end: datetime | None,
                   month: str | None):
    """(cliente, periodo, ahora) de las peticiones de estadísticas; `month` (AAAA-MM, mes local) manda."""
    from app.services import client_stats
    from app.services.router.stats import _local_timezone

    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")
    now = datetime.now(timezone.utc)
    try:
        if month:
            range_ = "custom"
            start, end = client_stats.month_bounds(month, _local_timezone(db))
        period = client_stats.resolve_period(range_, start, end, now)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc
    return client, period, now


@router.get("/{client_id}/stats")
def get_client_stats(
    client_id: uuid.UUID,
    db: DBSession,
    _: AdminOrTechnician,
    range: str = "30d",
    start: datetime | None = None,
    end: datetime | None = None,
    month: str | None = None,
) -> dict:
    """Estadísticas del cliente en el periodo: disponibilidad, calidad, radio, uso, pagos, soporte, salud y alertas."""
    from app.services import client_health

    client, period, now = _stats_request(db, client_id, range, start, end, month)
    return client_health.full_client_stats(db, client, period, now)


@router.get("/{client_id}/stats/compare")
def compare_client_stats(
    client_id: uuid.UUID,
    db: DBSession,
    _: AdminOrTechnician,
    range: str = "30d",
    start: datetime | None = None,
    end: datetime | None = None,
    month: str | None = None,
) -> dict:
    """El cliente frente a la mediana de los demás clientes de su router y de su plan."""
    from app.services import client_compare, client_stats

    client, period, _now = _stats_request(db, client_id, range, start, end, month)
    return client_compare.compare_client(db, client, period, client_stats.load_health_config(db))


@router.get("/{client_id}/stats/export")
def export_client_stats(
    client_id: uuid.UUID,
    db: DBSession,
    _: AdminOrTechnician,
    format: str = Query(default="pdf", pattern="^(pdf|xlsx)$"),
    range: str = "30d",
    start: datetime | None = None,
    end: datetime | None = None,
    month: str | None = None,
) -> Response:
    """Estadísticas del periodo en PDF o Excel (resumen, comparación, disponibilidad, cortes, calidad, radio, uso)."""
    from app.models.company import Company
    from app.services import client_compare, client_health, client_stats, client_stats_export
    from app.services.router.stats import _local_timezone

    client, period, now = _stats_request(db, client_id, range, start, end, month)
    stats = client_health.full_client_stats(db, client, period, now)
    compare = client_compare.compare_client(db, client, period, client_stats.load_health_config(db))
    tz = _local_timezone(db)
    if format == "pdf":
        buffer = client_stats_export.generate_pdf(client, stats, compare, tz, db.query(Company).first())
        media_type = "application/pdf"
    else:
        buffer = client_stats_export.generate_xlsx(client, stats, compare, tz)
        media_type = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    name = client_stats_export.filename(client, stats, tz, format)
    return Response(content=buffer.getvalue(), media_type=media_type,
                    headers={"Content-Disposition": f'attachment; filename="{name}"'})


@router.get("/{client_id}/traffic", response_model=TrafficResponse)
def get_client_traffic(client_id: uuid.UUID, db: DBSession, _: AdminOrTechnician) -> dict:
    """Obtiene el historial de consumo de tráfico mensual del cliente."""
    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")
        
    client_seed = sum(ord(c) for c in str(client_id))
    
    months = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio"]
    history = []
    
    for i, month in enumerate(months):
        base_down = 120 + ((client_seed + i * 37) % 150)
        base_up = 15 + ((client_seed * 2 + i * 13) % 40)
        
        history.append({
            "month": month,
            "down_gb": round(base_down, 2),
            "up_gb": round(base_up, 2)
        })

    return {
        "client_id": client_id,
        "history": history
    }


from app.schemas.client_import import ImportValidationResponse, BulkImportPayload
from app.schemas.bulk_plan_change import PlanChangeSpec
from app.schemas.bulk_migrate_router import MigrationSpec
from app.schemas.bulk_full_import import FullImportSpec


MAX_IMPORT_FILE_BYTES = 5 * 1024 * 1024
MAX_IMPORT_ROWS = 5000


def _xlsx_cell_to_str(value) -> str:
    """Convierte una celda de Excel a texto sin perder cédulas/teléfonos numéricos."""
    from datetime import date
    if value is None:
        return ""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    if isinstance(value, datetime):
        return value.date().isoformat() if value.time().replace(microsecond=0).isoformat() == "00:00:00" else value.isoformat(sep=" ")
    if isinstance(value, date):
        return value.isoformat()
    return str(value).strip()


@router.post("/import/parse")
async def parse_import_file(_: AdminOrTechnician, file: UploadFile = File(...)) -> dict:
    """Lee la primera hoja de un .xlsx y devuelve encabezados y filas como texto."""
    import io
    from openpyxl import load_workbook

    if not (file.filename or "").lower().endswith(".xlsx"):
        raise HTTPException(status_code=400, detail="Solo se admiten archivos .xlsx (o CSV).")
    content = await file.read(MAX_IMPORT_FILE_BYTES + 1)
    if len(content) > MAX_IMPORT_FILE_BYTES:
        raise HTTPException(status_code=413, detail="El archivo supera el máximo de 5 MB.")
    try:
        wb = load_workbook(io.BytesIO(content), read_only=True, data_only=True)
        ws = wb.worksheets[0]
        rows = [[_xlsx_cell_to_str(c) for c in r] for r in ws.iter_rows(values_only=True)]
        wb.close()
    except Exception:
        raise HTTPException(status_code=400, detail="No se pudo leer el archivo Excel. Verifica que no esté dañado ni protegido con contraseña.")
    rows = [r for r in rows if any(v != "" for v in r)]
    if not rows:
        raise HTTPException(status_code=400, detail="El archivo está vacío.")
    if len(rows) - 1 > MAX_IMPORT_ROWS:
        raise HTTPException(status_code=413, detail=f"El archivo supera el máximo de {MAX_IMPORT_ROWS} clientes por importación.")
    width = max(len(r) for r in rows)
    rows = [r + [""] * (width - len(r)) for r in rows]
    return {"headers": rows[0], "rows": rows[1:]}


@router.post("/import/validate", response_model=ImportValidationResponse)
def validate_import_data(
    payload: list[dict],
    db: DBSession,
    _: AdminOrTechnician,
    on_duplicate: str = "skip",
) -> ImportValidationResponse:
    """
    Valida un listado de filas JSON provenientes del CSV mapeado en el frontend.
    Verifica campos requeridos, duplicados de cédula, validez de cédula ecuatoriana,
    disponibilidad de IP o usuario PPPoE en el router, etc.
    """
    import uuid
    from app.schemas.client_import import ImportValidationResponse, CSVRowValidation
    from app.core.validators import normalize_person_name, validate_ecuadorian_cedula
    from app.models.router import Router
    from app.models.plan import Plan
    from app.models.static_ip import StaticIP
    from app.models.pppoe_secret import PPPoESecret

    def split_name_helper(full_name: str) -> tuple[str, str]:
        trimmed = (full_name or "").strip()
        if ',' in trimmed:
            parts = trimmed.split(',')
            return parts[0].strip(), ",".join(parts[1:]).strip()
        words = trimmed.split()
        if len(words) <= 1:
            return "", trimmed
        elif len(words) == 2:
            return words[1], words[0]
        elif len(words) == 3:
            return " ".join(words[1:]), words[0]
        else:
            middle = len(words) // 2
            return " ".join(words[middle:]), " ".join(words[:middle])

    rows_validation = []
    detected_routers = set()
    detected_plans = set()
    
    seen_cedulas = set()
    seen_ips = {}  # router_id/name -> set
    seen_ppp_users = {}  # router_id/name -> set

    for idx, row in enumerate(payload):
        errors = []
        warnings = []
        is_update = False
        
        last_name = row.get("apellidos", "").strip() if row.get("apellidos") else ""
        first_name = row.get("nombres", "").strip() if row.get("nombres") else ""

        if not last_name and not first_name and row.get("nombre"):
            last_name, first_name = split_name_helper(row.get("nombre"))

        last_name = normalize_person_name(last_name)
        first_name = normalize_person_name(first_name)
        name = f"{last_name} {first_name}".strip()
        row["nombre"] = name
        row["apellidos"] = last_name
        row["nombres"] = first_name
        cedula = row.get("cedula", "").strip() if row.get("cedula") else ""
        phone = row.get("telefono", "").strip() if row.get("telefono") else ""
        address = row.get("direccion", "").strip() if row.get("direccion") else ""
        access_method = row.get("tipo", "static").strip().lower() if row.get("tipo") else "static"
        medium = row.get("medio", "unspecified").strip().lower() if row.get("medio") else "unspecified"

        if not last_name:
            errors.append("Apellidos son requeridos.")
        if not first_name:
            errors.append("Nombres son requeridos.")
        if not cedula:
            errors.append("La cédula es requerida.")
        if not address:
            errors.append("La dirección es requerida.")

        row["tipo"] = access_method
        row["medio"] = medium

        if len(phone) > 40:
            errors.append("El teléfono no puede superar 40 caracteres.")
        if address and len(address) < 5:
            errors.append("La dirección debe tener al menos 5 caracteres.")
        if len(address) > 255:
            errors.append("La dirección no puede superar 255 caracteres.")
        if len(last_name) > 60 or len(first_name) > 60:
            errors.append("Apellidos y nombres no pueden superar 60 caracteres cada uno.")
        _email = (row.get("email") or "").strip()
        if _email and ("@" not in _email or len(_email) > 100):
            errors.append("El correo electrónico no es válido.")
        _day = str(row.get("dia_inicio_periodo") or "").strip()
        if _day and not (_day.isdigit() and 1 <= int(_day) <= 31):
            errors.append("El día de inicio de período debe ser un número entre 1 y 31.")
        _bs = str(row.get("inicio_facturacion") or "").strip()
        if _bs:
            try:
                datetime.fromisoformat(_bs)
            except ValueError:
                errors.append("La fecha de inicio de facturación debe tener formato AAAA-MM-DD.")

        if access_method not in ("static", "pppoe"):
            errors.append("El método de aprovisionamiento debe ser 'static' o 'pppoe'.")
        if medium not in ("radio", "fiber", "unspecified"):
            errors.append("El medio debe ser 'radio', 'fiber' o 'unspecified'.")

        if cedula:
            if not validate_ecuadorian_cedula(cedula):
                errors.append(f"La cédula o RUC '{cedula}' no es una cédula ecuatoriana válida.")
            elif cedula in seen_cedulas:
                errors.append(f"La cédula '{cedula}' está duplicada dentro del archivo de importación.")
            else:
                seen_cedulas.add(cedula)
                exists_cedula = db.query(Client).filter(Client.cedula == cedula).first()
                if exists_cedula and on_duplicate == "update":
                    is_update = True
                    row["accion"] = "actualizar"
                    warnings.append(f"Ya existe ({exists_cedula.full_name}): se actualizarán sus datos de contacto.")
                elif exists_cedula:
                    errors.append(f"La cédula '{cedula}' ya está registrada en el sistema (pertenece a {exists_cedula.full_name}).")

        router_raw = row.get("router", "").strip() if row.get("router") else ""
        plan_raw = row.get("plan", "").strip() if row.get("plan") else ""

        if router_raw:
            detected_routers.add(router_raw)
        else:
            errors.append("El router es requerido.")

        if plan_raw:
            detected_plans.add(plan_raw)

        router = None
        if router_raw:
            try:
                router_uuid = uuid.UUID(router_raw)
                router = db.get(Router, router_uuid)
            except ValueError:
                router = db.query(Router).filter(Router.name.ilike(router_raw)).first()

            if not router:
                errors.append(f"El router '{router_raw}' no existe en el sistema.")
            elif not router.active:
                errors.append(f"El router '{router.name}' está inactivo.")

        plan = None
        if plan_raw:
            try:
                plan_uuid = uuid.UUID(plan_raw)
                plan = db.get(Plan, plan_uuid)
            except ValueError:
                plan = db.query(Plan).filter(Plan.name.ilike(plan_raw)).first()
            
            if not plan:
                warnings.append(f"El plan '{plan_raw}' no fue encontrado. Se requerirá mapeo.")

        if router and not is_update and access_method == "static":
            ip = row.get("ip", "").strip() if row.get("ip") else ""
            mac = row.get("mac", "").strip() if row.get("mac") else ""
            if not ip:
                errors.append("La dirección IP es requerida para conexiones con IP Estática.")
            else:
                try:
                    ipaddress.ip_address(ip)
                except ValueError:
                    errors.append(f"La IP '{ip}' no tiene un formato válido.")
                router_key = str(router.id)
                if router_key not in seen_ips:
                    seen_ips[router_key] = set()

                if ip in seen_ips[router_key]:
                    errors.append(f"La IP '{ip}' está duplicada en este router dentro del archivo de importación.")
                else:
                    seen_ips[router_key].add(ip)
                    exists_ip = db.query(StaticIP).filter(
                        StaticIP.router_id == router.id,
                        StaticIP.ip == ip
                    ).first()
                    if exists_ip:
                        errors.append(f"La dirección IP '{ip}' ya está asignada a otro cliente en este router.")

            if mac and not re.fullmatch(r"([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}", mac):
                errors.append("La dirección MAC debe tener formato XX:XX:XX:XX:XX:XX.")

        elif router and not is_update and access_method == "pppoe":
            ppp_username = row.get("ppp_username", "").strip() if row.get("ppp_username") else ""
            ppp_password = row.get("ppp_password", "").strip() if row.get("ppp_password") else ""

            if not ppp_username:
                errors.append("El usuario PPPoE es requerido.")
            else:
                router_key = str(router.id)
                if router_key not in seen_ppp_users:
                    seen_ppp_users[router_key] = set()

                if ppp_username in seen_ppp_users[router_key]:
                    errors.append(f"El usuario PPPoE '{ppp_username}' está duplicado en este router dentro del archivo.")
                else:
                    seen_ppp_users[router_key].add(ppp_username)
                    exists_user = db.query(PPPoESecret).filter(
                        PPPoESecret.router_id == router.id,
                        PPPoESecret.ppp_username == ppp_username
                    ).first()
                    if exists_user:
                        errors.append(f"El usuario PPPoE '{ppp_username}' ya está asignado en este router.")

            if not ppp_password:
                errors.append("La contraseña PPPoE es requerida.")
            if not plan_raw:
                errors.append("El plan es obligatorio para conexiones PPPoE.")

        rows_validation.append(
            CSVRowValidation(
                index=idx,
                data=row,
                valid=len(errors) == 0,
                errors=errors,
                warnings=warnings
            )
        )

    valid_count = sum(1 for r in rows_validation if r.valid)
    return ImportValidationResponse(
        rows=rows_validation,
        total_rows=len(payload),
        valid_rows=valid_count,
        invalid_rows=len(payload) - valid_count,
        detected_routers=sorted(list(detected_routers)),
        detected_plans=sorted(list(detected_plans))
    )


MAX_IMPORT_JOB_ROWS = 5000


def _import_job_dict(job) -> dict:
    return {
        "id": str(job.id),
        "kind": job.kind,
        "status": job.status,
        "created_at": job.created_at.isoformat() if job.created_at else None,
        "finished_at": job.finished_at.isoformat() if job.finished_at else None,
        "total": job.total,
        "processed": job.processed,
        "imported_count": job.imported_count,
        "updated_count": job.updated_count,
        "failed_count": job.failed_count,
        "sync_pending_count": job.sync_pending_count,
        "params": {k: v for k, v in (job.params or {}).items() if k != "results"},
        "has_results": bool((job.params or {}).get("results")),
        "failures": job.failures if job.status in ("done", "failed") else [],
        "error": job.error,
    }


@router.post("/import/jobs", status_code=status.HTTP_202_ACCEPTED)
def create_import_job(payload: BulkImportPayload, db: DBSession, current_user: AdminOrTechnician) -> dict:
    """Encola la importación en segundo plano y devuelve el trabajo para consultar su avance."""
    from app.models.client_import_job import ClientImportJob
    from app.workers.client_import import run_client_import

    if not payload.clients:
        raise HTTPException(status_code=400, detail="No hay clientes para importar.")
    if len(payload.clients) > MAX_IMPORT_JOB_ROWS:
        raise HTTPException(status_code=413, detail=f"Máximo {MAX_IMPORT_JOB_ROWS} clientes por importación.")
    job = ClientImportJob(
        user_id=current_user.id, total=len(payload.clients), payload=payload.clients, on_duplicate=payload.on_duplicate,
    )
    db.add(job)
    db.commit()
    try:
        run_client_import.apply_async(args=[str(job.id)])
    except Exception:
        job.status, job.error, job.payload = "failed", "No se pudo encolar la importación (¿Redis/Celery no disponible?).", []
        db.commit()
        raise HTTPException(status_code=503, detail=job.error)
    return _import_job_dict(job)


@router.get("/import/jobs")
def list_import_jobs(db: DBSession, current_user: AdminOrTechnician, limit: int = 10) -> list[dict]:
    """Operaciones masivas recientes (las propias; el administrador ve todas), sin el detalle de fallos."""
    from app.models.client_import_job import ClientImportJob

    q = db.query(ClientImportJob)
    if current_user.role != "admin":
        q = q.filter(ClientImportJob.user_id == current_user.id)
    jobs = q.order_by(ClientImportJob.created_at.desc()).limit(max(1, min(limit, 50))).all()
    return [{**_import_job_dict(j), "failures": []} for j in jobs]


@router.get("/import/jobs/{job_id}")
def get_import_job(job_id: uuid.UUID, db: DBSession, current_user: AdminOrTechnician) -> dict:
    from app.models.client_import_job import ClientImportJob

    job = db.get(ClientImportJob, job_id)
    if job is None or (job.user_id != current_user.id and current_user.role != "admin"):
        raise HTTPException(status_code=404, detail="Importación no encontrada.")
    return _import_job_dict(job)


@router.post("/bulk/plan-change/preview")
def preview_bulk_plan_change(spec: PlanChangeSpec, db: DBSession, _: AdminOrTechnician) -> dict:
    """Simula el cambio de plan masivo sin aplicar nada: qué cambia, qué se omite y el monto de los ajustes."""
    from app.services.bulk.change_plan import SelectionTooLarge, build_plan_changes, summarize

    try:
        return summarize(build_plan_changes(db, spec))
    except SelectionTooLarge as e:
        raise HTTPException(status_code=413, detail=str(e))


def _enqueue_job(db, job, task_args: list) -> dict:
    from app.workers.client_import import run_client_import

    try:
        run_client_import.apply_async(args=task_args)
    except Exception:
        job.status, job.error, job.payload = "failed", "No se pudo encolar la operación (¿Redis/Celery no disponible?).", []
        db.commit()
        raise HTTPException(status_code=503, detail=job.error)
    return _import_job_dict(job)


@router.post("/bulk/plan-change/jobs", status_code=status.HTTP_202_ACCEPTED)
def create_bulk_plan_change_job(spec: PlanChangeSpec, db: DBSession, current_user: AdminOrTechnician) -> dict:
    """Encola el cambio de plan masivo. Recalcula la selección en el servidor al crear el trabajo."""
    from app.models.client_import_job import ClientImportJob
    from app.services.bulk.change_plan import SelectionTooLarge, build_plan_changes, summarize

    try:
        build = build_plan_changes(db, spec)
    except SelectionTooLarge as e:
        raise HTTPException(status_code=413, detail=str(e))
    if not build.items:
        raise HTTPException(status_code=400, detail="No hay clientes a los que aplicar el cambio de plan.")
    summary = summarize(build, sample=0)
    job = ClientImportJob(
        user_id=current_user.id, kind="change_plan", total=len(build.items), payload=build.items,
        params={
            "apply": spec.apply,
            "summary": {k: summary[k] for k in ("to_change", "skipped", "adjustments_count", "adjustment_total", "transitions")},
        },
    )
    db.add(job)
    db.commit()
    return _enqueue_job(db, job, [str(job.id)])


@router.post("/bulk/plan-change/jobs/{job_id}/retry", status_code=status.HTTP_202_ACCEPTED)
def retry_bulk_plan_change_job(job_id: uuid.UUID, db: DBSession, current_user: AdminOrTechnician) -> dict:
    """Crea un trabajo nuevo solo con los clientes que fallaron en `job_id`."""
    from app.models.client_import_job import ClientImportJob

    old = db.get(ClientImportJob, job_id)
    if old is None or old.kind != "change_plan" or (old.user_id != current_user.id and current_user.role != "admin"):
        raise HTTPException(status_code=404, detail="Operación no encontrada.")
    if old.status != "done" or not old.failures:
        raise HTTPException(status_code=400, detail="No hay clientes fallidos para reintentar.")
    items = [{k: f.get(k) for k in ("client_id", "new_plan_id", "name", "cedula", "old_plan", "new_plan")} for f in old.failures]
    job = ClientImportJob(
        user_id=current_user.id, kind="change_plan", total=len(items), payload=items,
        params={"apply": (old.params or {}).get("apply", "immediate"), "retry_of": str(old.id)},
    )
    db.add(job)
    db.commit()
    return _enqueue_job(db, job, [str(job.id)])


@router.post("/bulk/router-migration/preview")
def preview_router_migration(spec: MigrationSpec, db: DBSession, _: AdminOnly) -> dict:
    """Simula la migración entre routers sin tocar nada: qué se migra y qué tiene conflictos."""
    from app.services.bulk.migrate_router import MigrationSpecError, SelectionTooLarge, build_migration, summarize

    try:
        return summarize(build_migration(db, spec))
    except MigrationSpecError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except SelectionTooLarge as e:
        raise HTTPException(status_code=413, detail=str(e))


@router.post("/bulk/router-migration/jobs", status_code=status.HTTP_202_ACCEPTED)
def create_router_migration_job(spec: MigrationSpec, db: DBSession, current_user: AdminOnly) -> dict:
    """Encola la migración de los clientes sin conflicto; los que tienen conflicto no se tocan."""
    from app.models.client_import_job import ClientImportJob
    from app.services.bulk.migrate_router import MigrationSpecError, SelectionTooLarge, build_migration

    try:
        build = build_migration(db, spec)
    except MigrationSpecError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except SelectionTooLarge as e:
        raise HTTPException(status_code=413, detail=str(e))
    if not build.items:
        raise HTTPException(status_code=400, detail="No hay clientes que migrar (revisa los conflictos de la simulación).")
    job = ClientImportJob(
        user_id=current_user.id, kind="migrate_router", total=len(build.items), payload=build.items,
        params={
            "from_router_id": str(spec.from_router_id), "to_router_id": str(spec.to_router_id),
            "from_router": build.from_router.name, "to_router": build.to_router.name,
            "conflicts_skipped": len(build.conflicts),
        },
    )
    db.add(job)
    db.commit()
    return _enqueue_job(db, job, [str(job.id)])


def _migration_job_for(db, job_id: uuid.UUID, current_user):
    from app.models.client_import_job import ClientImportJob

    old = db.get(ClientImportJob, job_id)
    if old is None or old.kind != "migrate_router" or (old.user_id != current_user.id and current_user.role != "admin"):
        raise HTTPException(status_code=404, detail="Operación no encontrada.")
    if old.status != "done":
        raise HTTPException(status_code=400, detail="La migración todavía no terminó.")
    return old


@router.post("/bulk/router-migration/jobs/{job_id}/retry", status_code=status.HTTP_202_ACCEPTED)
def retry_router_migration_job(job_id: uuid.UUID, db: DBSession, current_user: AdminOnly) -> dict:
    """Nuevo trabajo solo con los clientes que fallaron (se revalidan al ejecutar)."""
    from app.models.client_import_job import ClientImportJob
    from app.services.bulk.migrate_router import ITEM_KEYS

    old = _migration_job_for(db, job_id, current_user)
    if not old.failures:
        raise HTTPException(status_code=400, detail="No hay clientes fallidos para reintentar.")
    items = [{k: f.get(k) for k in ITEM_KEYS} for f in old.failures]
    params = {k: v for k, v in (old.params or {}).items() if k in ("from_router_id", "to_router_id", "from_router", "to_router")}
    job = ClientImportJob(user_id=current_user.id, kind="migrate_router", total=len(items), payload=items,
                          params={**params, "retry_of": str(old.id)})
    db.add(job)
    db.commit()
    return _enqueue_job(db, job, [str(job.id)])


@router.post("/bulk/router-migration/jobs/{job_id}/revert", status_code=status.HTTP_202_ACCEPTED)
def revert_router_migration_job(job_id: uuid.UUID, db: DBSession, current_user: AdminOnly) -> dict:
    """Migración inversa de los clientes migrados con éxito por `job_id` (origen y destino intercambiados)."""
    from app.models.client_import_job import ClientImportJob
    from app.services.bulk.migrate_router import ITEM_KEYS

    old = _migration_job_for(db, job_id, current_user)
    results = (old.params or {}).get("results") or []
    if not results:
        raise HTTPException(status_code=400, detail="Esta migración no movió clientes; no hay nada que revertir.")
    items = [{**{k: r.get(k) for k in ITEM_KEYS}, "from_ip": r.get("to_ip"), "to_ip": r.get("from_ip")} for r in results]
    p = old.params or {}
    job = ClientImportJob(
        user_id=current_user.id, kind="migrate_router", total=len(items), payload=items,
        params={
            "from_router_id": p["to_router_id"], "to_router_id": p["from_router_id"],
            "from_router": p.get("to_router"), "to_router": p.get("from_router"), "revert_of": str(old.id),
        },
    )
    db.add(job)
    db.commit()
    return _enqueue_job(db, job, [str(job.id)])


@router.post("/bulk/full-import/preview")
def preview_full_import(spec: FullImportSpec, db: DBSession, _: AdminOnly) -> dict:
    """Compara el archivo con la base: «Antes → Después» por cliente, sin aplicar nada."""
    from app.services.bulk.full_import import FullImportError, build_full_import, summarize

    try:
        return summarize(build_full_import(db, spec), list(spec.groups))
    except FullImportError as e:
        raise HTTPException(status_code=413, detail=str(e))


@router.post("/bulk/full-import/jobs", status_code=status.HTTP_202_ACCEPTED)
def create_full_import_job(spec: FullImportSpec, db: DBSession, current_user: AdminOnly) -> dict:
    """Encola solo los cambios de los grupos autorizados; recalcula la comparación en el servidor."""
    from app.models.client_import_job import ClientImportJob
    from app.services.bulk.full_import import FullImportError, build_full_import, select_items

    try:
        build = build_full_import(db, spec)
    except FullImportError as e:
        raise HTTPException(status_code=413, detail=str(e))
    items = select_items(build, list(spec.groups))
    if not items:
        raise HTTPException(status_code=400, detail="No hay cambios que aplicar con los grupos elegidos.")
    job = ClientImportJob(
        user_id=current_user.id, kind="import_full", total=len(items), payload=items,
        params={"groups": list(spec.groups), "plan_apply": spec.plan_apply, "unchanged": build["unchanged"]},
    )
    db.add(job)
    db.commit()
    return _enqueue_job(db, job, [str(job.id)])


@router.post("/import/commit")
def commit_import_clients(
    payload: BulkImportPayload,
    db: DBSession,
    current_user: AdminOrTechnician
) -> dict:
    """
    Importación definitiva, síncrona, de una lista de clientes pre-validados.
    Cada cliente se crea por separado: si uno falla se registra el error y se continúa.
    Para lotes grandes, el asistente usa `POST /clients/import/jobs` (segundo plano).
    """
    from app.services.client_import import import_clients

    successes, failures = import_clients(db, payload.clients, on_duplicate=payload.on_duplicate)
    updated_count = sum(1 for s in successes if s.get("updated"))

    sync_pending_count = sum(1 for s in successes if s.get("sync_pending"))
    log_event(
        db, AuditAction.IMPORT_CLIENT_FILE,
        entity_type="ClientImport", entity_id=uuid.uuid4(),
        entity_name="Importación masiva de clientes",
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail(
            "Importación masiva de clientes finalizada",
            total=len(payload.clients), imported_count=len(successes) - updated_count,
            updated_count=updated_count,
            failed_count=len(failures), sync_pending_count=sync_pending_count,
        ),
    )
    return {
        "success": len(failures) == 0,
        "total": len(payload.clients),
        "imported_count": len(successes) - updated_count,
        "updated_count": updated_count,
        "failed_count": len(failures),
        "sync_pending_count": sync_pending_count,
        "successes": successes,
        "failures": failures,
    }
