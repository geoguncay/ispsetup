"""client_terminations: baja del servicio (Fase 6 de docs/PLAN_INSTALACION_SERVICIOS.md).

Revision ID: 0041_client_terminations
Revises: 0040_client_installations
Create Date: 2026-12-31

Idempotente: en bases nuevas el baseline (create_all) ya crea tablas y columnas.
"""
import sqlalchemy as sa
from alembic import op

revision = "0041_client_terminations"
down_revision = "0040_client_installations"
branch_labels = None
depends_on = None

UUID = sa.Uuid(native_uuid=False)


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)

    if "client_terminations" not in set(inspector.get_table_names()):
        op.create_table(
            "client_terminations",
            sa.Column("id", UUID, primary_key=True),
            sa.Column("client_id", UUID, sa.ForeignKey("clients.id", ondelete="CASCADE"), nullable=False),
            sa.Column("terminated_at", sa.Date(), nullable=False),
            sa.Column("reason", sa.String(30), nullable=False),
            sa.Column("notes", sa.String(500), nullable=True),
            sa.Column("commitment_end", sa.Date(), nullable=True),
            sa.Column("months_remaining", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("fee_calculated", sa.Numeric(10, 2), nullable=False, server_default="0"),
            sa.Column("fee_charged", sa.Numeric(10, 2), nullable=False, server_default="0"),
            sa.Column("fee_reason", sa.String(255), nullable=True),
            sa.Column("penalty_invoice_id", UUID, sa.ForeignKey("invoices.id", ondelete="SET NULL"), nullable=True),
            sa.Column("final_invoice_id", UUID, sa.ForeignKey("invoices.id", ondelete="SET NULL"), nullable=True),
            sa.Column("open_balance", sa.Numeric(10, 2), nullable=False, server_default="0"),
            sa.Column("created_by_id", UUID, sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
            sa.Column("created_by_name", sa.String(120), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        )
        op.create_index("ix_client_terminations_client_id", "client_terminations", ["client_id"])
        op.create_index("ix_client_terminations_terminated_at", "client_terminations", ["terminated_at"])

    client_columns = {c["name"] for c in inspector.get_columns("clients")}
    with op.batch_alter_table("clients") as batch:
        if "terminated_at" not in client_columns:
            batch.add_column(sa.Column("terminated_at", sa.DateTime(timezone=True), nullable=True))
        if "termination_reason" not in client_columns:
            batch.add_column(sa.Column("termination_reason", sa.String(30), nullable=True))
    if "ix_clients_terminated_at" not in {i["name"] for i in inspector.get_indexes("clients")}:
        op.create_index("ix_clients_terminated_at", "clients", ["terminated_at"])

    if "early_termination_tax_rate" not in {c["name"] for c in inspector.get_columns("system_settings")}:
        with op.batch_alter_table("system_settings") as batch:
            batch.add_column(sa.Column("early_termination_tax_rate", sa.Numeric(5, 2), nullable=False, server_default="15"))


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if "early_termination_tax_rate" in {c["name"] for c in inspector.get_columns("system_settings")}:
        with op.batch_alter_table("system_settings") as batch:
            batch.drop_column("early_termination_tax_rate")
    if "ix_clients_terminated_at" in {i["name"] for i in inspector.get_indexes("clients")}:
        op.drop_index("ix_clients_terminated_at", table_name="clients")
    client_columns = {c["name"] for c in inspector.get_columns("clients")}
    with op.batch_alter_table("clients") as batch:
        for name in ("termination_reason", "terminated_at"):
            if name in client_columns:
                batch.drop_column(name)
    if "client_terminations" in set(inspector.get_table_names()):
        op.drop_table("client_terminations")
