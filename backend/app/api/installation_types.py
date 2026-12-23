"""
Endpoints CRUD del catálogo de instalaciones (pagadas o gratis con permanencia).
"""
import uuid

from fastapi import APIRouter, HTTPException, status
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError

from app.core.deps import AdminOnly, CurrentUser, DBSession
from app.models.installation_type import InstallationType
from app.models.plan import Plan
from app.schemas.installation_type import (
    InstallationTypeCreate,
    InstallationTypeResponse,
    InstallationTypeUpdate,
    LegacyConvertInput,
    LegacyConvertResult,
    LegacyServiceCandidate,
    validate_installation,
)
from app.services import legacy_installations
from app.services.audit_service import AuditAction, audit_detail, changed_fields, log_event

router = APIRouter(prefix="/installation-types", tags=["installation-types"])


def _plans_using(db, ids) -> dict:
    rows = (
        db.query(Plan.default_installation_type_id, func.count(Plan.id))
        .filter(Plan.default_installation_type_id.in_(ids))
        .group_by(Plan.default_installation_type_id)
        .all()
    )
    return dict(rows)


def _response(item: InstallationType, plans_using: int) -> InstallationTypeResponse:
    data = InstallationTypeResponse.model_validate(item)
    data.plans_using = plans_using
    return data


def _get(db, installation_type_id: uuid.UUID) -> InstallationType:
    item = db.get(InstallationType, installation_type_id)
    if not item:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Instalación no encontrada")
    return item


def _conflict(name: str) -> HTTPException:
    return HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"Ya existe una instalación con el nombre: {name}")


@router.get("", response_model=list[InstallationTypeResponse])
def list_installation_types(db: DBSession, _: CurrentUser) -> list[InstallationTypeResponse]:
    items = db.query(InstallationType).order_by(InstallationType.active.desc(), InstallationType.name.asc()).all()
    using = _plans_using(db, [i.id for i in items])
    return [_response(i, using.get(i.id, 0)) for i in items]


@router.post("", response_model=InstallationTypeResponse, status_code=status.HTTP_201_CREATED)
def create_installation_type(
    payload: InstallationTypeCreate, db: DBSession, current_user: AdminOnly,
) -> InstallationTypeResponse:
    item = InstallationType(**payload.model_dump())
    db.add(item)
    try:
        db.commit()
        db.refresh(item)
    except IntegrityError:
        db.rollback()
        raise _conflict(payload.name) from None
    log_event(
        db, AuditAction.CREATE_INSTALLATION_TYPE,
        entity_type="InstallationType", entity_id=item.id, entity_name=item.name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Tipo de instalación creado", mode=item.mode, price=item.price,
                            commitment_months=item.commitment_months),
    )
    return _response(item, 0)


@router.get("/legacy", response_model=list[LegacyServiceCandidate])
def list_legacy_services(db: DBSession, _: AdminOnly) -> list[dict]:
    """Servicios de pago único que se pueden pasar a tipos de instalación (Fase 7)."""
    return legacy_installations.candidates(db)


@router.post("/legacy/convert", response_model=list[LegacyConvertResult])
def convert_legacy_services(payload: LegacyConvertInput, db: DBSession, current_user: AdminOnly) -> list[dict]:
    try:
        results = legacy_installations.convert(
            db, payload.service_ids, deactivate=payload.deactivate, dry_run=payload.dry_run, user=current_user,
        )
    except legacy_installations.LegacyInstallationError as exc:
        db.rollback()
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc
    if payload.dry_run:
        db.rollback()
        return results
    db.commit()
    for r in results:
        log_event(
            db, AuditAction.CONVERT_LEGACY_INSTALLATIONS,
            entity_type="CustomService", entity_id=r["service_id"], entity_name=r["name"],
            user_id=current_user.id, user_name=current_user.name,
            detail=audit_detail(
                "Instalaciones convertidas del sistema anterior", type_created=r["type_created"],
                pending_created=r["pending_created"], charged_created=r["charged_created"],
                deactivated=r["deactivated"], skipped=len(r["skipped"]),
            ),
        )
    return results


@router.get("/{installation_type_id}", response_model=InstallationTypeResponse)
def get_installation_type(installation_type_id: uuid.UUID, db: DBSession, _: CurrentUser) -> InstallationTypeResponse:
    item = _get(db, installation_type_id)
    return _response(item, _plans_using(db, [item.id]).get(item.id, 0))


@router.put("/{installation_type_id}", response_model=InstallationTypeResponse)
def update_installation_type(
    installation_type_id: uuid.UUID, payload: InstallationTypeUpdate, db: DBSession, current_user: AdminOnly,
) -> InstallationTypeResponse:
    item = _get(db, installation_type_id)
    update_data = payload.model_dump(exclude_unset=True)
    for key in ("name", "mode", "price", "price_includes_tax", "early_termination_mode", "active"):
        if key in update_data and update_data[key] is None:
            update_data.pop(key)
    merged = {
        key: update_data.get(key, getattr(item, key))
        for key in ("mode", "commitment_months", "early_termination_mode", "early_termination_value")
    }
    try:
        validate_installation(merged)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc
    before = {key: getattr(item, key, None) for key in update_data}
    for key, value in update_data.items():
        setattr(item, key, value)
    try:
        db.commit()
        db.refresh(item)
    except IntegrityError:
        db.rollback()
        raise _conflict(payload.name or item.name) from None
    log_event(
        db, AuditAction.UPDATE_INSTALLATION_TYPE,
        entity_type="InstallationType", entity_id=item.id, entity_name=item.name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Tipo de instalación actualizado",
                            changes=changed_fields(before, {k: getattr(item, k, None) for k in update_data})),
    )
    return _response(item, _plans_using(db, [item.id]).get(item.id, 0))


@router.delete("/{installation_type_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_installation_type(installation_type_id: uuid.UUID, db: DBSession, current_user: AdminOnly) -> None:
    """Elimina un tipo de instalación. Los planes que la sugerían quedan sin instalación sugerida."""
    item = _get(db, installation_type_id)
    name = item.name
    db.query(Plan).filter(Plan.default_installation_type_id == item.id).update(
        {Plan.default_installation_type_id: None}, synchronize_session=False,
    )
    db.delete(item)
    db.commit()
    log_event(
        db, AuditAction.DELETE_INSTALLATION_TYPE,
        entity_type="InstallationType", entity_id=installation_type_id, entity_name=name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Tipo de instalación eliminado"),
    )
