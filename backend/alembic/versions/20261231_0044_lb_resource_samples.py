"""load_balancer_resource_samples: historial de CPU, memoria, disco, temperatura y DHCP en balanceadores

Revision ID: 0044_lb_resource_samples
Revises: 0043_app_usage_samples
Create Date: 2026-12-31

Tabla nueva para la tarjeta Estado del equipo en Estadísticas de Balanceadores. Idempotente.
"""
import sqlalchemy as sa
from alembic import op

revision = "0044_lb_resource_samples"
down_revision = "0043_app_usage_samples"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if "load_balancer_resource_samples" in sa.inspect(op.get_bind()).get_table_names():
        return
    op.create_table(
        "load_balancer_resource_samples",
        sa.Column("load_balancer_id", sa.Uuid(native_uuid=False), sa.ForeignKey("load_balancers.id", ondelete="CASCADE"), nullable=False),
        sa.Column("timestamp", sa.DateTime(timezone=True), nullable=False),
        sa.Column("cpu_load", sa.Integer(), nullable=True),
        sa.Column("free_memory", sa.BigInteger(), nullable=True),
        sa.Column("total_memory", sa.BigInteger(), nullable=True),
        sa.Column("free_disk", sa.BigInteger(), nullable=True),
        sa.Column("total_disk", sa.BigInteger(), nullable=True),
        sa.Column("temperature", sa.Float(), nullable=True),
        sa.Column("pppoe_sessions", sa.Integer(), nullable=True),
        sa.Column("dhcp_leases", sa.Integer(), nullable=True),
        sa.PrimaryKeyConstraint("load_balancer_id", "timestamp"),
    )
    op.create_index("ix_lb_resource_samples_ts", "load_balancer_resource_samples", ["timestamp"])


def downgrade() -> None:
    op.drop_index("ix_lb_resource_samples_ts", table_name="load_balancer_resource_samples")
    op.drop_table("load_balancer_resource_samples")
