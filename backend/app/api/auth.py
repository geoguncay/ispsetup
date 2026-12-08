"""
Endpoints de autenticación: login, refresh, logout y setup inicial.

Formas de crear el admin:
  1. Sign-up del primer arranque: GET /auth/setup-status + POST /auth/first-run
     (públicos, solo mientras no exista ningún usuario)
  2. Seed por .env (app/core/seed.py), solo si ADMIN_SEED_PASSWORD está definida
  3. POST /api/auth/setup — automatización; requiere ADMIN_SEED_KEY
"""
from fastapi import APIRouter, HTTPException, Request, status
from jose import JWTError
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import func, text
from sqlalchemy.exc import IntegrityError

from app.core.config import settings
from app.core.deps import CurrentUser, DBSession
from app.core.redis import REFRESH_TOKEN_PREFIX, REFRESH_TOKEN_TTL, sessions_client
from app.core.security import (
    create_access_token,
    create_refresh_token,
    decode_token,
    hash_password,
    verify_password,
)
from app.models.company import Company
from app.models.user import User
from app.schemas.user import LoginRequest, RefreshRequest, TokenResponse, UserRead
from app.services.audit_service import AuditAction, audit_detail, log_event

router = APIRouter(prefix="/auth", tags=["auth"])


# ── Schemas exclusivos de /setup ─────────────────────────────────────────────
class SetupRequest(BaseModel):
    seed_key: str = Field(description="Debe coincidir con ADMIN_SEED_KEY del .env")
    email: EmailStr | None = Field(
        default=None,
        description="Si se omite, usa ADMIN_SEED_EMAIL del .env",
    )
    password: str | None = Field(
        default=None,
        min_length=8,
        description="Si se omite, usa ADMIN_SEED_PASSWORD del .env",
    )
    name: str | None = Field(
        default=None,
        description="Si se omite, usa ADMIN_SEED_NAME del .env",
    )


class FirstRunRequest(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    email: EmailStr
    password: str = Field(min_length=8, max_length=128)
    company_name: str | None = Field(default=None, max_length=120)


class SetupStatus(BaseModel):
    needs_setup: bool


class SetupResponse(BaseModel):
    created: bool
    message: str
    email: str


# ── Endpoints ─────────────────────────────────────────────────────────────────
@router.post("/login", response_model=TokenResponse)
async def login(payload: LoginRequest, db: DBSession, request: Request) -> TokenResponse:
    """
    Autentica al usuario con email/password.
    Devuelve access_token (Bearer) y almacena refresh_token en Redis.
    """
    user: User | None = db.query(User).filter(User.email == payload.email).first()

    if not user or not verify_password(payload.password, user.hashed_password):
        log_event(
            db, AuditAction.USER_LOGIN_FAILED,
            entity_type="User", entity_id=payload.email, entity_name=payload.email,
            detail=audit_detail("Inicio de sesión rechazado", reason="invalid_credentials"),
            ip_address=request.client.host if request.client else None,
        )
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Email o contraseña incorrectos",
        )
    if not user.active:
        log_event(
            db, AuditAction.USER_LOGIN_FAILED,
            entity_type="User", entity_id=user.id, entity_name=user.name,
            user_id=user.id, user_name=user.name,
            detail=audit_detail("Inicio de sesión rechazado", reason="inactive_user"),
            ip_address=request.client.host if request.client else None,
        )
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Usuario inactivo. Contacte al administrador.",
        )

    user_id = str(user.id)
    access_token = create_access_token({"sub": user_id, "role": user.role})
    refresh_token = create_refresh_token(user_id)

    # Guardar refresh token en Redis con TTL de 7 días
    await sessions_client.setex(
        f"{REFRESH_TOKEN_PREFIX}{user_id}",
        REFRESH_TOKEN_TTL,
        refresh_token,
    )

    log_event(
        db,
        action=AuditAction.USER_LOGIN,
        entity_type="User",
        entity_id=str(user.id),
        entity_name=user.name,
        user_id=user.id,
        user_name=user.name,
        ip_address=request.client.host if request.client else None,
    )

    return TokenResponse(access_token=access_token, refresh_token=refresh_token)


