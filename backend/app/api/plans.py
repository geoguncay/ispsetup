"""
Endpoints CRUD de Planes de ancho de banda (velocidades y precios).
"""
import uuid

from fastapi import APIRouter, HTTPException, status
from sqlalchemy.exc import IntegrityError

from app.services.router.plan_params import validate_burst
from app.core.deps import AdminOnly, CurrentUser, DBSession
from app.models.plan import Plan
from app.models.client_plan import ClientPlan
from app.models.installation_type import InstallationType
from app.schemas.plan import PlanCreate, PlanResponse, PlanUpdate
from app.services.audit_service import AuditAction, audit_detail, changed_fields, log_event
from app.services.plan_sync import NETWORK_FIELDS, sync_plan_to_routers

router = APIRouter(prefix="/plans", tags=["plans"])


@router.get("", response_model=list[PlanResponse])
def list_plans(db: DBSession, _: CurrentUser) -> list[Plan]:
    """Lista todos los planes de ancho de banda (orden del catálogo y luego precio)."""
    return db.query(Plan).order_by(Plan.sort_order.asc(), Plan.price.asc()).all()


def _check_installation_type(db, installation_type_id) -> None:
    if installation_type_id is not None and db.get(InstallationType, installation_type_id) is None:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="La instalación sugerida no existe.")


@router.post("", response_model=PlanResponse, status_code=status.HTTP_201_CREATED)
def create_plan(payload: PlanCreate, db: DBSession, current_user: AdminOnly) -> Plan:
    """Crea un nuevo plan (Solo Administradores)."""
    _check_installation_type(db, payload.default_installation_type_id)
    data = payload.model_dump()
    data["speed_down_mbps"] = payload.speed_down_kbps // 1000
    data["speed_up_mbps"] = payload.speed_up_kbps // 1000
    p = Plan(**data)
    db.add(p)
    try:
        db.commit()
        db.refresh(p)
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Ya existe un plan con el nombre: {payload.name}",
        )
    log_event(
        db, AuditAction.CREATE_PLAN,
        entity_type="Plan", entity_id=p.id, entity_name=p.name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail(
            "Plan creado", price=p.price, status=p.status,
            speed_down_kbps=p.speed_down_kbps, speed_up_kbps=p.speed_up_kbps,
        ),
    )
    return p


@router.get("/{plan_id}", response_model=PlanResponse)
def get_plan(plan_id: uuid.UUID, db: DBSession, _: CurrentUser) -> Plan:
    """Obtiene el detalle de un plan."""
    p = db.get(Plan, plan_id)
    if not p:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Plan no encontrado")
    return p


@router.put("/{plan_id}", response_model=PlanResponse)
def update_plan(
    plan_id: uuid.UUID, payload: PlanUpdate, db: DBSession, current_user: AdminOnly
) -> Plan:
    """Edita un plan existente (Solo Administradores)."""
    p = db.get(Plan, plan_id)
    if not p:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Plan no encontrado")

    update_data = payload.model_dump(exclude_unset=True)
    burst_fields = {
        "burst_limit_up_kbps", "burst_limit_down_kbps", "burst_threshold_up_kbps",
        "burst_threshold_down_kbps", "burst_time_seconds", "speed_up_kbps", "speed_down_kbps",
    }
    if burst_fields.intersection(update_data):
        merged = {key: update_data.get(key, getattr(p, key, None)) for key in burst_fields}
        burst_errors = validate_burst(
            merged["speed_up_kbps"], merged["speed_down_kbps"],
            merged["burst_limit_up_kbps"], merged["burst_limit_down_kbps"],
            merged["burst_threshold_up_kbps"], merged["burst_threshold_down_kbps"],
            merged["burst_time_seconds"],
        )
        if burst_errors:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=" ".join(burst_errors))
    # Columnas que no admiten nulo: un null explícito se ignora.
    for key in ("status", "category", "sort_order", "highlight"):
        if key in update_data and update_data[key] is None:
            update_data.pop(key)
    if "default_installation_type_id" in update_data:
        _check_installation_type(db, update_data["default_installation_type_id"])
    before = {key: getattr(p, key, None) for key in update_data}
    old_name = p.name
    if "speed_down_kbps" in update_data:
        p.speed_down_mbps = update_data["speed_down_kbps"] // 1000
    if "speed_up_kbps" in update_data:
        p.speed_up_mbps = update_data["speed_up_kbps"] // 1000
    for field, value in update_data.items():
        setattr(p, field, value)
    try:
        db.commit()
        db.refresh(p)
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Ya existe un plan con el nombre: {payload.name}",
        )
    changes = changed_fields(before, {key: getattr(p, key, None) for key in update_data})
    # Solo los cambios que afectan al router se propagan a MikroTik (IP fija y PPPoE).
    sync = sync_plan_to_routers(db, p, old_name=old_name) if NETWORK_FIELDS.intersection(changes) else None
    log_event(
        db, AuditAction.UPDATE_PLAN,
        entity_type="Plan", entity_id=p.id, entity_name=p.name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail(
            "Plan actualizado",
            changes=changes,
            router_sync=sync.as_dict() if sync else None,
        ),
    )

    return p


@router.delete("/{plan_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_plan(plan_id: uuid.UUID, db: DBSession, current_user: AdminOnly) -> None:
    """Elimina un plan si no está en uso por ningún cliente activo (Solo Administradores)."""
    p = db.get(Plan, plan_id)
    if not p:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Plan no encontrado")

    # Validar si el plan está en uso por algún cliente con estado 'activo' o 'suspendido'
    in_use = db.query(ClientPlan).filter(
        ClientPlan.plan_id == plan_id,
        ClientPlan.estado.in_(["activo", "suspendido"])
    ).first()

    if in_use:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No se puede eliminar el plan porque está asignado a clientes activos o suspendidos.",
        )

    plan_name = p.name
    plan_detail = {"price": p.price, "speed_down_kbps": p.speed_down_kbps, "speed_up_kbps": p.speed_up_kbps}
    db.delete(p)
    db.commit()
    log_event(
        db, AuditAction.DELETE_PLAN,
        entity_type="Plan", entity_id=plan_id, entity_name=plan_name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Plan eliminado", **plan_detail),
    )
