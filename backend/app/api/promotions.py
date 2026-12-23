"""
Endpoints CRUD del catálogo de promociones.

Por ahora es solo el catálogo: la aplicación de una promoción a un cliente y su descuento en la factura
llegan en la Fase 3 de docs/PLAN_INSTALACION_SERVICIOS.md.
"""
import uuid

from fastapi import APIRouter, HTTPException, status
from sqlalchemy.exc import IntegrityError

from app.core.deps import AdminOnly, CurrentUser, DBSession
from app.models.plan import Plan
from app.models.promotion import Promotion
from app.schemas.promotion import (
    PromotionCreate,
    PromotionResponse,
    PromotionUpdate,
    validate_promotion,
)
from app.services.audit_service import AuditAction, audit_detail, changed_fields, log_event

router = APIRouter(prefix="/promotions", tags=["promotions"])

_MERGE_KEYS = ("discount_type", "value", "duration_months", "applies_to", "valid_from", "valid_to")
_NOT_NULL = ("name", "discount_type", "applies_to", "eligibility", "stackable", "active")


def _get(db, promotion_id: uuid.UUID) -> Promotion:
    item = db.get(Promotion, promotion_id)
    if not item:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Promoción no encontrada")
    return item


def _plans(db, plan_ids: list[uuid.UUID]) -> list[Plan]:
    if not plan_ids:
        return []
    plans = db.query(Plan).filter(Plan.id.in_(plan_ids)).all()
    if len(plans) != len(set(plan_ids)):
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Alguno de los planes no existe.")
    return plans


def _conflict(exc: IntegrityError) -> HTTPException:
    field = "código" if "code" in str(exc.orig).lower() else "nombre"
    return HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"Ya existe una promoción con ese {field}.")


def _normalize_code(code: str | None) -> str | None:
    code = (code or "").strip().upper()
    return code or None


@router.get("", response_model=list[PromotionResponse])
def list_promotions(db: DBSession, _: CurrentUser) -> list[Promotion]:
    return db.query(Promotion).order_by(Promotion.active.desc(), Promotion.name.asc()).all()


@router.post("", response_model=PromotionResponse, status_code=status.HTTP_201_CREATED)
def create_promotion(payload: PromotionCreate, db: DBSession, current_user: AdminOnly) -> Promotion:
    data = payload.model_dump(exclude={"plan_ids"})
    data["code"] = _normalize_code(data.get("code"))
    item = Promotion(**data, plans=_plans(db, payload.plan_ids))
    db.add(item)
    try:
        db.commit()
        db.refresh(item)
    except IntegrityError as exc:
        db.rollback()
        raise _conflict(exc) from exc
    log_event(
        db, AuditAction.CREATE_PROMOTION,
        entity_type="Promotion", entity_id=item.id, entity_name=item.name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Promoción creada", discount_type=item.discount_type, value=item.value,
                            duration_months=item.duration_months, plans=len(item.plans)),
    )
    return item


@router.get("/{promotion_id}", response_model=PromotionResponse)
def get_promotion(promotion_id: uuid.UUID, db: DBSession, _: CurrentUser) -> Promotion:
    return _get(db, promotion_id)


@router.put("/{promotion_id}", response_model=PromotionResponse)
def update_promotion(
    promotion_id: uuid.UUID, payload: PromotionUpdate, db: DBSession, current_user: AdminOnly,
) -> Promotion:
    item = _get(db, promotion_id)
    update_data = payload.model_dump(exclude_unset=True)
    plan_ids = update_data.pop("plan_ids", None)
    for key in _NOT_NULL:
        if key in update_data and update_data[key] is None:
            update_data.pop(key)
    if "code" in update_data:
        update_data["code"] = _normalize_code(update_data["code"])
    try:
        validate_promotion({key: update_data.get(key, getattr(item, key)) for key in _MERGE_KEYS})
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc
    before = {key: getattr(item, key, None) for key in update_data}
    for key, value in update_data.items():
        setattr(item, key, value)
    if plan_ids is not None:
        before["plan_ids"] = sorted(str(i) for i in item.plan_ids)
        item.plans = _plans(db, plan_ids)
    try:
        db.commit()
        db.refresh(item)
    except IntegrityError as exc:
        db.rollback()
        raise _conflict(exc) from exc
    after = {key: getattr(item, key, None) for key in update_data}
    if plan_ids is not None:
        after["plan_ids"] = sorted(str(i) for i in item.plan_ids)
    log_event(
        db, AuditAction.UPDATE_PROMOTION,
        entity_type="Promotion", entity_id=item.id, entity_name=item.name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Promoción actualizada", changes=changed_fields(before, after)),
    )
    return item


@router.delete("/{promotion_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_promotion(promotion_id: uuid.UUID, db: DBSession, current_user: AdminOnly) -> None:
    item = _get(db, promotion_id)
    if item.redemptions > 0:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="La promoción ya se aplicó a clientes: desactívala en lugar de eliminarla.",
        )
    name = item.name
    db.delete(item)
    db.commit()
    log_event(
        db, AuditAction.DELETE_PROMOTION,
        entity_type="Promotion", entity_id=promotion_id, entity_name=name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Promoción eliminada"),
    )
