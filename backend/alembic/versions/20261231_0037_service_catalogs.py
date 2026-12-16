"""service_catalogs: planes ampliados, catálogo de instalaciones y promociones, servicios adicionales por
categoría, precio pactado por cliente y descuento por línea de factura (Fase 1 de
docs/PLAN_INSTALACION_SERVICIOS.md).

Revision ID: 0037_service_catalogs
Revises: 0036_alerts_review_backups
Create Date: 2026-12-31

Idempotente: en bases nuevas el baseline (create_all) ya crea tablas y columnas.
"""
import sqlalchemy as sa
from alembic import op

revision = "0037_service_catalogs"
down_revision = "0036_alerts_review_backups"
branch_labels = None
depends_on = None

UUID = sa.Uuid(native_uuid=False)

_PLAN_COLS = (
    ("status", lambda: sa.Column("status", sa.String(20), nullable=False, server_default="active")),
    ("category", lambda: sa.Column("category", sa.String(20), nullable=False, server_default="residential")),
    ("medium", lambda: sa.Column("medium", sa.String(10), nullable=True)),
    ("commitment_months", lambda: sa.Column("commitment_months", sa.Integer(), nullable=True)),
    ("default_installation_type_id", lambda: sa.Column(
        "default_installation_type_id", UUID,
        sa.ForeignKey("installation_types.id", name="fk_plans_default_installation_type", ondelete="SET NULL"),
        nullable=True,
    )),
    ("reconnection_fee", lambda: sa.Column("reconnection_fee", sa.Numeric(10, 2), nullable=True)),
    ("tax_rate", lambda: sa.Column("tax_rate", sa.Numeric(5, 2), nullable=True)),
    ("sri_code", lambda: sa.Column("sri_code", sa.String(25), nullable=True)),
    ("sort_order", lambda: sa.Column("sort_order", sa.Integer(), nullable=False, server_default="0")),
    ("highlight", lambda: sa.Column("highlight", sa.Boolean(), nullable=False, server_default=sa.false())),
)

_SERVICE_COLS = (
    ("category", lambda: sa.Column("category", sa.String(20), nullable=False, server_default="addon")),
    ("tax_rate", lambda: sa.Column("tax_rate", sa.Numeric(5, 2), nullable=True)),
    ("sri_code", lambda: sa.Column("sri_code", sa.String(25), nullable=True)),
)

_CLIENT_SERVICE_COLS = (
    ("unit_price", lambda: sa.Column("unit_price", sa.Numeric(10, 2), nullable=True)),
    ("quantity", lambda: sa.Column("quantity", sa.Integer(), nullable=False, server_default="1")),
    ("start_date", lambda: sa.Column("start_date", sa.DateTime(timezone=True), nullable=True)),
    ("end_date", lambda: sa.Column("end_date", sa.DateTime(timezone=True), nullable=True)),
    ("notes", lambda: sa.Column("notes", sa.String(255), nullable=True)),
)

_CLIENT_PLAN_COLS = (
    ("agreed_price", lambda: sa.Column("agreed_price", sa.Numeric(10, 2), nullable=True)),
    ("price_locked_until", lambda: sa.Column("price_locked_until", sa.DateTime(timezone=True), nullable=True)),
)

_ITEM_COLS = (
    ("discount_amount", lambda: sa.Column("discount_amount", sa.Numeric(10, 2), nullable=False, server_default="0")),
    ("discount_label", lambda: sa.Column("discount_label", sa.String(120), nullable=True)),
)


def _add_columns(inspector, table: str, cols) -> list[str]:
    existing = {c["name"] for c in inspector.get_columns(table)}
    added = []
    with op.batch_alter_table(table) as batch:
        for name, make in cols:
            if name not in existing:
                batch.add_column(make())
                added.append(name)
    return added


