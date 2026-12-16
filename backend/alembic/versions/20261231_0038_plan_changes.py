"""plan_changes: cambios de precio y velocidad programados de planes y servicios, y fecha de fin del precio
pactado de un servicio por cliente (Fase 2 de docs/PLAN_INSTALACION_SERVICIOS.md).

Revision ID: 0038_plan_changes
Revises: 0037_service_catalogs
Create Date: 2026-12-31

Idempotente: en bases nuevas el baseline (create_all) ya crea tablas y columnas.
"""
import sqlalchemy as sa
from alembic import op

revision = "0038_plan_changes"
down_revision = "0037_service_catalogs"
branch_labels = None
depends_on = None

UUID = sa.Uuid(native_uuid=False)


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = set(inspector.get_table_names())

    if "plan_changes" not in tables:
        op.create_table(
            "plan_changes",
            sa.Column("id", UUID, primary_key=True),
            sa.Column("target_type", sa.String(10), nullable=False, server_default="plan"),
            sa.Column("plan_id", UUID, sa.ForeignKey("plans.id", ondelete="CASCADE"), nullable=True),
            sa.Column("custom_service_id", UUID, sa.ForeignKey("custom_services.id", ondelete="CASCADE"), nullable=True),
            sa.Column("old_values", sa.JSON(), nullable=False),
            sa.Column("new_values", sa.JSON(), nullable=False),
            sa.Column("apply_mode", sa.String(20), nullable=False),
            sa.Column("effective_at", sa.Date(), nullable=True),
            sa.Column("price_locked_until", sa.Date(), nullable=True),
            sa.Column("status", sa.String(20), nullable=False, server_default="applied"),
            sa.Column("affected_count", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("locked_count", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("synced_count", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("errors", sa.JSON(), nullable=False),
            sa.Column("created_by_id", UUID, sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
            sa.Column("created_by_name", sa.String(120), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
            sa.Column("applied_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("cancelled_at", sa.DateTime(timezone=True), nullable=True),
        )
        op.create_index("ix_plan_changes_plan_id", "plan_changes", ["plan_id"])
        op.create_index("ix_plan_changes_custom_service_id", "plan_changes", ["custom_service_id"])
        op.create_index("ix_plan_changes_status", "plan_changes", ["status"])

    columns = {c["name"] for c in inspector.get_columns("client_custom_services")}
    if "price_locked_until" not in columns:
        with op.batch_alter_table("client_custom_services") as batch:
            batch.add_column(sa.Column("price_locked_until", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    columns = {c["name"] for c in inspector.get_columns("client_custom_services")}
    if "price_locked_until" in columns:
        with op.batch_alter_table("client_custom_services") as batch:
            batch.drop_column("price_locked_until")
    if "plan_changes" in set(inspector.get_table_names()):
        op.drop_index("ix_plan_changes_status", table_name="plan_changes")
        op.drop_index("ix_plan_changes_custom_service_id", table_name="plan_changes")
        op.drop_index("ix_plan_changes_plan_id", table_name="plan_changes")
        op.drop_table("plan_changes")
