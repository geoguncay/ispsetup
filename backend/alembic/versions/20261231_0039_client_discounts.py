"""client_discounts: descuentos del cliente y sus usos por factura, cargos pendientes (reconexión) y ajustes
del cargo por reconexión (Fase 3 de docs/PLAN_INSTALACION_SERVICIOS.md).

Revision ID: 0039_client_discounts
Revises: 0038_plan_changes
Create Date: 2026-12-31

Idempotente: en bases nuevas el baseline (create_all) ya crea tablas y columnas.
"""
import sqlalchemy as sa
from alembic import op

revision = "0039_client_discounts"
down_revision = "0038_plan_changes"
branch_labels = None
depends_on = None

UUID = sa.Uuid(native_uuid=False)


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = set(inspector.get_table_names())

    if "client_discounts" not in tables:
        op.create_table(
            "client_discounts",
            sa.Column("id", UUID, primary_key=True),
            sa.Column("client_id", UUID, sa.ForeignKey("clients.id", ondelete="CASCADE"), nullable=False),
            sa.Column("promotion_id", UUID, sa.ForeignKey("promotions.id", ondelete="SET NULL"), nullable=True),
            sa.Column("source", sa.String(20), nullable=False, server_default="manual"),
            sa.Column("name", sa.String(120), nullable=False),
            sa.Column("discount_type", sa.String(20), nullable=False),
            sa.Column("value", sa.Numeric(10, 2), nullable=True),
            sa.Column("applies_to", sa.String(20), nullable=False, server_default="plan"),
            sa.Column("plan_ids", sa.JSON(), nullable=False),
            sa.Column("stackable", sa.Boolean(), nullable=False, server_default=sa.false()),
            sa.Column("start_period", sa.String(7), nullable=False),
            sa.Column("cycles_total", sa.Integer(), nullable=True),
            sa.Column("cycles_applied", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("end_date", sa.Date(), nullable=True),
            sa.Column("status", sa.String(20), nullable=False, server_default="active"),
            sa.Column("reason", sa.String(255), nullable=True),
            sa.Column("created_by_id", UUID, sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
            sa.Column("created_by_name", sa.String(120), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
            sa.Column("ended_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("end_reason", sa.String(255), nullable=True),
        )
        op.create_index("ix_client_discounts_client_id", "client_discounts", ["client_id"])
        op.create_index("ix_client_discounts_promotion_id", "client_discounts", ["promotion_id"])
        op.create_index("ix_client_discounts_status", "client_discounts", ["status"])

    if "client_discount_uses" not in tables:
        op.create_table(
            "client_discount_uses",
            sa.Column("id", UUID, primary_key=True),
            sa.Column("client_discount_id", UUID, sa.ForeignKey("client_discounts.id", ondelete="CASCADE"), nullable=False),
            sa.Column("invoice_id", UUID, sa.ForeignKey("invoices.id", ondelete="SET NULL"), nullable=True),
            sa.Column("period", sa.String(7), nullable=False),
            sa.Column("cycle_number", sa.Integer(), nullable=False),
            sa.Column("amount", sa.Numeric(10, 2), nullable=False, server_default="0"),
            sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
            sa.Column("reverted_at", sa.DateTime(timezone=True), nullable=True),
        )
        op.create_index("ix_client_discount_uses_client_discount_id", "client_discount_uses", ["client_discount_id"])
        op.create_index("ix_client_discount_uses_invoice_id", "client_discount_uses", ["invoice_id"])

    if "client_charges" not in tables:
        op.create_table(
            "client_charges",
            sa.Column("id", UUID, primary_key=True),
            sa.Column("client_id", UUID, sa.ForeignKey("clients.id", ondelete="CASCADE"), nullable=False),
            sa.Column("kind", sa.String(20), nullable=False, server_default="reconnection"),
            sa.Column("description", sa.String(255), nullable=False),
            sa.Column("amount", sa.Numeric(10, 2), nullable=False),
            sa.Column("tax_rate", sa.Numeric(5, 2), nullable=False, server_default="0"),
            sa.Column("status", sa.String(20), nullable=False, server_default="pending"),
            sa.Column("invoice_id", UUID, sa.ForeignKey("invoices.id", ondelete="SET NULL"), nullable=True),
            sa.Column("suspension_log_id", UUID, sa.ForeignKey("suspension_logs.id", ondelete="SET NULL"), nullable=True),
            sa.Column("waive_reason", sa.String(255), nullable=True),
            sa.Column("created_by_id", UUID, sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
            sa.Column("created_by_name", sa.String(120), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
            sa.Column("resolved_at", sa.DateTime(timezone=True), nullable=True),
        )
        op.create_index("ix_client_charges_client_id", "client_charges", ["client_id"])
        op.create_index("ix_client_charges_status", "client_charges", ["status"])
        op.create_index("ix_client_charges_invoice_id", "client_charges", ["invoice_id"])

    columns = {c["name"] for c in inspector.get_columns("system_settings")}
    with op.batch_alter_table("system_settings") as batch:
        if "reconnection_fee_enabled" not in columns:
            batch.add_column(sa.Column("reconnection_fee_enabled", sa.Boolean(), nullable=False, server_default=sa.false()))
        if "reconnection_fee_value" not in columns:
            batch.add_column(sa.Column("reconnection_fee_value", sa.Numeric(10, 2), nullable=False, server_default="0"))


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    columns = {c["name"] for c in inspector.get_columns("system_settings")}
    with op.batch_alter_table("system_settings") as batch:
        for name in ("reconnection_fee_value", "reconnection_fee_enabled"):
            if name in columns:
                batch.drop_column(name)
    tables = set(inspector.get_table_names())
    if "client_charges" in tables:
        op.drop_table("client_charges")
    if "client_discount_uses" in tables:
        op.drop_table("client_discount_uses")
    if "client_discounts" in tables:
        op.drop_table("client_discounts")