@router.post("/refresh", response_model=TokenResponse)
async def refresh(payload: RefreshRequest, db: DBSession) -> TokenResponse:
    """
    Valida el refresh token contra Redis y emite un nuevo access token.
    """
    credentials_exception = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Refresh token inválido o expirado",
    )
    try:
        token_data = decode_token(payload.refresh_token)
        if token_data.get("type") != "refresh":
            raise credentials_exception
        user_id: str = token_data.get("sub")
    except JWTError:
        raise credentials_exception

    # Verificar que el token en Redis coincida (invalida logout previo)
    stored = await sessions_client.get(f"{REFRESH_TOKEN_PREFIX}{user_id}")
    if stored != payload.refresh_token:
        raise credentials_exception

    user = db.get(User, user_id)
    if not user or not user.active:
        raise credentials_exception

    new_access = create_access_token({"sub": user_id, "role": user.role})
    new_refresh = create_refresh_token(user_id)

    # Rotar refresh token
    await sessions_client.setex(
        f"{REFRESH_TOKEN_PREFIX}{user_id}",
        REFRESH_TOKEN_TTL,
        new_refresh,
    )

    return TokenResponse(access_token=new_access, refresh_token=new_refresh)


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
async def logout(current_user: CurrentUser, db: DBSession) -> None:
    """
    Invalida el refresh token del usuario en Redis.
    """
    await sessions_client.delete(f"{REFRESH_TOKEN_PREFIX}{str(current_user.id)}")
    log_event(
        db, AuditAction.USER_LOGOUT,
        entity_type="User", entity_id=current_user.id, entity_name=current_user.name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Cierre de sesión"),
    )


@router.get("/me", response_model=UserRead)
async def me(current_user: CurrentUser) -> User:
    """Devuelve el perfil del usuario autenticado."""
    return current_user


@router.get("/setup-status", response_model=SetupStatus)
def setup_status(db: DBSession) -> SetupStatus:
    """Público: indica si el sistema aún no tiene usuarios (primer arranque)."""
    return SetupStatus(needs_setup=(db.query(func.count(User.id)).scalar() or 0) == 0)


@router.post("/first-run", response_model=TokenResponse, status_code=status.HTTP_201_CREATED)
async def first_run(payload: FirstRunRequest, db: DBSession, request: Request) -> TokenResponse:
    """
    Sign-up del primer arranque: crea el administrador inicial y abre sesión.
    Público, pero responde 409 en cuanto exista cualquier usuario.
    """
    already = HTTPException(
        status_code=status.HTTP_409_CONFLICT,
        detail="El sistema ya fue configurado. Inicia sesión.",
    )
    # Serializa peticiones simultáneas para que no se creen dos administradores.
    if db.bind is not None and db.bind.dialect.name == "postgresql":
        db.execute(text("SELECT pg_advisory_xact_lock(727001)"))
    if (db.query(func.count(User.id)).scalar() or 0) > 0:
        db.rollback()
        raise already

    admin = User(
        name=payload.name.strip(),
        email=payload.email,
        hashed_password=hash_password(payload.password),
        role="admin",
        active=True,
    )
    db.add(admin)
    if payload.company_name and payload.company_name.strip():
        company = db.query(Company).first()
        if company:
            company.name = payload.company_name.strip()
        else:
            db.add(Company(name=payload.company_name.strip(), ruc="", address="", phone="", website=""))
    try:
        db.commit()
        db.refresh(admin)
    except IntegrityError:
        db.rollback()
        raise already

    user_id = str(admin.id)
    access_token = create_access_token({"sub": user_id, "role": admin.role})
    refresh_token = create_refresh_token(user_id)
    await sessions_client.setex(f"{REFRESH_TOKEN_PREFIX}{user_id}", REFRESH_TOKEN_TTL, refresh_token)

    log_event(
        db, AuditAction.USER_CREATE,
        entity_type="User", entity_id=admin.id, entity_name=admin.name,
        user_id=admin.id, user_name=admin.name,
        detail=audit_detail("Administrador inicial creado (primer arranque)", email=admin.email, role=admin.role),
        ip_address=request.client.host if request.client else None,
    )
    return TokenResponse(access_token=access_token, refresh_token=refresh_token)


