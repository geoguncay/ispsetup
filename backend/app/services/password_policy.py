"""
Política de contraseñas: la longitud mínima viene de Ajustes > Seguridad
(`sec_password_min_length`). Se valida en el servicio, no en el schema, para que
el valor configurado sea el que realmente aplica.
"""
from datetime import UTC, datetime, timedelta

from fastapi import HTTPException, status

from app.models.system_settings import SystemSettings

LONGITUD_MINIMA_POR_DEFECTO = 8


def longitud_minima_password(db) -> int:
    cfg = db.query(SystemSettings).first()
    return cfg.sec_password_min_length if cfg else LONGITUD_MINIMA_POR_DEFECTO


def validar_password(db, password: str) -> None:
    minimo = longitud_minima_password(db)
    if len(password) < minimo:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"La contraseña debe tener al menos {minimo} caracteres",
        )


# ── Expiración ────────────────────────────────────────────────────────────────
# Con la contraseña vencida, el usuario solo puede consultar su sesión, cerrarla
# y cambiar su propia contraseña (PUT /users/{su id}).
def rutas_permitidas_con_contrasena_vencida(path: str, method: str, user_id) -> bool:
    if path in ("/api/auth/me", "/api/auth/logout"):
        return True
    return method == "PUT" and path == f"/api/users/{user_id}"


def contrasena_expirada(db, user) -> bool:
    cfg = db.query(SystemSettings).first()
    dias = cfg.sec_password_expiration_days if cfg else 0
    if dias <= 0:
        return False  # 0 = sin expiración
    referencia = user.password_changed_at or user.created_at
    if referencia is None:
        return False
    if referencia.tzinfo is None:
        referencia = referencia.replace(tzinfo=UTC)
    return datetime.now(UTC) - referencia > timedelta(days=dias)
