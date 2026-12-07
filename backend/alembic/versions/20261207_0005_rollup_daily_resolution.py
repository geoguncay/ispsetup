"""agregados diarios: resolution de los rollups pasa a INTEGER (86400 no cabe en SMALLINT)

Revision ID: 0005_rollup_daily
Revises: 0004_traffic_rollups
Create Date: 2026-12-07

Rollup diario (resolution = 86400). Idempotente: solo altera la columna si aun es smallint.
Las tablas de rollup son pequenas (agregados, no muestras), el ALTER las reescribe en segundos.
"""
from alembic import op
from sqlalchemy import text

revision = "0005_rollup_daily"
down_revision = "0004_traffic_rollups"
branch_labels = None
depends_on = None

TABLES = ("traffic_client_rollups", "traffic_router_rollups")


def _set_type(conn, target: str, current: str) -> None:
    for table in TABLES:
        found = conn.execute(text(
            "SELECT data_type FROM information_schema.columns "
            "WHERE table_name = :t AND column_name = 'resolution'"
        ), {"t": table}).scalar()
        if found == current:
            conn.execute(text(f"ALTER TABLE {table} ALTER COLUMN resolution TYPE {target}"))


def upgrade() -> None:
    conn = op.get_bind()
    if conn.dialect.name != "postgresql":
        return
    _set_type(conn, "INTEGER", "smallint")


def downgrade() -> None:
    conn = op.get_bind()
    if conn.dialect.name != "postgresql":
        return
    # Los diarios no caben en SMALLINT: se descartan antes de volver atras.
    for table in TABLES:
        conn.execute(text(f"DELETE FROM {table} WHERE resolution > 32767"))
    _set_type(conn, "SMALLINT", "integer")
