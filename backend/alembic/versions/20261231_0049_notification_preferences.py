"""Add notification_preferences and in_app_notifications_enabled to system_settings and users.

Revision ID: 0049_notification_preferences
Revises: 0048_sample_ping_target
Create Date: 2026-12-31
"""
from alembic import op
import sqlalchemy as sa


revision = "0049_notification_preferences"
down_revision = "0048_sample_ping_target"
branch_labels = None
depends_on = None


def _existing_columns(bind, table_name: str) -> set[str]:
    inspector = sa.inspect(bind)
    if table_name not in inspector.get_table_names():
        return set()
    return {c["name"] for c in inspector.get_columns(table_name)}


def upgrade() -> None:
    bind = op.get_bind()
    sys_cols = _existing_columns(bind, "system_settings")
    if "in_app_notifications_enabled" not in sys_cols:
        op.add_column(
            "system_settings",
            sa.Column("in_app_notifications_enabled", sa.Boolean(), nullable=False, server_default=sa.true()),
        )
    if "notification_preferences" not in sys_cols:
        op.add_column("system_settings", sa.Column("notification_preferences", sa.JSON(), nullable=True))

    user_cols = _existing_columns(bind, "users")
    if "notification_preferences" not in user_cols:
        op.add_column("users", sa.Column("notification_preferences", sa.JSON(), nullable=True))


def downgrade() -> None:
    bind = op.get_bind()
    user_cols = _existing_columns(bind, "users")
    if "notification_preferences" in user_cols:
        op.drop_column("users", "notification_preferences")

    sys_cols = _existing_columns(bind, "system_settings")
    if "notification_preferences" in sys_cols:
        op.drop_column("system_settings", "notification_preferences")
    if "in_app_notifications_enabled" in sys_cols:
        op.drop_column("system_settings", "in_app_notifications_enabled")
