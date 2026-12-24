"""Conserva la MAC del equipo que generó cada muestra pendiente.

Revision ID: 0054_traffic_device_mac
Revises: 0053_app_usage_ip
"""
from alembic import op
import sqlalchemy as sa

revision = "0054_traffic_device_mac"
down_revision = "0053_app_usage_ip"
branch_labels = None
depends_on = None


def upgrade() -> None:
    for table in ("traffic_samples", "app_usage_samples"):
        columns = {column["name"] for column in sa.inspect(op.get_bind()).get_columns(table)}
        if "device_mac" not in columns:
            op.add_column(table, sa.Column("device_mac", sa.String(length=17), nullable=True))


def downgrade() -> None:
    op.drop_column("app_usage_samples", "device_mac")
    op.drop_column("traffic_samples", "device_mac")
