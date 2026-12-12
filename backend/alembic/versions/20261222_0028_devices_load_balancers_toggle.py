"""devices_lb_toggle: opción para activar/desactivar Balanceadores en Dispositivos

Revision ID: 0028_devices_lb_toggle
Revises: 0027_access_points_devices
Create Date: 2026-12-22

Idempotente: en una base nueva el baseline ya crea la columna.
"""
import sqlalchemy as sa

from alembic import op

revision = "0028_devices_lb_toggle"
down_revision = "0027_access_points_devices"
branch_labels = None
depends_on = None


def upgrade() -> None:
    cols = {c["name"] for c in sa.inspect(op.get_bind()).get_columns("system_settings")}
    if "devices_load_balancers_enabled" not in cols:
        op.add_column(
            "system_settings",
            sa.Column("devices_load_balancers_enabled", sa.Boolean(), nullable=False, server_default=sa.true()),
        )


def downgrade() -> None:
    op.drop_column("system_settings", "devices_load_balancers_enabled")
