"""alerts_review_backups: reglas genéricas, línea de tiempo y seguimiento de alertas, notas,
resumen periódico y registro de respaldos (sistema y routers).

Revision ID: 0036_alerts_review_backups
Revises: 0035_alerts
Create Date: 2026-12-30

Idempotente: en bases nuevas el baseline (create_all) ya crea tablas y columnas.
"""
import sqlalchemy as sa
from alembic import op

revision = "0036_alerts_review_backups"
down_revision = "0035_alerts"
branch_labels = None
depends_on = None

_SETTINGS_COLS = (
    ("digest_enabled", lambda: sa.Column("digest_enabled", sa.Boolean(), nullable=False, server_default=sa.false())),
    ("digest_frequency", lambda: sa.Column("digest_frequency", sa.String(10), nullable=False, server_default="daily")),
    ("digest_hour", lambda: sa.Column("digest_hour", sa.Integer(), nullable=False, server_default="8")),
    ("digest_weekday", lambda: sa.Column("digest_weekday", sa.Integer(), nullable=False, server_default="0")),
    ("digest_channels", lambda: sa.Column("digest_channels", sa.JSON(), nullable=True)),
    ("digest_last_sent_at", lambda: sa.Column("digest_last_sent_at", sa.DateTime(timezone=True), nullable=True)),
    ("backup_auto_enabled", lambda: sa.Column("backup_auto_enabled", sa.Boolean(), nullable=False, server_default=sa.false())),
    ("router_backup_enabled", lambda: sa.Column("router_backup_enabled", sa.Boolean(), nullable=False, server_default=sa.false())),
    ("backup_hour", lambda: sa.Column("backup_hour", sa.Integer(), nullable=False, server_default="3")),
    ("backup_retention", lambda: sa.Column("backup_retention", sa.Integer(), nullable=False, server_default="14")),
)


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = set(inspector.get_table_names())

    rule_cols = {c["name"] for c in inspector.get_columns("alert_rules")}
    if "threshold_percent" in rule_cols and "threshold" not in rule_cols:
        with op.batch_alter_table("alert_rules") as batch:
            batch.alter_column("threshold_percent", new_column_name="threshold")

    event_cols = {c["name"] for c in inspector.get_columns("alert_events")}
    with op.batch_alter_table("alert_events") as batch:
        if "timeline" not in event_cols:
            batch.add_column(sa.Column("timeline", sa.JSON(), nullable=True))
        if "review_status" not in event_cols:
            batch.add_column(sa.Column("review_status", sa.String(20), nullable=False, server_default="pending"))
        if "reviewed_at" not in event_cols:
            batch.add_column(sa.Column("reviewed_at", sa.DateTime(timezone=True), nullable=True))
        if "reviewed_by" not in event_cols:
            batch.add_column(sa.Column("reviewed_by", sa.String(120), nullable=True))
        if "review_note" not in event_cols:
            batch.add_column(sa.Column("review_note", sa.Text(), nullable=True))

    if "alert_notes" not in tables:
        op.create_table(
            "alert_notes",
            sa.Column("id", sa.Uuid(native_uuid=False), primary_key=True),
            sa.Column("event_id", sa.Uuid(native_uuid=False), sa.ForeignKey("alert_events.id", ondelete="CASCADE"), nullable=False),
            sa.Column("user_name", sa.String(120), nullable=False),
            sa.Column("text", sa.Text(), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        )
        op.create_index("ix_alert_notes_event_id", "alert_notes", ["event_id"])

    if "backup_runs" not in tables:
        op.create_table(
            "backup_runs",
            sa.Column("id", sa.Uuid(native_uuid=False), primary_key=True),
            sa.Column("kind", sa.String(20), nullable=False),
            sa.Column("target_id", sa.String(64), nullable=False),
            sa.Column("target_name", sa.String(200), nullable=False),
            sa.Column("status", sa.String(10), nullable=False),
            sa.Column("trigger", sa.String(10), nullable=False, server_default="auto"),
            sa.Column("filename", sa.String(300), nullable=True),
            sa.Column("size_bytes", sa.BigInteger(), nullable=True),
            sa.Column("changed", sa.Boolean(), nullable=True),
            sa.Column("error", sa.Text(), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        )
        op.create_index("ix_backup_runs_target_created", "backup_runs", ["kind", "target_id", "created_at"])

    sys_cols = {c["name"] for c in inspector.get_columns("system_settings")}
    with op.batch_alter_table("system_settings") as batch:
        for name, make in _SETTINGS_COLS:
            if name not in sys_cols:
                batch.add_column(make())


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = set(inspector.get_table_names())
    sys_cols = {c["name"] for c in inspector.get_columns("system_settings")}
    with op.batch_alter_table("system_settings") as batch:
        for name, _ in reversed(_SETTINGS_COLS):
            if name in sys_cols:
                batch.drop_column(name)
    for table in ("backup_runs", "alert_notes"):
        if table in tables:
            op.drop_table(table)
    event_cols = {c["name"] for c in inspector.get_columns("alert_events")}
    with op.batch_alter_table("alert_events") as batch:
        for name in ("review_note", "reviewed_by", "reviewed_at", "review_status", "timeline"):
            if name in event_cols:
                batch.drop_column(name)
    with op.batch_alter_table("alert_rules") as batch:
        batch.alter_column("threshold", new_column_name="threshold_percent")
