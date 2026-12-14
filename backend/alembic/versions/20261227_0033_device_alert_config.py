"""device_alert_config: configuración por equipo de eventos de alerta y chequeo de Internet.

Revision ID: 0033_device_alert_config
Revises: 0032_telegram_alerts
Create Date: 2026-12-27

Idempotente: añade `alert_config` (JSON/JSONB) a `routers` y `load_balancers`.
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0033_device_alert_config"
down_revision = "0032_telegram_alerts"
branch_labels = None
depends_on = None

JSON_TYPE = sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    for table in ("routers", "load_balancers"):
        cols = {c["name"] for c in inspector.get_columns(table)}
        if "alert_config" not in cols:
            with op.batch_alter_table(table) as batch:
                batch.add_column(sa.Column("alert_config", JSON_TYPE, nullable=True))


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    for table in ("routers", "load_balancers"):
        cols = {c["name"] for c in inspector.get_columns(table)}
        if "alert_config" in cols:
            with op.batch_alter_table(table) as batch:
                batch.drop_column("alert_config")
