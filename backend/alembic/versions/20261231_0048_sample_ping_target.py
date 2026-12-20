"""Add ping_target column to router_resource_samples and load_balancer_resource_samples.

Revision ID: 0048_sample_ping_target
Revises: 0047_lb_network_capacity
Create Date: 2026-12-31
"""
from alembic import op
import sqlalchemy as sa


revision = "0048_sample_ping_target"
down_revision = "0047_lb_network_capacity"
branch_labels = None
depends_on = None


def _existing_columns(bind, table_name: str) -> set[str]:
    inspector = sa.inspect(bind)
    if table_name not in inspector.get_table_names():
        return set()
    return {c["name"] for c in inspector.get_columns(table_name)}


def upgrade() -> None:
    bind = op.get_bind()
    for table in ("router_resource_samples", "load_balancer_resource_samples"):
        cols = _existing_columns(bind, table)
        if "ping_target" not in cols:
            op.add_column(table, sa.Column("ping_target", sa.String(length=64), nullable=True))


def downgrade() -> None:
    bind = op.get_bind()
    for table in ("load_balancer_resource_samples", "router_resource_samples"):
        cols = _existing_columns(bind, table)
        if "ping_target" in cols:
            op.drop_column(table, "ping_target")
