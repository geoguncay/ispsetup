"""load_balancers: default_wan_interface, ping_target, bandwidth_up y bandwidth_down

Revision ID: 0047_lb_network_capacity
Revises: 0046_device_latency_samples
Create Date: 2026-12-31

Parámetros de red y capacidad en formulario de alta/edición de balanceadores (igual que routers).
"""
import sqlalchemy as sa
from alembic import op

revision = "0047_lb_network_capacity"
down_revision = "0046_device_latency_samples"
branch_labels = None
depends_on = None


def upgrade() -> None:
    cols = {c["name"] for c in sa.inspect(op.get_bind()).get_columns("load_balancers")}
    if "default_wan_interface" not in cols:
        op.add_column("load_balancers", sa.Column("default_wan_interface", sa.String(64), nullable=True))
    if "ping_target" not in cols:
        op.add_column("load_balancers", sa.Column("ping_target", sa.String(64), nullable=True))
    if "bandwidth_up" not in cols:
        op.add_column("load_balancers", sa.Column("bandwidth_up", sa.Integer(), nullable=True, server_default="0"))
    if "bandwidth_down" not in cols:
        op.add_column("load_balancers", sa.Column("bandwidth_down", sa.Integer(), nullable=True, server_default="0"))


def downgrade() -> None:
    cols = {c["name"] for c in sa.inspect(op.get_bind()).get_columns("load_balancers")}
    for col in ("bandwidth_down", "bandwidth_up", "ping_target", "default_wan_interface"):
        if col in cols:
            op.drop_column("load_balancers", col)
