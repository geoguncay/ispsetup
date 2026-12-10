"""billing ledger: líneas de factura, aplicación de pagos, saldo a favor y estado contable de facturas

Revision ID: 0024_billing_ledger
Revises: 0023_client_status_history
Create Date: 2026-12-18

- `invoices`: amount_paid, paid_at, overdue_at, cancelled_at, cancel_reason; estado nuevo "partial".
- Tablas `invoice_items`, `payment_allocations`, `client_credit_movements`.
- Carga de datos históricos (solo si las tablas nuevas están vacías):
  * una línea por factura (concepto o plan) con el impuesto global vigente;
  * facturas pagadas: el primer pago no anulado se aplica por el monto de la factura (el sistema
    anterior daba por saldada la factura con cualquier monto, así que se respeta ese cierre) y
    `paid_at` = fecha de ese pago;
  * facturas pendientes/vencidas con pagos (no debería haber): se aplican y quedan parciales o pagadas;
  * facturas vencidas: `overdue_at` = vencimiento;
  * facturas de ajuste negativas sin pagar (downgrade): pasan a saldo a favor y la factura se anula.
Idempotente: en una base nueva el baseline ya crea tablas y columnas.
"""
import uuid
from datetime import datetime

import sqlalchemy as sa

from alembic import op

revision = "0024_billing_ledger"
down_revision = "0023_client_status_history"
branch_labels = None
depends_on = None

UUID = sa.Uuid(native_uuid=False)
NEGATIVE_REASON = "Convertida a saldo a favor (migración 0024)"


