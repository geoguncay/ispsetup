"""
Endpoints CRUD de usuarios (solo admin).
"""
import uuid
from datetime import UTC, datetime

from fastapi import APIRouter, File, HTTPException, UploadFile, status
from sqlalchemy.exc import IntegrityError

from app.core import storage
from app.core.deps import AdminOnly, CurrentUser, DBSession
from app.core.security import hash_password
from app.models.user import User
from app.schemas.user import UserCreate, UserRead, UserUpdate
from app.services.audit_service import AuditAction, audit_detail, changed_fields, log_event
from app.services.password_policy import validar_password

router = APIRouter(prefix="/users", tags=["users"])


@router.get("", response_model=list[UserRead])
def list_users(db: DBSession, _: AdminOnly) -> list[User]:
    return db.query(User).order_by(User.created_at.desc()).all()


@router.post("", response_model=UserRead, status_code=status.HTTP_201_CREATED)
def create_user(payload: UserCreate, db: DBSession, current_user: AdminOnly) -> User:
    validar_password(db, payload.password)
    user = User(
        name=payload.name,
        email=payload.email,
        hashed_password=hash_password(payload.password),
        role=payload.role,
        active=payload.active,
        operator_type=payload.operator_type,
        router_permissions=payload.router_permissions,
        access_schedule=payload.access_schedule,
        permissions=payload.permissions,
    )
    db.add(user)
    try:
        db.commit()
        db.refresh(user)
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Ya existe un usuario con email {payload.email}",
        ) from None
    log_event(
        db, AuditAction.USER_CREATE,
        entity_type="User", entity_id=user.id, entity_name=user.name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Usuario creado", role=user.role, email=user.email, active=user.active),
    )
    return user


@router.get("/me", response_model=UserRead)
def get_me(current_user: CurrentUser) -> User:
    return current_user


@router.get("/{user_id}", response_model=UserRead)
def get_user(user_id: uuid.UUID, db: DBSession, _: AdminOnly) -> User:
    user = db.get(User, user_id)
    if not user:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Usuario no encontrado")
    return user


@router.put("/{user_id}", response_model=UserRead)
def update_user(
    user_id: uuid.UUID,
    payload: UserUpdate,
    db: DBSession,
    current_user: CurrentUser,
) -> User:
    # Admin puede editar cualquier usuario; los demás solo su propio perfil
    if current_user.role != "admin" and current_user.id != user_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Sin permisos")

    user = db.get(User, user_id)
    if not user:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Usuario no encontrado")

    update_data = payload.model_dump(exclude_unset=True)
    before = {key: getattr(user, key, None) for key in update_data if key != "password"}
    if "password" in update_data:
        validar_password(db, update_data["password"])
        update_data["hashed_password"] = hash_password(update_data.pop("password"))
        update_data["password_changed_at"] = datetime.now(UTC)

    # Proteger contra dejar el sistema sin admin activo
    if user.role == "admin":
        deactivating = update_data.get("active") is False
        changing_role = "role" in update_data and update_data["role"] != "admin"
        if deactivating or changing_role:
            active_admins = (
                db.query(User)
                .filter(User.role == "admin", User.active == True, User.id != user.id)
                .count()
            )
            if active_admins == 0:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="No se puede desactivar o cambiar el rol de este administrador porque es el único activo en el sistema.",
                )

    for field, value in update_data.items():
        setattr(user, field, value)

    try:
        db.commit()
        db.refresh(user)
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Email ya en uso") from None

    safe_after = {key: getattr(user, key, None) for key in before}
    if "password" in payload.model_fields_set:
        safe_after["password"] = "actualizada"
        before["password"] = "sin cambios"
    log_event(
        db, AuditAction.USER_UPDATE,
        entity_type="User", entity_id=user.id, entity_name=user.name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Usuario actualizado", changes=changed_fields(before, safe_after)),
    )

    return user


@router.post("/{user_id}/avatar", response_model=dict)
def upload_user_avatar(
    user_id: uuid.UUID,
    db: DBSession,
    current_user: CurrentUser,
    file: UploadFile = File(...),
) -> dict:
    if current_user.role != "admin" and current_user.id != user_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Sin permisos")

    user = db.get(User, user_id)
    if not user:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Usuario no encontrado")

    new_url = storage.save_image(
        file.file, file.filename, prefix="avatar", allowed_ext=(".png", ".jpg", ".jpeg", ".webp"), folder="avatars"
    )

    # Eliminar avatar anterior si existe
    storage.delete_by_url(user.avatar_url)

    user.avatar_url = new_url
    db.commit()
    db.refresh(user)

    log_event(
        db, AuditAction.USER_AVATAR_UPDATE,
        entity_type="User", entity_id=user.id, entity_name=user.name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Avatar del usuario actualizado", file_type=new_url.rsplit(".", 1)[-1]),
    )

    return {"avatar_url": user.avatar_url}


@router.delete("/{user_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_user(user_id: uuid.UUID, db: DBSession, current_user: AdminOnly) -> None:
    user = db.get(User, user_id)
    if not user:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Usuario no encontrado")
    user_name = user.name
    user_email = user.email
    user_role = user.role
    db.delete(user)
    db.commit()
    log_event(
        db, AuditAction.USER_DELETE,
        entity_type="User", entity_id=user_id, entity_name=user_name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Usuario eliminado", email=user_email, role=user_role),
    )
