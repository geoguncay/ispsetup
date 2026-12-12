"""client_status_samples, client_status_rollups, client_outages: historial de presencia del cliente

Revision ID: 0023_client_status_history
Revises: 0022_client_status_jitter
Create Date: 2026-12-17

Tablas nuevas para las estadísticas del cliente (disponibilidad, cortes, calidad). Las llenan el
worker `client_presence` y la tarea `client_history.rollup_client_status`. Idempotente: en una base
nueva el baseline ya las crea.
"""
import sqlalchemy as sa

from alembic import op

revision = "0023_client_status_history"
down_revision = "0022_client_status_jitter"
branch_labels = None
depends_on = None

UUID = sa.Uuid(native_uuid=False)


def upgrade() -> None:
    tables = set(sa.inspect(op.get_bind()).get_table_names())

    if "client_status_samples" not in tables:
        op.create_table(
            "client_status_samples",
            sa.Column("client_id", UUID, sa.ForeignKey("clients.id", ondelete="CASCADE"), nullable=False),
            sa.Column("timestamp", sa.DateTime(timezone=True), nullable=False),
            sa.Column("state", sa.String(10), nullable=False),
            sa.Column("latency_ms", sa.Float(), nullable=True),
            sa.Column("packet_loss", sa.Integer(), nullable=True),
            sa.Column("jitter_ms", sa.Float(), nullable=True),
            sa.PrimaryKeyConstraint("client_id", "timestamp"),
        )
        op.create_index("ix_client_status_samples_ts", "client_status_samples", ["timestamp"])

    if "client_status_rollups" not in tables:
        zero = sa.text("0")
        op.create_table(
            "client_status_rollups",
            sa.Column("resolution", sa.Integer(), nullable=False),
            sa.Column("bucket", sa.DateTime(timezone=True), nullable=False),
            sa.Column("client_id", UUID, sa.ForeignKey("clients.id", ondelete="CASCADE"), nullable=False),
            sa.Column("rounds_online", sa.Integer(), nullable=False, server_default=zero),
            sa.Column("rounds_offline", sa.Integer(), nullable=False, server_default=zero),
            sa.Column("rounds_suspended", sa.Integer(), nullable=False, server_default=zero),
            sa.Column("rounds_unknown", sa.Integer(), nullable=False, server_default=zero),
            sa.Column("ping_count", sa.Integer(), nullable=False, server_default=zero),
            sa.Column("latency_sum", sa.Float(), nullable=False, server_default=zero),
            sa.Column("latency_max", sa.Float(), nullable=True),
            sa.Column("latency_p95", sa.Float(), nullable=True),
            sa.Column("loss_count", sa.Integer(), nullable=False, server_default=zero),
            sa.Column("loss_sum", sa.Integer(), nullable=False, server_default=zero),
            sa.Column("jitter_count", sa.Integer(), nullable=False, server_default=zero),
            sa.Column("jitter_sum", sa.Float(), nullable=False, server_default=zero),
            sa.PrimaryKeyConstraint("resolution", "bucket", "client_id"),
        )
        op.create_index("ix_client_status_rollups_client", "client_status_rollups",
                        ["client_id", "resolution", "bucket"])

    if "client_outages" not in tables:
        op.create_table(
            "client_outages",
            sa.Column("id", UUID, primary_key=True),
            sa.Column("client_id", UUID, sa.ForeignKey("clients.id", ondelete="CASCADE"), nullable=False),
            sa.Column("router_id", UUID, sa.ForeignKey("routers.id", ondelete="SET NULL"), nullable=True),
            sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("ended_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("duration_seconds", sa.Integer(), nullable=True),
            sa.Column("end_reason", sa.String(10), nullable=True),
        )
        op.create_index("ix_client_outages_client", "client_outages", ["client_id", "started_at"])
        op.create_index("ix_client_outages_open", "client_outages", ["client_id", "ended_at"])


def downgrade() -> None:
    op.drop_index("ix_client_outages_open", table_name="client_outages")
    op.drop_index("ix_client_outages_client", table_name="client_outages")
    op.drop_table("client_outages")
    op.drop_index("ix_client_status_rollups_client", table_name="client_status_rollups")
    op.drop_table("client_status_rollups")
    op.drop_index("ix_client_status_samples_ts", table_name="client_status_samples")
    op.drop_table("client_status_samples")
