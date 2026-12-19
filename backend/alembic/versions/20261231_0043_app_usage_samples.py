"""app_usage_samples: uso por app y cliente en cada sondeo (particionada por mes).

Revision ID: 0043_app_usage_samples
Revises: 0042_traffic_api_default
Create Date: 2026-12-31

Idempotente: en bases nuevas el baseline (create_all) ya crea la tabla particionada.
Las particiones mensuales las crea `services/partitions.py` (ensure_partition_exists y la tarea diaria).
"""
from alembic import op
from sqlalchemy import text

revision = "0043_app_usage_samples"
down_revision = "0042_traffic_api_default"
branch_labels = None
depends_on = None


def upgrade() -> None:
    conn = op.get_bind()
    if conn.dialect.name != "postgresql":
        return
    conn.execute(text("SET lock_timeout = '15s'"))
    conn.execute(text(
        """
        CREATE TABLE IF NOT EXISTS app_usage_samples (
            router_id CHAR(32) NOT NULL REFERENCES routers(id) ON DELETE CASCADE,
            client_id CHAR(32) NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
            app VARCHAR(60) NOT NULL,
            category VARCHAR(40) NOT NULL,
            rx_bytes BIGINT NOT NULL DEFAULT 0,
            tx_bytes BIGINT NOT NULL DEFAULT 0,
            "timestamp" TIMESTAMPTZ NOT NULL
        ) PARTITION BY RANGE ("timestamp");
        """
    ))
    conn.execute(text(
        'CREATE INDEX IF NOT EXISTS ix_app_usage_router_ts ON app_usage_samples (router_id, "timestamp")'
    ))
    conn.execute(text(
        'CREATE INDEX IF NOT EXISTS ix_app_usage_client_ts ON app_usage_samples (client_id, "timestamp")'
    ))


def downgrade() -> None:
    conn = op.get_bind()
    if conn.dialect.name != "postgresql":
        return
    conn.execute(text("DROP TABLE IF EXISTS app_usage_samples"))
