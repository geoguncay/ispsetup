"""client_inventory_items: IP del equipo y bandera "usa la IP del cliente"

Revision ID: 0015_client_inventory_ip
Revises: 0014_client_documents
Create Date: 2026-12-11

Agrega ip_address (IP propia del equipo) y uses_client_ip (el equipo usa la IP de la conexión del
cliente). Idempotente: en una base nueva el baseline ya crea las columnas.
"""
import sqlalchemy as sa
from alembic import op

revision = "0015_client_inventory_ip"
down_revision = "0014_client_documents"
branch_labels = None
depends_on = None

TABLE = "client_inventory_items"


def upgrade() -> None:
    inspector = sa.inspect(op.get_bind())
    if TABLE not in inspector.get_table_names():
        return
    existing = {column["name"] for column in inspector.get_columns(TABLE)}
    if "ip_address" not in existing:
        op.add_column(TABLE, sa.Column("ip_address", sa.String(45), nullable=True))
    if "uses_client_ip" not in existing:
        op.add_column(
            TABLE,
            sa.Column("uses_client_ip", sa.Boolean(), nullable=False, server_default=sa.false()),
        )


def downgrade() -> None:
    inspector = sa.inspect(op.get_bind())
    if TABLE not in inspector.get_table_names():
        return
    existing = {column["name"] for column in inspector.get_columns(TABLE)}
    for name in ("uses_client_ip", "ip_address"):
        if name in existing:
            op.drop_column(TABLE, name)
