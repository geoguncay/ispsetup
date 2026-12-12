"""device_network_identity: identidad de red y separación de IP de gestión (VPN) vs LAN.

Revision ID: 0030_device_network_identity
Revises: 0029_client_access_point
Create Date: 2026-12-24

Idempotente: en bases nuevas el baseline ya incluye estas columnas.
Añade `access_type`, `lan_ip` y `network_fingerprint` a `routers` y `load_balancers`,
y rellena `access_type = 'zerotier'` en equipos que ya tienen `zerotier_node_id`.
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0030_device_network_identity"
down_revision = "0029_client_access_point"
branch_labels = None
depends_on = None

JSON_TYPE = sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def _add_columns(table: str) -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    cols = {c["name"] for c in inspector.get_columns(table)}
    with op.batch_alter_table(table) as batch:
        if "access_type" not in cols:
            batch.add_column(sa.Column("access_type", sa.String(length=20), nullable=True))
        if "lan_ip" not in cols:
            batch.add_column(sa.Column("lan_ip", sa.String(length=45), nullable=True))
        if "network_fingerprint" not in cols:
            batch.add_column(sa.Column("network_fingerprint", JSON_TYPE, nullable=True))

    bind.execute(
        sa.text(
            f"UPDATE {table} SET access_type = 'zerotier' "
            "WHERE zerotier_node_id IS NOT NULL AND access_type IS NULL"
        )
    )


def upgrade() -> None:
    _add_columns("routers")
    _add_columns("load_balancers")


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    for table in ("routers", "load_balancers"):
        cols = {c["name"] for c in inspector.get_columns(table)}
        with op.batch_alter_table(table) as batch:
            for col in ("network_fingerprint", "lan_ip", "access_type"):
                if col in cols:
                    batch.drop_column(col)
