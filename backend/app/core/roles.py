"""
Roles de ejecución del monolito.

Una sola base de código / imagen; el rol decide qué proceso arranca y qué
configuración es obligatoria. Ver docs/ARQUITECTURA_ROLES.md.
"""
from collections.abc import Callable
from dataclasses import dataclass

from app.core.config import Settings


@dataclass(frozen=True)
class Role:
    name: str
    description: str
    # Variables de Settings que el rol necesita (además de DATABASE_URL, siempre requerida).
    required: tuple[str, ...] = ()
    # Condición adicional para exigir variables solo en ciertos casos.
    conditional: Callable[[Settings], tuple[str, ...]] | None = None


ROLES: dict[str, Role] = {
    "api": Role(
        "api",
        "REST + WebSocket (uvicorn en desarrollo, gunicorn en producción)",
        required=("REDIS_URL", "SECRET_KEY", "FERNET_KEY"),
        # Si la API todavía migra/siembra al arrancar (solo en development), necesita la clave del seed.
        conditional=lambda s: (
            ("ADMIN_SEED_PASSWORD",)
            if s.ENVIRONMENT == "development" and s.RUN_STARTUP_MIGRATIONS
            else ()
        ),
    ),
    "worker": Role(
        "worker",
        "Worker Celery (tareas de fondo y sondeo de equipos)",
        required=("REDIS_URL", "FERNET_KEY"),
    ),
    "beat": Role("beat", "Planificador Celery Beat (debe haber una sola instancia)", required=("REDIS_URL",)),
    "collector": Role("collector", "Colector NetFlow v9 (UDP)", required=("REDIS_URL",)),
    "migrate": Role(
        "migrate",
        "Job de una sola vez: migra el esquema y siembra el administrador",
        required=("ADMIN_SEED_PASSWORD",),
    ),
}


def missing_settings(role: Role, settings: Settings) -> list[str]:
    """Nombres de variables obligatorias para el rol que están vacías."""
    names = role.required + (role.conditional(settings) if role.conditional else ())
    return [n for n in names if not getattr(settings, n, None)]
