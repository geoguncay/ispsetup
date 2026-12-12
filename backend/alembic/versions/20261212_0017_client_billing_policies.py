"""clients: políticas de automatización de facturación por cliente

Revision ID: 0017_client_billing_policies
Revises: 0016_price_includes_tax
Create Date: 2026-12-12

Agrega auto_approve_send y stop_billing_when_suspended a clients. Los clientes existentes heredan el
valor global actual de system_settings (billing_auto_approve_send / billing_stop_suspended) para no
cambiar el comportamiento de nadie. Idempotente.
"""
import sqlalchemy as sa
from alembic import op

revision = "0017_client_billing_policies"
down_revision = "0016_price_includes_tax"
branch_labels = None
depends_on = None

# columna en clients -> columna global de system_settings de la que hereda
COLUMNS = {
    "auto_approve_send": "billing_auto_approve_send",
    "stop_billing_when_suspended": "billing_stop_suspended",
}


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = set(inspector.get_table_names())
    if "clients" not in tables:
        return

    global_cols = set()
    if "system_settings" in tables:
        global_cols = {c["name"] for c in inspector.get_columns("system_settings")}
    existing = {c["name"] for c in inspector.get_columns("clients")}

    for column, source in COLUMNS.items():
        if column in existing:
            continue
        value = True
        if source in global_cols:
            found = bind.execute(sa.text(f"SELECT {source} FROM system_settings LIMIT 1")).scalar()
            if found is not None:
                value = bool(found)
        op.add_column(
            "clients",
            sa.Column(column, sa.Boolean(), nullable=False, server_default=sa.true()),
        )
        if not value:
            bind.execute(sa.text(f"UPDATE clients SET {column} = :v"), {"v": False})


def downgrade() -> None:
    inspector = sa.inspect(op.get_bind())
    if "clients" not in inspector.get_table_names():
        return
    existing = {c["name"] for c in inspector.get_columns("clients")}
    for column in COLUMNS:
        if column in existing:
            op.drop_column("clients", column)
