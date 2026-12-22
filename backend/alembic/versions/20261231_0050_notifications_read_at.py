"""Add notifications_read_at to users (marca de leído de la campana/centro de notificaciones).

Revision ID: 0050_notifications_read_at
Revises: 0049_notification_preferences
Create Date: 2026-12-31
"""
from alembic import op
import sqlalchemy as sa


revision = "0050_notifications_read_at"
down_revision = "0049_notification_preferences"
branch_labels = None
depends_on = None


def _existing_columns(bind, table_name: str) -> set[str]:
    inspector = sa.inspect(bind)
    if table_name not in inspector.get_table_names():
        return set()
    return {c["name"] for c in inspector.get_columns(table_name)}


def upgrade() -> None:
    bind = op.get_bind()
    if "notifications_read_at" not in _existing_columns(bind, "users"):
        op.add_column("users", sa.Column("notifications_read_at", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    bind = op.get_bind()
    if "notifications_read_at" in _existing_columns(bind, "users"):
        op.drop_column("users", "notifications_read_at")
