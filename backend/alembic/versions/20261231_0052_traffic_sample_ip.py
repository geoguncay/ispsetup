"""Añade IP observada a traffic_samples y conserva el historial previo.

Revision ID: 0052_traffic_sample_ip
Revises: 0051_ip_traffic_unassigned
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy import text

revision = "0052_traffic_sample_ip"
down_revision = "0051_ip_traffic_unassigned"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    if "ip_address" not in {column["name"] for column in sa.inspect(bind).get_columns("traffic_samples")}:
        op.add_column("traffic_samples", sa.Column("ip_address", sa.String(length=45), nullable=True))
    op.execute(text(
        "CREATE INDEX IF NOT EXISTS ix_traffic_samples_router_ip_ts "
        "ON traffic_samples (router_id, ip_address, timestamp)"
    ))

    # La revisión anterior guardó muestras en una tabla lateral. Copiarlas mantiene
    # disponible el histórico de las 47k+ muestras ya recogidas en esa instalación.
    op.execute(text("""
        DO $$
        BEGIN
            IF to_regclass('ip_traffic_samples') IS NOT NULL THEN
                INSERT INTO traffic_samples (
                    router_id, client_id, ip_address, interface_name,
                    rx_bytes, tx_bytes, rx_delta_bytes, tx_delta_bytes,
                    rx_rate, tx_rate, timestamp
                )
                SELECT old.router_id, NULL, old.ip, NULL,
                       old.rx_bytes, old.tx_bytes, old.rx_delta_bytes, old.tx_delta_bytes,
                       old.rx_rate, old.tx_rate, old.timestamp
                FROM ip_traffic_samples AS old
                WHERE NOT EXISTS (
                    SELECT 1 FROM traffic_samples AS current
                    WHERE current.router_id = old.router_id
                      AND current.ip_address = old.ip
                      AND current.interface_name IS NULL
                      AND current.timestamp = old.timestamp
                );
            END IF;
        END $$;
    """))


def downgrade() -> None:
    op.drop_index("ix_traffic_samples_router_ip_ts", table_name="traffic_samples")
    op.drop_column("traffic_samples", "ip_address")
