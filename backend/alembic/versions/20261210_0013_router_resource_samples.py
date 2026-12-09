"""router_resource_samples: historial de CPU, memoria, disco, temperatura y sesiones

Revision ID: 0013_router_resources
Revises: 0012_router_uplink
Create Date: 2026-12-10

Tabla nueva, solo de lectura para las graficas de Estadisticas. Idempotente: en una base nueva
el baseline ya la crea.
"""
import sqlalchemy as sa
from alembic import op

revision = "0013_router_resources"
down_revision = "0012_router_uplink"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if "router_resource_samples" in sa.inspect(op.get_bind()).get_table_names():
        return
    op.create_table(
        "router_resource_samples",
        sa.Column("router_id", sa.Uuid(native_uuid=False), sa.ForeignKey("routers.id", ondelete="CASCADE"), nullable=False),
        sa.Column("timestamp", sa.DateTime(timezone=True), nullable=False),
        sa.Column("cpu_load", sa.Integer(), nullable=True),
        sa.Column("free_memory", sa.BigInteger(), nullable=True),
        sa.Column("total_memory", sa.BigInteger(), nullable=True),
        sa.Column("free_disk", sa.BigInteger(), nullable=True),
        sa.Column("total_disk", sa.BigInteger(), nullable=True),
        sa.Column("temperature", sa.Float(), nullable=True),
        sa.Column("pppoe_sessions", sa.Integer(), nullable=True),
        sa.Column("dhcp_leases", sa.Integer(), nullable=True),
        sa.PrimaryKeyConstraint("router_id", "timestamp"),
    )
    op.create_index("ix_router_resource_samples_ts", "router_resource_samples", ["timestamp"])


def downgrade() -> None:
    op.drop_index("ix_router_resource_samples_ts", table_name="router_resource_samples")
    op.drop_table("router_resource_samples")
