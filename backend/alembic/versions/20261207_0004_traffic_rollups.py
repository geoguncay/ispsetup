"""agregados de trafico: traffic_client_rollups, traffic_router_rollups, traffic_rollup_state

Revision ID: 0004_traffic_rollups
Revises: 0003_router_poll_ticks
Create Date: 2026-12-07

Fase 3 de docs/PLAN_ALMACENAMIENTO_TRAFICO.md. Idempotente (en una base nueva el baseline ya
las crea desde los modelos). No se particionan todavia; ver el plan para la retencion.
"""
from alembic import op
from sqlalchemy import text

revision = "0004_traffic_rollups"
down_revision = "0003_router_poll_ticks"
branch_labels = None
depends_on = None

BIG = "BIGINT NOT NULL DEFAULT 0"


def upgrade() -> None:
    conn = op.get_bind()
    if conn.dialect.name != "postgresql":
        return
    conn.execute(text(f"""
        CREATE TABLE IF NOT EXISTS traffic_client_rollups (
            resolution SMALLINT NOT NULL,
            bucket TIMESTAMPTZ NOT NULL,
            client_id CHAR(32) NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
            rx_bytes {BIG}, tx_bytes {BIG}, rx_rate_sum {BIG}, tx_rate_sum {BIG},
            rx_rate_max {BIG}, tx_rate_max {BIG},
            samples INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (resolution, bucket, client_id)
        )
    """))
    # Lecturas por cliente + rango: la PK empieza por (resolution, bucket); este las cubre.
    conn.execute(text(
        "CREATE INDEX IF NOT EXISTS ix_traffic_client_rollups_client "
        "ON traffic_client_rollups (client_id, resolution, bucket)"
    ))
    conn.execute(text(f"""
        CREATE TABLE IF NOT EXISTS traffic_router_rollups (
            resolution SMALLINT NOT NULL,
            bucket TIMESTAMPTZ NOT NULL,
            router_id CHAR(32) NOT NULL REFERENCES routers(id) ON DELETE CASCADE,
            rx_bytes {BIG}, tx_bytes {BIG}, rx_rate_sum {BIG}, tx_rate_sum {BIG},
            rx_rate_max {BIG}, tx_rate_max {BIG},
            ticks_with_data INTEGER NOT NULL DEFAULT 0,
            ticks_ok INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (resolution, bucket, router_id)
        )
    """))
    conn.execute(text(
        "CREATE INDEX IF NOT EXISTS ix_traffic_router_rollups_router "
        "ON traffic_router_rollups (router_id, resolution, bucket)"
    ))
    conn.execute(text("""
        CREATE TABLE IF NOT EXISTS traffic_rollup_state (
            key VARCHAR(20) PRIMARY KEY,
            watermark TIMESTAMPTZ NOT NULL
        )
    """))


def downgrade() -> None:
    conn = op.get_bind()
    if conn.dialect.name != "postgresql":
        return
    for table in ("traffic_rollup_state", "traffic_router_rollups", "traffic_client_rollups"):
        conn.execute(text(f"DROP TABLE IF EXISTS {table}"))
