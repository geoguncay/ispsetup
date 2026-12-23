"""
Endpoints CRUD de Servicios adicionales (antes "Servicios personalizados").
"""
import uuid

from fastapi import APIRouter, HTTPException, status
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError

from app.core.deps import AdminOnly, CurrentUser, DBSession
from app.models.client import client_custom_services_association as client_services
from app.models.custom_service import CustomService
from app.schemas.custom_service import (
    CustomServiceCreate,
    CustomServiceResponse,
    CustomServiceUpdate,
    recurring_for,
)
from app.schemas.plan_change import ChangePreviewRequest, ChangePreviewResponse
from app.services import plan_changes
from app.services.audit_service import AuditAction, audit_detail, changed_fields, log_event

router = APIRouter(prefix="/custom-services", tags=["custom-services"])


def _clients_count(db, ids) -> dict:
    if not ids:
        return {}
    rows = (
        db.query(client_services.c.custom_service_id, func.count(client_services.c.client_id))
        .filter(client_services.c.custom_service_id.in_(ids))
        .group_by(client_services.c.custom_service_id)
        .all()
    )
    return dict(rows)


def _response(cs: CustomService, clients_count: int) -> CustomServiceResponse:
    data = CustomServiceResponse.model_validate(cs)
    data.clients_count = clients_count
    return data


@router.get("", response_model=list[CustomServiceResponse])
def list_custom_services(db: DBSession, _: CurrentUser) -> list[CustomServiceResponse]:
    """Lista todos los servicios adicionales con cuántos clientes los tienen."""
    services = db.query(CustomService).order_by(CustomService.category.asc(), CustomService.price.asc()).all()
    counts = _clients_count(db, [cs.id for cs in services])
    return [_response(cs, counts.get(cs.id, 0)) for cs in services]


@router.post("", response_model=CustomServiceResponse, status_code=status.HTTP_201_CREATED)
def create_custom_service(payload: CustomServiceCreate, db: DBSession, current_user: AdminOnly) -> CustomServiceResponse:
    """Crea un nuevo servicio adicional (Solo Administradores)."""
    category = payload.category or ("addon" if payload.recurring else "one_time")
    cs = CustomService(
        name=payload.name,
        price=payload.price,
        price_includes_tax=payload.price_includes_tax,
        description=payload.description,
        category=category,
        recurring=recurring_for(category),
        tax_rate=payload.tax_rate,
        sri_code=payload.sri_code,
        active=payload.active,
    )
    db.add(cs)
    try:
        db.commit()
        db.refresh(cs)
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Ya existe un servicio con el nombre: {payload.name}",
        ) from None
    log_event(
        db, AuditAction.CREATE_CUSTOM_SERVICE,
        entity_type="CustomService", entity_id=cs.id, entity_name=cs.name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Servicio adicional creado", price=cs.price, category=cs.category, active=cs.active),
    )
    return _response(cs, 0)


@router.get("/{service_id}", response_model=CustomServiceResponse)
def get_custom_service(service_id: uuid.UUID, db: DBSession, _: CurrentUser) -> CustomServiceResponse:
    """Obtiene el detalle de un servicio adicional."""
    cs = db.get(CustomService, service_id)
    if not cs:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Servicio no encontrado")
    return _response(cs, _clients_count(db, [cs.id]).get(cs.id, 0))


@router.put("/{service_id}", response_model=CustomServiceResponse)
def update_custom_service(
    service_id: uuid.UUID, payload: CustomServiceUpdate, db: DBSession, current_user: AdminOnly
) -> CustomServiceResponse:
    """Edita un servicio adicional existente (Solo Administradores)."""
    cs = db.get(CustomService, service_id)
    if not cs:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Servicio no encontrado")

    update_data = payload.model_dump(exclude_unset=True, exclude={"apply_mode", "effective_at", "price_locked_until"})
    for key in ("name", "price", "price_includes_tax", "category", "recurring", "active"):
        if key in update_data and update_data[key] is None:
            update_data.pop(key)
    # La categoría manda; `recurring` solo se usa si llega sin categoría (clientes antiguos de la API).
    if "category" in update_data:
        update_data["recurring"] = recurring_for(update_data["category"])
    elif "recurring" in update_data:
        update_data["category"] = (
            cs.category if update_data["recurring"] and cs.category != "one_time"
            else "addon" if update_data["recurring"] else "one_time"
        )
    # Precio según el modo elegido: ya, al terminar el ciclo, en una fecha o solo clientes nuevos.
    try:
        update_data, scheduled, applied_now = plan_changes.plan_change_for_update(
            db, "service", cs, update_data, mode=payload.apply_mode, effective_at=payload.effective_at,
            lock_until=payload.price_locked_until, user=current_user,
        )
    except plan_changes.PlanChangeError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc

    before = {key: getattr(cs, key, None) for key in update_data}
    for field, value in update_data.items():
        setattr(cs, field, value)
    for change in (scheduled, applied_now):
        if change is not None:
            db.add(change)

    try:
        db.commit()
        db.refresh(cs)
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Ya existe un servicio con el nombre: {payload.name}",
        ) from None

    log_event(
        db, AuditAction.UPDATE_CUSTOM_SERVICE,
        entity_type="CustomService", entity_id=cs.id, entity_name=cs.name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail(
            "Servicio adicional actualizado",
            changes=changed_fields(before, {key: getattr(cs, key, None) for key in update_data}),
            apply_mode=payload.apply_mode or "immediate",
            scheduled_for=scheduled.effective_at.isoformat() if scheduled else None,
            scheduled_changes=scheduled.new_values if scheduled else None,
            price_kept_for=applied_now.locked_count if applied_now and applied_now.locked_count else None,
        ),
    )

    return _response(cs, _clients_count(db, [cs.id]).get(cs.id, 0))


@router.post("/{service_id}/change-preview", response_model=ChangePreviewResponse)
def preview_service_change(
    service_id: uuid.UUID, payload: ChangePreviewRequest, db: DBSession, _: AdminOnly
) -> dict:
    """Impacto de un cambio de precio: clientes afectados e ingreso mensual antes y después."""
    cs = db.get(CustomService, service_id)
    if not cs:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Servicio no encontrado")
    return plan_changes.preview(db, "service", cs, payload.model_dump(exclude_none=True))


@router.delete("/{service_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_custom_service(service_id: uuid.UUID, db: DBSession, current_user: AdminOnly) -> None:
    """Elimina un servicio adicional (Solo Administradores)."""
    cs = db.get(CustomService, service_id)
    if not cs:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Servicio no encontrado")
    in_use = _clients_count(db, [cs.id]).get(cs.id, 0)
    if in_use:
        # Antes se borraba igual y desaparecía en silencio de la facturación de esos clientes.
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"El servicio está asignado a {in_use} cliente(s). Quítalo primero de esos clientes.",
        )

    service_name = cs.name
    service_price = cs.price
    db.delete(cs)
    db.commit()
    log_event(
        db, AuditAction.DELETE_CUSTOM_SERVICE,
        entity_type="CustomService", entity_id=service_id, entity_name=service_name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Servicio adicional eliminado", price=service_price),
    )