@router.post(
    "/setup",
    response_model=SetupResponse,
    summary="Crear usuario admin inicial",
    description=(
        "Crea el usuario administrador inicial mediante una clave secreta. "
        "Funciona en cualquier entorno (dev y producción). "
        "Requiere que `ADMIN_SEED_KEY` esté definida en las variables de entorno. "
        "Devuelve 409 si ya existe un administrador activo. "
        "Este endpoint es idempotente: llamarlo múltiples veces con la misma clave "
        "no duplica el usuario."
    ),
)
def setup_admin(payload: SetupRequest, db: DBSession) -> SetupResponse:
    """
    **Forma 2** de crear el admin: endpoint protegido por ADMIN_SEED_KEY.

    - Si `ADMIN_SEED_KEY` no está configurada en el .env → 501 Not Implemented
    - Si `seed_key` no coincide → 403 Forbidden
    - Si ya existe un admin activo → 409 Conflict (idempotente: no falla si el email es el mismo)
    - En cualquier otro caso → crea el usuario y devuelve 200
    """
    # 1. Verificar que la clave esté configurada en el servidor
    if not settings.ADMIN_SEED_KEY:
        raise HTTPException(
            status_code=status.HTTP_501_NOT_IMPLEMENTED,
            detail=(
                "ADMIN_SEED_KEY no está configurada. "
                "Agrégala al .env para habilitar este endpoint."
            ),
        )

    # 2. Verificar que la clave enviada coincida
    if payload.seed_key != settings.ADMIN_SEED_KEY:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Clave de setup inválida.",
        )

    # 3. Determinar datos del admin (payload tiene prioridad sobre el .env)
    admin_email = payload.email or settings.ADMIN_SEED_EMAIL
    admin_password = payload.password or settings.ADMIN_SEED_PASSWORD
    admin_name = payload.name or settings.ADMIN_SEED_NAME
    if not admin_password:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Indica una contraseña en la petición o define ADMIN_SEED_PASSWORD.",
        )

    # 4. Verificar si ya existe un usuario con ese email
    existing = db.query(User).filter(User.email == admin_email).first()
    if existing:
        if existing.role == "admin":
            return SetupResponse(
                created=False,
                message=f"El administrador '{admin_email}' ya existe. No se realizaron cambios.",
                email=admin_email,
            )
        # Existe pero no es admin → promoverlo
        existing.role = "admin"
        existing.active = True
        db.commit()
        log_event(
            db, AuditAction.USER_UPDATE,
            entity_type="User", entity_id=existing.id, entity_name=existing.name,
            detail=audit_detail("Usuario promovido a administrador", fields_changed=["role", "active"]),
        )
        return SetupResponse(
            created=False,
            message=f"Usuario '{admin_email}' promovido a administrador.",
            email=admin_email,
        )

    # 5. Verificar que no haya ya otro admin activo (protección extra)
    existing_admin = (
        db.query(User).filter(User.role == "admin", User.active == True).first()
    )
    if existing_admin:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                f"Ya existe un administrador activo ({existing_admin.email}). "
                "Si necesitas crear otro, hazlo desde el panel de usuarios."
            ),
        )

    # 6. Crear el usuario admin
    admin = User(
        name=admin_name,
        email=admin_email,
        hashed_password=hash_password(admin_password),
        role="admin",
        active=True,
    )
    db.add(admin)
    try:
        db.commit()
        db.refresh(admin)
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Conflicto al crear el usuario '{admin_email}'.",
        )

    log_event(
        db, AuditAction.USER_CREATE,
        entity_type="User", entity_id=admin.id, entity_name=admin.name,
        detail=audit_detail("Administrador inicial creado", email=admin.email, role=admin.role),
    )

    return SetupResponse(
        created=True,
        message=f"✅ Administrador '{admin_name}' creado exitosamente con email {admin_email}.",
        email=admin_email,
    )
