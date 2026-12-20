"""latency_ms y packet_loss en router_resource_samples y load_balancer_resource_samples

Revision ID: 0046_device_latency_samples
Revises: 0045_router_wan_ping
Create Date: 2026-12-31

Añade latencia (ms) y pérdida de paquetes (%) medidas cada minuto hacia el Ping Target del equipo.
"""
import sqlalchemy as sa
from alembic import op

revision = "0046_device_latency_samples"
down_revision = "0045_router_wan_ping"
branch_labels = None
depends_on = None

TABLES = ("router_resource_samples", "load_balancer_resource_samples")


def upgrade() -> None:
    insp = sa.inspect(op.get_bind())
    existing_tables = set(insp.get_table_names())
    for table in TABLES:
        if table not in existing_tables:
            continue
        cols = {c["name"] for c in insp.get_columns(table)}
        if "latency_ms" not in cols:
            op.add_column(table, sa.Column("latency_ms", sa.Float(), nullable=True))
        if "packet_loss" not in cols:
            op.add_column(table, sa.Column("packet_loss", sa.Integer(), nullable=True))


def downgrade() -> None:
    insp = sa.inspect(op.get_bind())
    existing_tables = set(insp.get_table_names())
    for table in TABLES:
        if table not in existing_tables:
            continue
        cols = {c["name"] for c in insp.get_columns(table)}
        if "packet_loss" in cols:
            op.drop_column(table, "packet_loss")
        if "latency_ms" in cols:
            op.drop_column(table, "latency_ms")
