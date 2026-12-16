"""
Historial de cambios de precio y velocidad de planes y servicios, y cancelación de los programados.
"""
import uuid
from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter, HTTPException, Query, status

from app.core.deps import AdminOnly, CurrentUser, DBSession
from app.models.plan_change import PlanChange
from app.schemas.plan_change import PlanChangeResponse
from app.services.audit_service import AuditAction, audit_detail, log_event

router = APIRouter(prefix="/plan-changes", tags=["plan-changes"])


@router.get("", response_model=list[PlanChangeResponse])
def list_plan_changes(
    db: DBSession,
    _: CurrentUser,
    target_type: Literal["plan", "service"] | None = None,
    target_id: uuid.UUID | None = None,
    open_only: bool = Query(False, description="Solo programados, en curso o con errores recientes"),
    limit: int = Query(50, ge=1, le=500),
) -> list[PlanChange]:
    """Cambios más recientes primero; con `open_only`, los programados y los que se están aplicando."""
    q = db.query(PlanChange)
    if target_type:
        q = q.filter(PlanChange.target_type == target_type)
    if target_id:
        q = q.filter((PlanChange.plan_id == target_id) | (PlanChange.custom_service_id == target_id))
    if open_only:
        q = q.filter(PlanChange.status.in_(("scheduled", "applying")))
    return q.order_by(PlanChange.created_at.desc()).limit(limit).all()


@router.post("/{change_id}/cancel", response_model=PlanChangeResponse)
def cancel_plan_change(change_id: uuid.UUID, db: DBSession, current_user: AdminOnly) -> PlanChange:
    """Cancela un cambio programado que todavía no se aplicó."""
    change = db.get(PlanChange, change_id)
    if change is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cambio no encontrado")
    if change.status != "scheduled":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Solo se puede cancelar un cambio programado que todavía no se aplicó.",
        )
    change.status = "cancelled"
    change.cancelled_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(change)
    log_event(
        db, AuditAction.CANCEL_PLAN_CHANGE,
        entity_type="Plan" if change.target_type == "plan" else "CustomService",
        entity_id=change.plan_id or change.custom_service_id, entity_name=change.target_name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail(
            "Cambio programado cancelado",
            effective_at=change.effective_at.isoformat() if change.effective_at else None,
            new=change.new_values,
        ),
    )
    return change
