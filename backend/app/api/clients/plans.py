"""Clientes: historial, cambio y asignación de plan; sincronización con router."""

import logging
import uuid
from datetime import datetime

from fastapi import APIRouter, HTTPException, status

from app.core.deps import AdminOrTechnician, CurrentUser, DBSession
from app.models.client import Client
from app.models.client_plan import ClientPlan
from app.models.plan import Plan
from app.models.system_settings import SystemSettings
from app.schemas.client import (
    ClientPlanResponse,
    PlanChangePreview,
    PlanChangeResult,
)
from app.services.audit_service import AuditAction, audit_detail, log_event
from app.services.billing_cycle import (
    client_plan_amount,
    compute_plan_change_proration,
    current_period_bounds,
    item_price,
)
from app.services.discounts import discounts_lost_by
from app.services.router.address_list import (
    get_clean_list_name,
    sync_ip_in_address_list,
)
from app.services.router.plan_params import plan_burst_kwargs
from app.services.router.queue import (
    get_clean_parent_name,
    sync_client_queue,
    toggle_client_queue,
)

logger = logging.getLogger(__name__)


router = APIRouter()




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
        raise HTTPException(status_code=e.status_code, detail=e.detail) from e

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
        ) from e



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
        ) from e
