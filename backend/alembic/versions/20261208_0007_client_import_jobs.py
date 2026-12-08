"""client_import_jobs: importacion masiva de clientes en segundo plano

Revision ID: 0007_client_import_jobs
Revises: 0006_traffic_samples_no_pk
Create Date: 2026-12-08

Idempotente: en una base nueva el baseline ya crea la tabla desde el modelo.
"""
from alembic import op

from app.models.client_import_job import ClientImportJob

revision = "0007_client_import_jobs"
down_revision = "0006_traffic_samples_no_pk"
branch_labels = None
depends_on = None


def upgrade() -> None:
    ClientImportJob.__table__.create(bind=op.get_bind(), checkfirst=True)


def downgrade() -> None:
    ClientImportJob.__table__.drop(bind=op.get_bind(), checkfirst=True)
