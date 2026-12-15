"""alerts: reglas de umbral, historial de alertas y canales email/webhook.

Revision ID: 0035_alerts
Revises: 0034_ap_antenna_height
Create Date: 2026-12-29

Idempotente: en bases nuevas el baseline (create_all) ya crea tablas y columnas.
"""
import sqlalchemy as sa
from alembic import op

revision = "0035_alerts"
down_revision = "0034_ap_antenna_height"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = set(inspector.get_table_names())

    if "alert_rules" not in tables:
        op.create_table(
            "alert_rules",
            sa.Column("id", sa.Uuid(native_uuid=False), primary_key=True),
            sa.Column("name", sa.String(120), nullable=False),
            sa.Column("rule_type", sa.String(40), nullable=False),
            sa.Column("threshold", sa.Integer(), nullable=False, server_default="90"),
            sa.Column("duration_minutes", sa.Integer(), nullable=False, server_default="5"),
            sa.Column("direction", sa.String(10), nullable=False, server_default="down"),
            sa.Column("router_id", sa.Uuid(native_uuid=False), sa.ForeignKey("routers.id", ondelete="CASCADE"), nullable=True),
            sa.Column("channels", sa.JSON(), nullable=True),
            sa.Column("notify_recovery", sa.Boolean(), nullable=False, server_default=sa.true()),
            sa.Column("enabled", sa.Boolean(), nullable=False, server_default=sa.true()),
            sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        )

    if "alert_events" not in tables:
        op.create_table(
            "alert_events",
            sa.Column("id", sa.Uuid(native_uuid=False), primary_key=True),
            sa.Column("rule_id", sa.Uuid(native_uuid=False), sa.ForeignKey("alert_rules.id", ondelete="SET NULL"), nullable=True),
            sa.Column("alert_type", sa.String(40), nullable=False),
            sa.Column("severity", sa.String(20), nullable=False),
            sa.Column("entity_type", sa.String(30), nullable=False),
            sa.Column("entity_id", sa.String(64), nullable=False),
            sa.Column("entity_name", sa.String(200), nullable=False),
            sa.Column("dedup_key", sa.String(200), nullable=False),
            sa.Column("title", sa.String(200), nullable=False),
            sa.Column("message", sa.Text(), nullable=True),
            sa.Column("details", sa.JSON(), nullable=True),
            sa.Column("notified", sa.Boolean(), nullable=False, server_default=sa.false()),
            sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("last_seen_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("resolved_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("acknowledged_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("acknowledged_by", sa.String(120), nullable=True),
        )
        op.create_index("ix_alert_events_dedup_open", "alert_events", ["dedup_key", "resolved_at"])
        op.create_index("ix_alert_events_started", "alert_events", ["started_at"])

    sys_cols = {c["name"] for c in inspector.get_columns("system_settings")}
    with op.batch_alter_table("system_settings") as batch:
        if "alert_email_enabled" not in sys_cols:
            batch.add_column(sa.Column("alert_email_enabled", sa.Boolean(), nullable=False, server_default=sa.false()))
        if "alert_email_recipients" not in sys_cols:
            batch.add_column(sa.Column("alert_email_recipients", sa.String(500), nullable=True))
        if "webhook_enabled" not in sys_cols:
            batch.add_column(sa.Column("webhook_enabled", sa.Boolean(), nullable=False, server_default=sa.false()))
        if "webhook_url" not in sys_cols:
            batch.add_column(sa.Column("webhook_url", sa.String(500), nullable=True))
        if "webhook_secret_encrypted" not in sys_cols:
            batch.add_column(sa.Column("webhook_secret_encrypted", sa.Text(), nullable=True))


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    sys_cols = {c["name"] for c in inspector.get_columns("system_settings")}
    with op.batch_alter_table("system_settings") as batch:
        for col in ("webhook_secret_encrypted", "webhook_url", "webhook_enabled",
                    "alert_email_recipients", "alert_email_enabled"):
            if col in sys_cols:
                batch.drop_column(col)
    tables = set(inspector.get_table_names())
    if "alert_events" in tables:
        op.drop_table("alert_events")
    if "alert_rules" in tables:
        op.drop_table("alert_rules")
