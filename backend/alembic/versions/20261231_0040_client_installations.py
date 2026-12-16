"""client_installations: instalación pactada con cada cliente y permanencia de las promociones (Fase 4 de
docs/PLAN_INSTALACION_SERVICIOS.md).

Revision ID: 0040_client_installations
Revises: 0039_client_discounts
Create Date: 2026-12-31

Idempotente: en bases nuevas el baseline (create_all) ya crea tablas y columnas.
"""
import sqlalchemy as sa
from alembic import op

revision = "0040_client_installations"
down_revision = "0039_client_discounts"
branch_labels = None
depends_on = None

UUID = sa.Uuid(native_uuid=False)


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)

    if "client_installations" not in set(inspector.get_table_names()):
        op.create_table(
            "client_installations",
            sa.Column("id", UUID, primary_key=True),
            sa.Column("client_id", UUID, sa.ForeignKey("clients.id", ondelete="CASCADE"), nullable=False),
            sa.Column("installation_type_id", UUID, sa.ForeignKey("installation_types.id", ondelete="SET NULL"), nullable=True),
            sa.Column("name", sa.String(120), nullable=False),
            sa.Column("mode", sa.String(20), nullable=False, server_default="paid"),
            sa.Column("list_price", sa.Numeric(10, 2), nullable=False),
            sa.Column("charged_amount", sa.Numeric(10, 2), nullable=False),
            sa.Column("discount_amount", sa.Numeric(10, 2), nullable=False, server_default="0"),
            sa.Column("price_includes_tax", sa.Boolean(), nullable=False, server_default=sa.true()),
            sa.Column("tax_rate", sa.Numeric(5, 2), nullable=False, server_default="0"),
            sa.Column("sri_code", sa.String(25), nullable=True),
            sa.Column("installed_at", sa.Date(), nullable=False),
            sa.Column("commitment_months", sa.Integer(), nullable=True),
            sa.Column("early_termination_mode", sa.String(20), nullable=False, server_default="prorated"),
            sa.Column("early_termination_value", sa.Numeric(10, 2), nullable=True),
            sa.Column("charge_mode", sa.String(20), nullable=False, server_default="first_invoice"),
            sa.Column("status", sa.String(20), nullable=False, server_default="pending"),
            sa.Column("invoice_id", UUID, sa.ForeignKey("invoices.id", ondelete="SET NULL"), nullable=True),
            sa.Column("termination_invoice_id", UUID, sa.ForeignKey("invoices.id", ondelete="SET NULL"), nullable=True),
            sa.Column("termination_fee", sa.Numeric(10, 2), nullable=True),
            sa.Column("waived_reason", sa.String(255), nullable=True),
            sa.Column("price_change_reason", sa.String(255), nullable=True),
            sa.Column("notes", sa.String(255), nullable=True),
            sa.Column("created_by_id", UUID, sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
            sa.Column("created_by_name", sa.String(120), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        )
        op.create_index("ix_client_installations_client_id", "client_installations", ["client_id"])
        op.create_index("ix_client_installations_status", "client_installations", ["status"])
        op.create_index("ix_client_installations_invoice_id", "client_installations", ["invoice_id"])

    invoice_columns = {c["name"] for c in inspector.get_columns("invoices")}
    if "kind" not in invoice_columns:
        with op.batch_alter_table("invoices") as batch:
            batch.add_column(sa.Column("kind", sa.String(20), nullable=True))

    columns = {c["name"] for c in inspector.get_columns("client_discounts")}
    if "commitment_months" not in columns:
        with op.batch_alter_table("client_discounts") as batch:
            batch.add_column(sa.Column("commitment_months", sa.Integer(), nullable=True))


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    columns = {c["name"] for c in inspector.get_columns("client_discounts")}
    if "commitment_months" in columns:
        with op.batch_alter_table("client_discounts") as batch:
            batch.drop_column("commitment_months")
    if "kind" in {c["name"] for c in inspector.get_columns("invoices")}:
        with op.batch_alter_table("invoices") as batch:
            batch.drop_column("kind")
    if "client_installations" in set(inspector.get_table_names()):
        op.drop_table("client_installations")