def _drop_columns(inspector, table: str, cols) -> None:
    existing = {c["name"] for c in inspector.get_columns(table)}
    with op.batch_alter_table(table) as batch:
        for name, _ in reversed(cols):
            if name in existing:
                batch.drop_column(name)


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = set(inspector.get_table_names())

    if "installation_types" not in tables:
        op.create_table(
            "installation_types",
            sa.Column("id", UUID, primary_key=True),
            sa.Column("name", sa.String(120), nullable=False, unique=True),
            sa.Column("description", sa.String(255), nullable=True),
            sa.Column("mode", sa.String(20), nullable=False, server_default="paid"),
            sa.Column("price", sa.Numeric(10, 2), nullable=False),
            sa.Column("price_includes_tax", sa.Boolean(), nullable=False, server_default=sa.true()),
            sa.Column("tax_rate", sa.Numeric(5, 2), nullable=True),
            sa.Column("commitment_months", sa.Integer(), nullable=True),
            sa.Column("early_termination_mode", sa.String(20), nullable=False, server_default="prorated"),
            sa.Column("early_termination_value", sa.Numeric(10, 2), nullable=True),
            sa.Column("medium", sa.String(10), nullable=True),
            sa.Column("sri_code", sa.String(25), nullable=True),
            sa.Column("active", sa.Boolean(), nullable=False, server_default=sa.true()),
            sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        )

    if "promotions" not in tables:
        op.create_table(
            "promotions",
            sa.Column("id", UUID, primary_key=True),
            sa.Column("name", sa.String(120), nullable=False, unique=True),
            sa.Column("description", sa.String(255), nullable=True),
            sa.Column("code", sa.String(40), nullable=True, unique=True),
            sa.Column("discount_type", sa.String(20), nullable=False),
            sa.Column("value", sa.Numeric(10, 2), nullable=True),
            sa.Column("duration_months", sa.Integer(), nullable=True),
            sa.Column("applies_to", sa.String(20), nullable=False, server_default="plan"),
            sa.Column("valid_from", sa.Date(), nullable=True),
            sa.Column("valid_to", sa.Date(), nullable=True),
            sa.Column("eligibility", sa.String(20), nullable=False, server_default="new_clients"),
            sa.Column("commitment_months", sa.Integer(), nullable=True),
            sa.Column("stackable", sa.Boolean(), nullable=False, server_default=sa.false()),
            sa.Column("max_redemptions", sa.Integer(), nullable=True),
            sa.Column("redemptions", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("active", sa.Boolean(), nullable=False, server_default=sa.true()),
            sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        )

    if "promotion_plans" not in tables:
        op.create_table(
            "promotion_plans",
            sa.Column("promotion_id", UUID, sa.ForeignKey("promotions.id", ondelete="CASCADE"), primary_key=True),
            sa.Column("plan_id", UUID, sa.ForeignKey("plans.id", ondelete="CASCADE"), primary_key=True),
        )

    _add_columns(inspector, "plans", _PLAN_COLS)
    added = _add_columns(inspector, "custom_services", _SERVICE_COLS)
    if "category" in added:
        # Los servicios no recurrentes de hoy (instalación, visitas) pasan a "cargo único".
        op.execute("UPDATE custom_services SET category = 'one_time' WHERE recurring = false")
    _add_columns(inspector, "client_custom_services", _CLIENT_SERVICE_COLS)
    _add_columns(inspector, "client_plans", _CLIENT_PLAN_COLS)
    _add_columns(inspector, "invoice_items", _ITEM_COLS)


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = set(inspector.get_table_names())

    _drop_columns(inspector, "invoice_items", _ITEM_COLS)
    _drop_columns(inspector, "client_plans", _CLIENT_PLAN_COLS)
    _drop_columns(inspector, "client_custom_services", _CLIENT_SERVICE_COLS)
    _drop_columns(inspector, "custom_services", _SERVICE_COLS)
    _drop_columns(inspector, "plans", _PLAN_COLS)
    for table in ("promotion_plans", "promotions", "installation_types"):
        if table in tables:
            op.drop_table(table)
