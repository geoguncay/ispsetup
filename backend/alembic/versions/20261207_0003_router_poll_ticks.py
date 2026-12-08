"""router_poll_ticks: latido del sondeo de trafico

Revision ID: 0003_router_poll_ticks
Revises: 0002_traffic_indexes
Create Date: 2026-12-07

Tabla particionada por mes con una fila por router y por tick de poll_traffic. Ver
docs/PLAN_ALMACENAMIENTO_TRAFICO.md, seccion 4. Idempotente: en una base nueva el baseline
ya la creo desde el modelo. Crea las particiones del mes actual y los 3 siguientes; despues
las mantiene la tarea diaria ensure_traffic_partitions.
"""
from datetime import datetime, timezone

from alembic import op
from sqlalchemy import text

revision = "0003_router_poll_ticks"
down_revision = "0002_traffic_indexes"
branch_labels = None
depends_on = None


def upgrade() -> None:
    conn = op.get_bind()
    if conn.dialect.name != "postgresql":
        return
    conn.execute(text("""
        CREATE TABLE IF NOT EXISTS router_poll_ticks (
            "timestamp" TIMESTAMPTZ NOT NULL,
            router_id CHAR(32) NOT NULL REFERENCES routers(id) ON DELETE CASCADE,
            ok BOOLEAN NOT NULL,
            flow_ok BOOLEAN,
            duration_ms INTEGER,
            error VARCHAR(40),
            PRIMARY KEY ("timestamp", router_id)
        ) PARTITION BY RANGE ("timestamp")
    """))
    conn.execute(text(
        "CREATE INDEX IF NOT EXISTS ix_router_poll_ticks_router_ts ON router_poll_ticks (router_id, \"timestamp\")"
    ))
    now = datetime.now(timezone.utc)
    for offset in range(4):
        index = now.year * 12 + (now.month - 1) + offset
        year, month = index // 12, index % 12 + 1
        ny, nm = (year + 1, 1) if month == 12 else (year, month + 1)
        conn.execute(text(
            f"CREATE TABLE IF NOT EXISTS router_poll_ticks_y{year}m{month:02d} "
            f"PARTITION OF router_poll_ticks "
            f"FOR VALUES FROM ('{year}-{month:02d}-01') TO ('{ny}-{nm:02d}-01')"
        ))


def downgrade() -> None:
    conn = op.get_bind()
    if conn.dialect.name != "postgresql":
        return
    conn.execute(text("DROP TABLE IF EXISTS router_poll_ticks"))
