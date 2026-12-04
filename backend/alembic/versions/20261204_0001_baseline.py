"""baseline: esquema heredado (create_all + migraciones idempotentes)

Revision ID: 0001_baseline
Revises:
Create Date: 2026-12-04

Hasta ahora el esquema se creaba con `Base.metadata.create_all` más ~2000 líneas de
SQL idempotente en `app/core/database.py`. Este baseline las ejecuta una vez, en el
mismo orden de siempre, así que sirve igual para una base nueva que para una ya
existente (todo es IF NOT EXISTS / con guardas): en esta última solo converge y
registra la versión.

Los cambios de esquema NUEVOS no se agregan a `run_migrations`: se crean como
revisiones de Alembic encadenadas a esta (`alembic revision -m "..."`).
"""
from alembic import op

from app.core.database import Base, run_migrations, run_pre_create_migrations

revision = "0001_baseline"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    engine = op.get_bind().engine
    # Orden obligatorio (ver docstring de run_pre_create_migrations): renames, create_all, columnas.
    run_pre_create_migrations(engine)
    Base.metadata.create_all(bind=engine)
    run_migrations(engine)


def downgrade() -> None:
    raise RuntimeError("El baseline no es reversible.")
