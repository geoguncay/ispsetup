"""telegram_alerts: configuración de Telegram Bot, chequeo de Internet y alertas por equipo.

Revision ID: 0032_telegram_alerts
Revises: 0031_map_canvas_views
Create Date: 2026-12-26

Idempotente: en bases nuevas el baseline ya incluye estas columnas.
"""
import sqlalchemy as sa
from alembic import op

revision = "0032_telegram_alerts"
down_revision = "0031_map_canvas_views"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)

    sys_cols = {c["name"] for c in inspector.get_columns("system_settings")}
    with op.batch_alter_table("system_settings") as batch:
        if "tg_enabled" not in sys_cols:
            batch.add_column(sa.Column("tg_enabled", sa.Boolean(), nullable=False, server_default=sa.false()))
        if "tg_bot_token_encrypted" not in sys_cols:
            batch.add_column(sa.Column("tg_bot_token_encrypted", sa.Text(), nullable=True))
        if "tg_chat_id" not in sys_cols:
            batch.add_column(sa.Column("tg_chat_id", sa.String(length=200), nullable=True))
        if "tg_thread_id" not in sys_cols:
            batch.add_column(sa.Column("tg_thread_id", sa.Integer(), nullable=True))
        if "tg_notify_router_down" not in sys_cols:
            batch.add_column(sa.Column("tg_notify_router_down", sa.Boolean(), nullable=False, server_default=sa.true()))
        if "tg_notify_lb_down" not in sys_cols:
            batch.add_column(sa.Column("tg_notify_lb_down", sa.Boolean(), nullable=False, server_default=sa.true()))
        if "tg_notify_no_internet" not in sys_cols:
            batch.add_column(sa.Column("tg_notify_no_internet", sa.Boolean(), nullable=False, server_default=sa.true()))
        if "tg_notify_wan_degraded" not in sys_cols:
            batch.add_column(sa.Column("tg_notify_wan_degraded", sa.Boolean(), nullable=False, server_default=sa.true()))
        if "tg_notify_recovery" not in sys_cols:
            batch.add_column(sa.Column("tg_notify_recovery", sa.Boolean(), nullable=False, server_default=sa.true()))
        if "internet_check_enabled" not in sys_cols:
            batch.add_column(sa.Column("internet_check_enabled", sa.Boolean(), nullable=False, server_default=sa.true()))
        if "internet_check_targets" not in sys_cols:
            batch.add_column(sa.Column("internet_check_targets", sa.JSON(), nullable=True))
        if "internet_check_interval_seconds" not in sys_cols:
            batch.add_column(sa.Column("internet_check_interval_seconds", sa.Integer(), nullable=False, server_default="60"))

    lb_cols = {c["name"] for c in inspector.get_columns("load_balancers")}
    if "alert_notifications" not in lb_cols:
        with op.batch_alter_table("load_balancers") as batch:
            batch.add_column(sa.Column("alert_notifications", sa.Boolean(), nullable=False, server_default=sa.true()))


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)

    lb_cols = {c["name"] for c in inspector.get_columns("load_balancers")}
    if "alert_notifications" in lb_cols:
        with op.batch_alter_table("load_balancers") as batch:
            batch.drop_column("alert_notifications")

    sys_cols = {c["name"] for c in inspector.get_columns("system_settings")}
    cols_to_drop = (
        "internet_check_interval_seconds",
        "internet_check_targets",
        "internet_check_enabled",
        "tg_notify_recovery",
        "tg_notify_wan_degraded",
        "tg_notify_no_internet",
        "tg_notify_lb_down",
        "tg_notify_router_down",
        "tg_thread_id",
        "tg_chat_id",
        "tg_bot_token_encrypted",
        "tg_enabled",
    )
    with op.batch_alter_table("system_settings") as batch:
        for col in cols_to_drop:
            if col in sys_cols:
                batch.drop_column(col)
