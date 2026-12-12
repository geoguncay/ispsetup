"""client_health_daily y system_settings.client_health_config: salud diaria de clientes y su configuración

Revision ID: 0025_client_health
Revises: 0024_billing_ledger
Create Date: 2026-12-19

Fase 4 de docs/PLAN_ESTADISTICAS_CLIENTE.md. Idempotente: en una base nueva el baseline ya crea la
tabla y la columna.
"""
import sqlalchemy as sa

from alembic import op

revision = "0025_client_health"
down_revision = "0024_billing_ledger"
branch_labels = None
depends_on = None


def upgrade() -> None:
    inspector = sa.inspect(op.get_bind())
    columns = {c["name"] for c in inspector.get_columns("system_settings")}
    if "client_health_config" not in columns:
        op.add_column("system_settings", sa.Column("client_health_config", sa.JSON(), nullable=True))

    if "client_health_daily" not in inspector.get_table_names():
        op.create_table(
            "client_health_daily",
            sa.Column("client_id", sa.Uuid(native_uuid=False), sa.ForeignKey("clients.id", ondelete="CASCADE"),
                      nullable=False),
            sa.Column("day", sa.Date(), nullable=False),
            sa.Column("score", sa.Float(), nullable=False),
            sa.Column("level", sa.String(10), nullable=False),
            sa.Column("components", sa.JSON(), nullable=True),
            sa.Column("alerts", sa.JSON(), nullable=True),
            sa.Column("alert_count", sa.Integer(), nullable=False, server_default=sa.text("0")),
            sa.Column("computed_at", sa.DateTime(timezone=True), nullable=False),
            sa.PrimaryKeyConstraint("client_id", "day"),
        )
        op.create_index("ix_client_health_daily_day", "client_health_daily", ["day", "level"])


def downgrade() -> None:
    op.drop_index("ix_client_health_daily_day", table_name="client_health_daily")
    op.drop_table("client_health_daily")
    op.drop_column("system_settings", "client_health_config")
