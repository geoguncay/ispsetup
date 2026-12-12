"""client_statuses.jitter_ms: variación de la latencia del último ping

Revision ID: 0022_client_status_jitter
Revises: 0021_snmp_interval
Create Date: 2026-12-16

Idempotente.
"""
import sqlalchemy as sa
from alembic import op

revision = "0022_client_status_jitter"
down_revision = "0021_snmp_interval"
branch_labels = None
depends_on = None


def upgrade() -> None:
    columns = {c["name"] for c in sa.inspect(op.get_bind()).get_columns("client_statuses")}
    if "jitter_ms" not in columns:
        op.add_column("client_statuses", sa.Column("jitter_ms", sa.Float(), nullable=True))


def downgrade() -> None:
    op.drop_column("client_statuses", "jitter_ms")
