"""
Entorno de Alembic. La URL sale de app.core.config (DATABASE_URL).

Se ejecuta en AUTOCOMMIT y sin DDL transaccional: el baseline reutiliza las
migraciones idempotentes heredadas (`run_migrations`), que deben confirmar
sentencia a sentencia para no retener ACCESS EXCLUSIVE (ver
tests/test_migrations_locking.py). Las revisiones nuevas son DDL normal.
"""
import importlib
import pkgutil

from alembic import context
from sqlalchemy import create_engine

import app.models as models_pkg
from app.core.config import settings
from app.core.database import Base

# Registrar TODOS los modelos en Base.metadata (app/models/__init__.py no los importa todos).
for _mod in pkgutil.iter_modules(models_pkg.__path__):
    importlib.import_module(f"app.models.{_mod.name}")

target_metadata = Base.metadata


def run_migrations_offline() -> None:
    context.configure(
        url=settings.DATABASE_URL,
        target_metadata=target_metadata,
        literal_binds=True,
        transactional_ddl=False,
    )
    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    engine = create_engine(settings.DATABASE_URL, pool_pre_ping=True)
    with engine.connect().execution_options(isolation_level="AUTOCOMMIT") as connection:
        context.configure(
            connection=connection,
            target_metadata=target_metadata,
            transactional_ddl=False,
            transaction_per_migration=False,
        )
        with context.begin_transaction():
            context.run_migrations()
    engine.dispose()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
