"""cobranza: promesas de pago, recargo por mora, anulación de abonos y factura de la suspensión

Revision ID: 0026_collections
Revises: 0025_client_health
Create Date: 2026-12-20

Fase 5 de docs/PLAN_FACTURACION_CLIENTE.md. Idempotente: en una base nueva el baseline ya crea
tablas y columnas.

- `payment_promises`: compromisos de pago que posponen la suspensión automática.
- `system_settings.late_fee_*` y `promise_max_days`: configuración de cobranza.
- `client_credit_movements.voided_at`: anulación de abonos manuales y notas de crédito.
- `suspension_logs.invoice_id`: factura que motivó la suspensión automática. Se rellena en las
  suspensiones automáticas existentes a partir del periodo que cita su motivo.
"""
import re

import sqlalchemy as sa

from alembic import op

revision = "0026_collections"
down_revision = "0025_client_health"
branch_labels = None
depends_on = None

UUID = sa.Uuid(native_uuid=False)

SETTINGS_COLUMNS = (
    ("late_fee_enabled", sa.Boolean(), sa.false()),
    ("late_fee_mode", sa.String(10), sa.text("'fixed'")),
    ("late_fee_value", sa.Numeric(10, 2), sa.text("0")),
    ("late_fee_after_days", sa.Integer(), sa.text("5")),
    ("promise_max_days", sa.Integer(), sa.text("7")),
)
PERIOD_IN_REASON = re.compile(r"periodo (\d{2}/\d{4})")


def _columns(inspector, table: str) -> set[str]:
    return {c["name"] for c in inspector.get_columns(table)}


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)

    settings_cols = _columns(inspector, "system_settings")
    for name, type_, default in SETTINGS_COLUMNS:
        if name not in settings_cols:
            op.add_column("system_settings", sa.Column(name, type_, nullable=False, server_default=default))

    if "voided_at" not in _columns(inspector, "client_credit_movements"):
        op.add_column("client_credit_movements", sa.Column("voided_at", sa.DateTime(timezone=True), nullable=True))

    if "invoice_id" not in _columns(inspector, "suspension_logs"):
        with op.batch_alter_table("suspension_logs") as batch:
            batch.add_column(sa.Column("invoice_id", UUID, nullable=True))
            batch.create_foreign_key("fk_suspension_logs_invoice_id", "invoices", ["invoice_id"], ["id"],
                                     ondelete="SET NULL")
            batch.create_index("ix_suspension_logs_invoice_id", ["invoice_id"])
    # Siempre (solo toca filas sin enlazar): en una base creada por el baseline la columna ya existe.
    _backfill_suspension_invoices(bind)

    if "payment_promises" not in inspector.get_table_names():
        op.create_table(
            "payment_promises",
            sa.Column("id", UUID, primary_key=True),
            sa.Column("client_id", UUID, sa.ForeignKey("clients.id", ondelete="CASCADE"), nullable=False),
            sa.Column("promised_date", sa.Date(), nullable=False),
            sa.Column("amount", sa.Numeric(10, 2), nullable=True),
            sa.Column("note", sa.String(255), nullable=True),
            sa.Column("status", sa.String(10), nullable=False, server_default="active"),
            sa.Column("overdue_at_creation", sa.Numeric(10, 2), nullable=False, server_default=sa.text("0")),
            sa.Column("user_id", UUID, sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
            sa.Column("resolved_at", sa.DateTime(timezone=True), nullable=True),
        )
        op.create_index("ix_payment_promises_client_id", "payment_promises", ["client_id"])


def _backfill_suspension_invoices(bind) -> None:
    """Suspensiones automáticas ("Mora de pago: factura del periodo MM/AAAA …"): enlaza esa factura."""
    logs = bind.execute(sa.text(
        "SELECT id, client_id, reason FROM suspension_logs "
        "WHERE invoice_id IS NULL AND user_id IS NULL AND reason LIKE 'Mora de pago%'"
    )).fetchall()
    for log_id, client_id, reason in logs:
        match = PERIOD_IN_REASON.search(reason or "")
        if not match:
            continue
        invoice_id = bind.execute(sa.text(
            "SELECT id FROM invoices WHERE client_id = :c AND period = :p ORDER BY issue_date LIMIT 1"
        ), {"c": client_id, "p": match.group(1)}).scalar()
        if invoice_id:
            bind.execute(sa.text("UPDATE suspension_logs SET invoice_id = :i WHERE id = :l"),
                         {"i": invoice_id, "l": log_id})


def downgrade() -> None:
    op.drop_index("ix_payment_promises_client_id", table_name="payment_promises")
    op.drop_table("payment_promises")
    # La FK y el índice tienen nombre solo si los creó esta migración (no si vienen del baseline).
    inspector = sa.inspect(op.get_bind())
    fks = {fk["name"] for fk in inspector.get_foreign_keys("suspension_logs")}
    indexes = {ix["name"] for ix in inspector.get_indexes("suspension_logs")}
    with op.batch_alter_table("suspension_logs") as batch:
        if "ix_suspension_logs_invoice_id" in indexes:
            batch.drop_index("ix_suspension_logs_invoice_id")
        if "fk_suspension_logs_invoice_id" in fks:
            batch.drop_constraint("fk_suspension_logs_invoice_id", type_="foreignkey")
        batch.drop_column("invoice_id")
    op.drop_column("client_credit_movements", "voided_at")
    for name, _, _ in SETTINGS_COLUMNS:
        op.drop_column("system_settings", name)
