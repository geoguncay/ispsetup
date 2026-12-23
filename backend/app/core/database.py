"""
Base SQLAlchemy declarativa y motor de base de datos.
"""
from sqlalchemy import create_engine, text
from sqlalchemy.orm import DeclarativeBase, sessionmaker

from app.core.config import settings
from app.core.schema_patches import POSTGRES_PATCHES

# SQLite (tests) no soporta pool_size ni max_overflow
_is_sqlite = settings.DATABASE_URL.startswith("sqlite")

_engine_kwargs: dict = {"pool_pre_ping": True}
if not _is_sqlite:
    _engine_kwargs["pool_size"] = 10
    _engine_kwargs["max_overflow"] = 20

engine = create_engine(settings.DATABASE_URL, **_engine_kwargs)

SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


class Base(DeclarativeBase):
    pass


def run_pre_create_migrations(bind_engine) -> None:
    """
    Renombra tablas heredadas ANTES de `Base.metadata.create_all`.

    `create_all` solo crea tablas que no existen bajo el nombre actual del modelo. Si un
    rename de tabla (p. ej. `gateways` → `routers`) se detecta después de `create_all`,
    `create_all` ya habrá creado una tabla `routers` vacía con ese nombre, y el guard de
    `run_migrations` (`... AND NOT EXISTS routers`) se salta el rename para siempre —
    dejando los datos reales huérfanos en `gateways` y una tabla `routers` vacía en su
    lugar. Por eso los renames de tabla (no los ADD/RENAME COLUMN) deben ir aquí, y esta
    función debe llamarse antes de `create_all` en `main.py`.
    """
    if str(bind_engine.url).startswith("sqlite"):
        return
    with bind_engine.connect() as conn:
        conn.execute(text("""
        DO $$
        BEGIN
            IF EXISTS (
                SELECT 1 FROM information_schema.tables
                WHERE table_schema = 'public' AND table_name = 'gateways'
            ) AND NOT EXISTS (
                SELECT 1 FROM information_schema.tables
                WHERE table_schema = 'public' AND table_name = 'routers'
            ) THEN
                ALTER TABLE gateways RENAME TO routers;
            END IF;
        END $$;
        """))
        conn.execute(text("""
        DO $$
        BEGIN
            IF EXISTS (
                SELECT 1 FROM information_schema.tables
                WHERE table_schema = 'public' AND table_name = 'mikrotik_sync_queue'
            ) AND NOT EXISTS (
                SELECT 1 FROM information_schema.tables
                WHERE table_schema = 'public' AND table_name = 'router_sync_queue'
            ) THEN
                ALTER TABLE mikrotik_sync_queue RENAME TO router_sync_queue;
            END IF;
        END $$;
        """))
        conn.commit()


def run_migrations(bind_engine) -> None:
    """
    Ejecuta migraciones simples de base de datos para agregar las nuevas columnas a la tabla routers.

    Los RENAME de tabla viven en `run_pre_create_migrations` (debe correr antes de
    `create_all`); las sentencias de `schema_patches.POSTGRES_PATCHES` son ADD COLUMN /
    RENAME COLUMN sobre tablas que ya existen con su nombre final, seguras después de `create_all`.
    """
    if str(bind_engine.url).startswith("sqlite"):
        return
    # AUTOCOMMIT: cada sentencia confirma y libera su bloqueo al instante. Todas son
    # idempotentes (IF NOT EXISTS / DO $$ con guardas), así que re-ejecutar converge.
    # Con una sola transacción larga, los ALTER TABLE ya ejecutados mantenían ACCESS
    # EXCLUSIVE sobre sus tablas hasta el final; un worker de Celery con una lectura
    # abierta en `load_balancers` que pedía una segunda conexión a `system_settings`
    # quedaba esperando a la migración, y la migración esperando al worker
    # (bloqueo circular a nivel de aplicación: la API nunca terminaba de arrancar).
    with bind_engine.connect().execution_options(isolation_level="AUTOCOMMIT") as conn:
        for statement in POSTGRES_PATCHES:
            conn.execute(text(statement))
