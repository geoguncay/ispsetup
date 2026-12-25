"""Jitter (variación de latencia) en las muestras de recursos de routers y balanceadores.

Revision ID: 0056_resource_jitter
Revises: 0055_user_password_changed_at
"""
import sqlalchemy as sa

from alembic import op

revision = "0056_resource_jitter"
down_revision = "0055_user_password_changed_at"
branch_labels = None
depends_on = None


def upgrade() -> None:
    for table in ("router_resource_samples", "load_balancer_resource_samples"):
        columns = {column["name"] for column in sa.inspect(op.get_bind()).get_columns(table)}
        if "jitter_ms" not in columns:
            op.add_column(table, sa.Column("jitter_ms", sa.Float(), nullable=True))


def downgrade() -> None:
    op.drop_column("load_balancer_resource_samples", "jitter_ms")
    op.drop_column("router_resource_samples", "jitter_ms")
