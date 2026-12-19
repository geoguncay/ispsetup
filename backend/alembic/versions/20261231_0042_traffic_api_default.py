"""traffic_accounting 'api': nuevo modo por defecto (sondeo por API, sin IP de ISPSETUP).

Revision ID: 0042_traffic_api_default
Revises: 0041_client_terminations
Create Date: 2026-12-31

Los routers existentes conservan su modo. Solo cambia el valor por defecto de la
columna, para los routers que se den de alta a partir de ahora.
"""
import sqlalchemy as sa
from alembic import op

revision = "0042_traffic_api_default"
down_revision = "0041_client_terminations"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return
    op.alter_column(
        "routers",
        "traffic_accounting",
        existing_type=sa.String(30),
        server_default="api",
        existing_nullable=False,
    )


def downgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return
    op.alter_column(
        "routers",
        "traffic_accounting",
        existing_type=sa.String(30),
        server_default="traffic_flow",
        existing_nullable=False,
    )
