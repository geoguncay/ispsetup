"""
Migración de esquema para el rol `migrate`: Alembic bajo un lock de PostgreSQL.

El lock asegura que, aunque se levanten dos `migrate` a la vez (dos nodos, un
reinicio solapado), solo uno migra y el otro espera y encuentra todo al día.
"""
import logging
from contextlib import contextmanager
from pathlib import Path

from alembic.config import Config
from alembic.runtime.migration import MigrationContext
from alembic.script import ScriptDirectory
from sqlalchemy import text
from sqlalchemy.engine import Engine

from alembic import command

logger = logging.getLogger(__name__)

BACKEND_DIR = Path(__file__).resolve().parents[2]
# Clave arbitraria pero estable del advisory lock ("ispsetup" → bigint fijo).
MIGRATION_LOCK_KEY = 7_315_020_001


def alembic_config() -> Config:
    return Config(str(BACKEND_DIR / "alembic.ini"))


@contextmanager
def migration_lock(engine: Engine):
    """Lock de sesión de PostgreSQL; en SQLite (tests) no hace nada."""
    if engine.dialect.name != "postgresql":
        yield
        return
    with engine.connect().execution_options(isolation_level="AUTOCOMMIT") as conn:
        logger.info("Esperando el lock de migración...")
        conn.execute(text("SELECT pg_advisory_lock(:k)"), {"k": MIGRATION_LOCK_KEY})
        try:
            yield
        finally:
            conn.execute(text("SELECT pg_advisory_unlock(:k)"), {"k": MIGRATION_LOCK_KEY})


def upgrade_to_head(engine: Engine) -> None:
    with migration_lock(engine):
        command.upgrade(alembic_config(), "head")


def schema_is_current(engine: Engine) -> bool:
    """True si la BD está en la última revisión de Alembic."""
    head = ScriptDirectory.from_config(alembic_config()).get_current_head()
    with engine.connect() as conn:
        return MigrationContext.configure(conn).get_current_revision() == head