def _new_id() -> str:
    # Uuid(native_uuid=False) guarda el UUID como 32 caracteres hexadecimales.
    return uuid.uuid4().hex


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = set(inspector.get_table_names())

    invoice_columns = {c["name"] for c in inspector.get_columns("invoices")}
    new_columns = [
        sa.Column("amount_paid", sa.Numeric(10, 2), nullable=False, server_default="0"),
        sa.Column("paid_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("overdue_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("cancelled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("cancel_reason", sa.String(255), nullable=True),
    ]
    for column in new_columns:
        if column.name not in invoice_columns:
            op.add_column("invoices", column)

    if "invoice_items" not in tables:
        op.create_table(
            "invoice_items",
            sa.Column("id", UUID, primary_key=True),
            sa.Column("invoice_id", UUID, sa.ForeignKey("invoices.id", ondelete="CASCADE"), nullable=False),
            sa.Column("position", sa.Integer, nullable=False, server_default="0"),
            sa.Column("kind", sa.String(20), nullable=False, server_default="manual"),
            sa.Column("description", sa.String(255), nullable=False),
            sa.Column("quantity", sa.Numeric(10, 2), nullable=False, server_default="1"),
            sa.Column("unit_price", sa.Numeric(10, 2), nullable=False),
            sa.Column("amount", sa.Numeric(10, 2), nullable=False),
            sa.Column("tax_rate", sa.Numeric(5, 2), nullable=False, server_default="0"),
            sa.Column("tax_amount", sa.Numeric(10, 2), nullable=False, server_default="0"),
            sa.Column("period_start", sa.DateTime(timezone=True), nullable=True),
            sa.Column("period_end", sa.DateTime(timezone=True), nullable=True),
            sa.Column("plan_id", UUID, sa.ForeignKey("plans.id", ondelete="SET NULL"), nullable=True),
            sa.Column("custom_service_id", UUID, sa.ForeignKey("custom_services.id", ondelete="SET NULL"), nullable=True),
        )
        op.create_index("ix_invoice_items_invoice_id", "invoice_items", ["invoice_id"])

    if "payment_allocations" not in tables:
        op.create_table(
            "payment_allocations",
            sa.Column("id", UUID, primary_key=True),
            sa.Column("payment_id", UUID, sa.ForeignKey("payments.id", ondelete="CASCADE"), nullable=False),
            sa.Column("invoice_id", UUID, sa.ForeignKey("invoices.id", ondelete="CASCADE"), nullable=False),
            sa.Column("amount", sa.Numeric(10, 2), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        )
        op.create_index("ix_payment_allocations_payment_id", "payment_allocations", ["payment_id"])
        op.create_index("ix_payment_allocations_invoice_id", "payment_allocations", ["invoice_id"])

    if "client_credit_movements" not in tables:
        op.create_table(
            "client_credit_movements",
            sa.Column("id", UUID, primary_key=True),
            sa.Column("client_id", UUID, sa.ForeignKey("clients.id", ondelete="CASCADE"), nullable=False),
            sa.Column("amount", sa.Numeric(10, 2), nullable=False),
            sa.Column("kind", sa.String(20), nullable=False),
            sa.Column("description", sa.String(255), nullable=True),
            sa.Column("payment_id", UUID, sa.ForeignKey("payments.id", ondelete="SET NULL"), nullable=True),
            sa.Column("invoice_id", UUID, sa.ForeignKey("invoices.id", ondelete="SET NULL"), nullable=True),
            sa.Column("user_id", UUID, sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        )
        op.create_index("ix_client_credit_movements_client_id", "client_credit_movements", ["client_id"])

    _backfill(bind)


def _split_tax(total: float, rate: float) -> float:
    if rate <= 0:
        return 0.0
    return round(total - total / (1 + rate / 100), 2)


def _backfill(bind) -> None:
    already = bind.execute(sa.text(
        "SELECT (SELECT COUNT(*) FROM invoice_items) + (SELECT COUNT(*) FROM payment_allocations)"
        " + (SELECT COUNT(*) FROM client_credit_movements)"
    )).scalar()
    if already:
        return

    rate_row = bind.execute(sa.text("SELECT fiscal_tax_rate FROM system_settings LIMIT 1")).first()
    tax_rate = float(rate_row[0]) if rate_row and rate_row[0] is not None else 0.0
    plan_names = {row[0]: row[1] for row in bind.execute(sa.text("SELECT id, name FROM plans"))}

    payments_by_invoice: dict = {}
    for row in bind.execute(sa.text(
        "SELECT id, invoice_id, amount, payment_date FROM payments"
        " WHERE invoice_id IS NOT NULL AND status != 'cancelled' ORDER BY payment_date"
    )):
        payments_by_invoice.setdefault(row[1], []).append(row)

    now = datetime.now()
    items, allocations, credits, updates = [], [], [], []
    invoices = bind.execute(sa.text(
        "SELECT id, client_id, amount, status, concept, plan_id, due_date FROM invoices"
    )).fetchall()
    for inv_id, client_id, amount, status, concept, plan_id, due_date in invoices:
        amount = float(amount or 0)
        description = concept or (f"Plan de Internet: {plan_names[plan_id]}" if plan_id in plan_names else "Servicio de Internet")
        items.append({
            "id": _new_id(), "invoice_id": inv_id, "position": 0,
            "kind": "adjustment" if concept else "plan", "description": description[:255],
            "quantity": 1, "unit_price": amount, "amount": amount, "tax_rate": tax_rate,
            "tax_amount": _split_tax(amount, tax_rate), "plan_id": plan_id,
        })

        update = {"id": inv_id, "amount_paid": 0.0, "paid_at": None, "overdue_at": None,
                  "cancelled_at": None, "cancel_reason": None, "status": status}
        payments = payments_by_invoice.get(inv_id, [])

        if status == "paid":
            update["amount_paid"] = amount
            if payments:
                pay_id, _, _, pay_date = payments[0]
                allocations.append({"id": _new_id(), "payment_id": pay_id, "invoice_id": inv_id,
                                    "amount": amount, "created_at": now})
                update["paid_at"] = pay_date
        elif status in ("pending", "overdue"):
            if amount < 0 and not payments:
                credits.append({
                    "id": _new_id(), "client_id": client_id, "amount": abs(amount), "kind": "adjustment",
                    "description": description[:255], "invoice_id": inv_id, "created_at": now,
                })
                update.update(status="cancelled", cancelled_at=now, cancel_reason=NEGATIVE_REASON)
            else:
                remaining = amount
                for pay_id, _, pay_amount, pay_date in payments:
                    portion = round(min(float(pay_amount), remaining), 2)
                    if portion <= 0:
                        break
                    allocations.append({"id": _new_id(), "payment_id": pay_id, "invoice_id": inv_id,
                                        "amount": portion, "created_at": now})
                    remaining = round(remaining - portion, 2)
                    update["amount_paid"] = round(amount - remaining, 2)
                    update["paid_at"] = pay_date
                if amount > 0 and update["amount_paid"] >= amount:
                    update["status"] = "paid"
                else:
                    update["paid_at"] = None
                    if status == "overdue":
                        update["overdue_at"] = due_date
                    elif update["amount_paid"] > 0:
                        update["status"] = "partial"
        updates.append(update)

    if items:
        bind.execute(sa.text(
            "INSERT INTO invoice_items (id, invoice_id, position, kind, description, quantity, unit_price,"
            " amount, tax_rate, tax_amount, plan_id) VALUES (:id, :invoice_id, :position, :kind, :description,"
            " :quantity, :unit_price, :amount, :tax_rate, :tax_amount, :plan_id)"
        ), items)
    if allocations:
        bind.execute(sa.text(
            "INSERT INTO payment_allocations (id, payment_id, invoice_id, amount, created_at)"
            " VALUES (:id, :payment_id, :invoice_id, :amount, :created_at)"
        ), allocations)
    if credits:
        bind.execute(sa.text(
            "INSERT INTO client_credit_movements (id, client_id, amount, kind, description, invoice_id, created_at)"
            " VALUES (:id, :client_id, :amount, :kind, :description, :invoice_id, :created_at)"
        ), credits)
    if updates:
        bind.execute(sa.text(
            "UPDATE invoices SET amount_paid = :amount_paid, paid_at = :paid_at, overdue_at = :overdue_at,"
            " cancelled_at = :cancelled_at, cancel_reason = :cancel_reason, status = :status WHERE id = :id"
        ), updates)


def downgrade() -> None:
    op.drop_index("ix_client_credit_movements_client_id", table_name="client_credit_movements")
    op.drop_table("client_credit_movements")
    op.drop_index("ix_payment_allocations_invoice_id", table_name="payment_allocations")
    op.drop_index("ix_payment_allocations_payment_id", table_name="payment_allocations")
    op.drop_table("payment_allocations")
    op.drop_index("ix_invoice_items_invoice_id", table_name="invoice_items")
    op.drop_table("invoice_items")
    # Las facturas "partial" vuelven a "pending" (el esquema anterior no conoce ese estado) y las de
    # ajuste negativas que se pasaron a saldo a favor vuelven a ser facturas pendientes.
    op.execute("UPDATE invoices SET status = 'pending' WHERE status = 'partial'")
    op.execute(sa.text("UPDATE invoices SET status = 'pending' WHERE status = 'cancelled' AND cancel_reason = :r")
               .bindparams(r=NEGATIVE_REASON))
    for column in ("cancel_reason", "cancelled_at", "overdue_at", "paid_at", "amount_paid"):
        op.drop_column("invoices", column)
