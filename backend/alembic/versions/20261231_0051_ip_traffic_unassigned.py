"""Tablas históricas de tráfico IP sin cliente.

Revision ID: 0051_ip_traffic_unassigned
Revises: 0050_notifications_read_at

Esta revisión ya está aplicada en algunas instalaciones. Se conserva su esquema para
reconocer la revisión y permitir que 0052 transfiera las muestras al esquema actual.
"""
from alembic import op
from sqlalchemy import text

revision = "0051_ip_traffic_unassigned"
down_revision = "0050_notifications_read_at"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return
    op.execute(text("""
        CREATE TABLE IF NOT EXISTS ip_traffic_samples (
            router_id CHAR(32) NOT NULL REFERENCES routers(id) ON DELETE CASCADE,
            ip VARCHAR(45) NOT NULL,
            timestamp TIMESTAMPTZ NOT NULL,
            rx_bytes BIGINT NOT NULL DEFAULT 0,
            tx_bytes BIGINT NOT NULL DEFAULT 0,
            rx_delta_bytes BIGINT NOT NULL DEFAULT 0,
            tx_delta_bytes BIGINT NOT NULL DEFAULT 0,
            rx_rate BIGINT NOT NULL DEFAULT 0,
            tx_rate BIGINT NOT NULL DEFAULT 0,
            PRIMARY KEY (router_id, ip, timestamp)
        )
    """))
    op.execute(text("""
        CREATE INDEX IF NOT EXISTS ix_ip_traffic_samples_ts
        ON ip_traffic_samples (timestamp)
    """))
    op.execute(text("""
        CREATE TABLE IF NOT EXISTS ip_traffic_links (
            router_id CHAR(32) NOT NULL REFERENCES routers(id) ON DELETE CASCADE,
            ip VARCHAR(45) NOT NULL,
            client_id CHAR(32) NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
            linked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            moved_rows BIGINT NOT NULL DEFAULT 0,
            PRIMARY KEY (router_id, ip, client_id)
        )
    """))


def downgrade() -> None:
    # La tabla puede contener muestras históricas. No se elimina automáticamente.
    pass
