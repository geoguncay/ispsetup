"""plans / custom_services: modo de precio propio (price_includes_tax)

Revision ID: 0016_price_includes_tax
Revises: 0015_client_inventory_ip
Create Date: 2026-12-12

El modo de precio (con o sin impuesto) pasa de Ajustes > Facturación a cada plan y servicio
personalizado. Las filas existentes heredan el valor global actual
(system_settings.billing_price_mode) para no cambiar lo que se factura hoy.
Idempotente: en una base nueva el baseline ya crea las columnas.
"""
import sqlalchemy as sa
from alembic import op

revision = "0016_price_includes_tax"
down_revision = "0015_client_inventory_ip"
branch_labels = None
depends_on = None

TABLES = ("plans", "custom_services")


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = set(inspector.get_table_names())

    includes = True
    if "system_settings" in tables:
        cols = {c["name"] for c in inspector.get_columns("system_settings")}
        if "billing_price_mode" in cols:
            mode = bind.execute(sa.text("SELECT billing_price_mode FROM system_settings LIMIT 1")).scalar()
            includes = mode != "excluded"

    for table in TABLES:
        if table not in tables:
            continue
        if "price_includes_tax" in {c["name"] for c in inspector.get_columns(table)}:
            continue
        op.add_column(
            table,
            sa.Column("price_includes_tax", sa.Boolean(), nullable=False, server_default=sa.true()),
        )
        if not includes:
            bind.execute(sa.text(f"UPDATE {table} SET price_includes_tax = :v"), {"v": False})


def downgrade() -> None:
    inspector = sa.inspect(op.get_bind())
    for table in TABLES:
        if table in inspector.get_table_names() and "price_includes_tax" in {
            c["name"] for c in inspector.get_columns(table)
        }:
            op.drop_column(table, "price_includes_tax")
