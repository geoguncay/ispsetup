"""client_import_jobs: kind y params (operaciones masivas genericas)

Revision ID: 0008_bulk_job_kind
Revises: 0007_client_import_jobs
Create Date: 2026-12-08

Idempotente: en una base nueva el baseline ya crea la tabla con las columnas; en una existente
agrega `kind` y `params` solo si faltan.
"""
import sqlalchemy as sa
from alembic import op

from app.models.client_import_job import ClientImportJob

revision = "0008_bulk_job_kind"
down_revision = "0007_client_import_jobs"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if "client_import_jobs" not in inspector.get_table_names():
        ClientImportJob.__table__.create(bind=bind)
        return
    existing = {c["name"] for c in inspector.get_columns("client_import_jobs")}
    if "kind" not in existing:
        op.add_column("client_import_jobs", sa.Column("kind", sa.String(30), nullable=False, server_default="import_quick"))
        op.create_index("ix_client_import_jobs_kind", "client_import_jobs", ["kind"])
    if "params" not in existing:
        op.add_column("client_import_jobs", sa.Column("params", sa.JSON(), nullable=False, server_default="{}"))


def downgrade() -> None:
    op.drop_index("ix_client_import_jobs_kind", table_name="client_import_jobs")
    op.drop_column("client_import_jobs", "params")
    op.drop_column("client_import_jobs", "kind")
