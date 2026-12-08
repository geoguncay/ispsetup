"""plans: velocidad de rafaga y tiempo de rafaga

Revision ID: 0011_plan_burst
Revises: 0010_retire_accounting_v6
Create Date: 2026-12-08

Agrega burst_limit_up_kbps, burst_limit_down_kbps y burst_time_seconds. Junto con
burst_threshold_* (ya existentes) completan los cuatro datos de la rafaga de RouterOS.
Idempotente: en una base nueva el baseline ya crea las columnas.
"""
import sqlalchemy as sa
from alembic import op

revision = "0011_plan_burst"
down_revision = "0010_retire_accounting_v6"
branch_labels = None
depends_on = None

COLUMNS = ("burst_limit_up_kbps", "burst_limit_down_kbps", "burst_time_seconds")


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if "plans" not in inspector.get_table_names():
        return
    existing = {column["name"] for column in inspector.get_columns("plans")}
    for name in COLUMNS:
        if name not in existing:
            op.add_column("plans", sa.Column(name, sa.Integer(), nullable=True))


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if "plans" not in inspector.get_table_names():
        return
    existing = {column["name"] for column in inspector.get_columns("plans")}
    for name in COLUMNS:
        if name in existing:
            op.drop_column("plans", name)
