"""system_settings: eliminar ajustes de mensajería, avisos y facturación movidos a planes/clientes

Revision ID: 0018_drop_billing_notification_columns
Revises: 0017_client_billing_policies
Create Date: 2026-12-12

- Mensajería descartada (WhatsApp llegará como integración nueva): sms_notifications_enabled,
  suspension_notify_*, billing_notify_new_invoice, billing_attach_pdf_receipt,
  billing_advance_notice_*, billing_payment_reminders, billing_reminder_frequency_days.
- Movidos: billing_price_mode -> plans/custom_services.price_includes_tax (0016);
  billing_auto_approve_send / billing_stop_suspended -> clients (0017).
- billing_cycle nunca se leyó.
Idempotente. El downgrade recrea las columnas con sus valores por defecto originales.
"""
import sqlalchemy as sa
from alembic import op

revision = "0018_drop_billing_notification_columns"
down_revision = "0017_client_billing_policies"
branch_labels = None
depends_on = None

TABLE = "system_settings"

# columna -> (tipo, valor por defecto del servidor al recrearla)
COLUMNS = {
    "sms_notifications_enabled": (sa.Boolean(), sa.true()),
    "suspension_notify_suspended": (sa.Boolean(), sa.true()),
    "suspension_notify_deferred": (sa.Boolean(), sa.true()),
    "billing_notify_new_invoice": (sa.Boolean(), sa.true()),
    "billing_attach_pdf_receipt": (sa.Boolean(), sa.true()),
    "billing_advance_notice_enabled": (sa.Boolean(), sa.true()),
    "billing_advance_notice_days": (sa.Integer(), sa.text("5")),
    "billing_payment_reminders": (sa.Boolean(), sa.true()),
    "billing_reminder_frequency_days": (sa.Integer(), sa.text("3")),
    "billing_auto_approve_send": (sa.Boolean(), sa.true()),
    "billing_stop_suspended": (sa.Boolean(), sa.true()),
    "billing_cycle": (sa.String(20), sa.text("'monthly'")),
    "billing_price_mode": (sa.String(20), sa.text("'included'")),
}


def _existing() -> set[str]:
    inspector = sa.inspect(op.get_bind())
    if TABLE not in inspector.get_table_names():
        return set()
    return {c["name"] for c in inspector.get_columns(TABLE)}


def upgrade() -> None:
    existing = _existing()
    for name in COLUMNS:
        if name in existing:
            op.drop_column(TABLE, name)


def downgrade() -> None:
    existing = _existing()
    if not existing:
        return
    for name, (type_, default) in COLUMNS.items():
        if name not in existing:
            op.add_column(TABLE, sa.Column(name, type_, nullable=False, server_default=default))
