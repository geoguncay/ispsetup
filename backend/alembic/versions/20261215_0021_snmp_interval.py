"""system_settings.snmp_interval_minutes: intervalo del sondeo SNMP configurable desde Ajustes

Revision ID: 0021_snmp_interval
Revises: 0020_equipment_snmp
Create Date: 2026-12-15

Idempotente. Por defecto 5 minutos (el intervalo fijo anterior).
"""
import sqlalchemy as sa
from alembic import op

revision = "0021_snmp_interval"
down_revision = "0020_equipment_snmp"
branch_labels = None
depends_on = None


def upgrade() -> None:
    columns = {c["name"] for c in sa.inspect(op.get_bind()).get_columns("system_settings")}
    if "snmp_interval_minutes" not in columns:
        op.add_column("system_settings",
                      sa.Column("snmp_interval_minutes", sa.Integer(), nullable=False, server_default=sa.text("5")))


def downgrade() -> None:
    op.drop_column("system_settings", "snmp_interval_minutes")
