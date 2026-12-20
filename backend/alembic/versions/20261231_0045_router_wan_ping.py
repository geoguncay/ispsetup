"""routers: default_wan_interface y ping_target en formulario de conexión y red

Revision ID: 0045_router_wan_ping
Revises: 0044_lb_resource_samples
Create Date: 2026-12-31

Columnas opcionales de red por router (interfaz WAN por defecto y destino de ping). Idempotente.
"""
import sqlalchemy as sa
from alembic import op

revision = "0045_router_wan_ping"
down_revision = "0044_lb_resource_samples"
branch_labels = None
depends_on = None


def upgrade() -> None:
    cols = {c["name"] for c in sa.inspect(op.get_bind()).get_columns("routers")}
    if "default_wan_interface" not in cols:
        op.add_column("routers", sa.Column("default_wan_interface", sa.String(64), nullable=True))
    if "ping_target" not in cols:
        op.add_column("routers", sa.Column("ping_target", sa.String(64), nullable=True))


def downgrade() -> None:
    cols = {c["name"] for c in sa.inspect(op.get_bind()).get_columns("routers")}
    if "ping_target" in cols:
        op.drop_column("routers", "ping_target")
    if "default_wan_interface" in cols:
        op.drop_column("routers", "default_wan_interface")
