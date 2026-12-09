"""routers: equipo aguas arriba ("Conectado a") para la topologia

Revision ID: 0012_router_uplink
Revises: 0011_plan_burst
Create Date: 2026-12-09

Agrega uplink_type y uplink_id (ambos opcionales). Solo describen la topologia: no tocan
ningun equipo. Idempotente: en una base nueva el baseline ya crea las columnas.
"""
import sqlalchemy as sa
from alembic import op

revision = "0012_router_uplink"
down_revision = "0011_plan_burst"
branch_labels = None
depends_on = None


def upgrade() -> None:
    inspector = sa.inspect(op.get_bind())
    if "routers" not in inspector.get_table_names():
        return
    existing = {column["name"] for column in inspector.get_columns("routers")}
    if "uplink_type" not in existing:
        op.add_column("routers", sa.Column("uplink_type", sa.String(20), nullable=True))
    if "uplink_id" not in existing:
        op.add_column("routers", sa.Column("uplink_id", sa.Uuid(native_uuid=False), nullable=True))
        op.create_index("ix_routers_uplink_id", "routers", ["uplink_id"])


def downgrade() -> None:
    inspector = sa.inspect(op.get_bind())
    if "routers" not in inspector.get_table_names():
        return
    existing = {column["name"] for column in inspector.get_columns("routers")}
    if "uplink_id" in existing:
        op.drop_index("ix_routers_uplink_id", table_name="routers")
        op.drop_column("routers", "uplink_id")
    if "uplink_type" in existing:
        op.drop_column("routers", "uplink_type")
