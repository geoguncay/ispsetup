"""client_statuses: estado de conexión de cada cliente visto desde su router

Revision ID: 0019_client_statuses
Revises: 0018_drop_billing_notif
Create Date: 2026-12-13

Tabla nueva que llena el worker `client_presence` (PPP activo, ARP, leases DHCP y ping desde el
MikroTik). Idempotente: en una base nueva el baseline ya la crea.
"""
import sqlalchemy as sa
from alembic import op

revision = "0019_client_statuses"
down_revision = "0018_drop_billing_notif"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if "client_statuses" in sa.inspect(op.get_bind()).get_table_names():
        return
    op.create_table(
        "client_statuses",
        sa.Column("client_id", sa.Uuid(native_uuid=False), sa.ForeignKey("clients.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("router_id", sa.Uuid(native_uuid=False), sa.ForeignKey("routers.id", ondelete="SET NULL"), nullable=True),
        sa.Column("online", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("source", sa.String(10), nullable=True),
        sa.Column("ip_detected", sa.String(45), nullable=True),
        sa.Column("mac_detected", sa.String(17), nullable=True),
        sa.Column("mac_mismatch", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("latency_ms", sa.Float(), nullable=True),
        sa.Column("packet_loss", sa.Integer(), nullable=True),
        sa.Column("last_seen_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_ping_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("offline_since", sa.DateTime(timezone=True), nullable=True),
        sa.Column("checked_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_client_statuses_router_id", "client_statuses", ["router_id"])


def downgrade() -> None:
    op.drop_index("ix_client_statuses_router_id", table_name="client_statuses")
    op.drop_table("client_statuses")
