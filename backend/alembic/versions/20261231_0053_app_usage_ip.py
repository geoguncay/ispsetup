"""Guarda y atribuye uso por app de equipos aún no asignados.

Revision ID: 0053_app_usage_ip
Revises: 0052_traffic_sample_ip
"""
from alembic import op
import sqlalchemy as sa

revision = "0053_app_usage_ip"
down_revision = "0052_traffic_sample_ip"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.alter_column("app_usage_samples", "client_id", existing_type=sa.CHAR(length=32), nullable=True)
    op.add_column("app_usage_samples", sa.Column("ip_address", sa.String(length=45), nullable=True))
    op.create_index(
        "ix_app_usage_router_ip_ts",
        "app_usage_samples",
        ["router_id", "ip_address", "timestamp"],
    )


def downgrade() -> None:
    op.drop_index("ix_app_usage_router_ip_ts", table_name="app_usage_samples")
    op.drop_column("app_usage_samples", "ip_address")
    # client_id se conserva nullable para no borrar datos de equipos pendientes.
