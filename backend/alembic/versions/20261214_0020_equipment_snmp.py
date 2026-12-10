"""equipment_snmp: monitoreo SNMP de los equipos de clientes

Revision ID: 0020_equipment_snmp
Revises: 0019_client_statuses
Create Date: 2026-12-14

- system_settings: snmp_enabled, snmp_community_encrypted, snmp_port, snmp_timeout_seconds.
- client_inventory_items.snmp_enabled: activado de entrada en los equipos que usan la IP de la
  conexión del cliente (la antena/CPE), los únicos con una IP inequívoca desde el servidor.
- Tablas equipment_snmp_status y equipment_snmp_samples.
Idempotente.
"""
import sqlalchemy as sa
from alembic import op

revision = "0020_equipment_snmp"
down_revision = "0019_client_statuses"
branch_labels = None
depends_on = None

SETTINGS_COLUMNS = {
    "snmp_enabled": (sa.Boolean(), sa.false()),
    "snmp_community_encrypted": (sa.Text(), None),
    "snmp_port": (sa.Integer(), sa.text("161")),
    "snmp_timeout_seconds": (sa.Integer(), sa.text("2")),
}

METRICS = ("signal_dbm", "noise_dbm", "ccq", "tx_rate_mbps", "rx_rate_mbps")


def _metric_columns() -> list[sa.Column]:
    return [sa.Column(name, sa.Float(), nullable=True) for name in METRICS]


def _columns(table: str) -> set[str]:
    return {c["name"] for c in sa.inspect(op.get_bind()).get_columns(table)}


def upgrade() -> None:
    existing = _columns("system_settings")
    for name, (type_, default) in SETTINGS_COLUMNS.items():
        if name not in existing:
            op.add_column("system_settings", sa.Column(name, type_, nullable=default is None, server_default=default))

    if "snmp_enabled" not in _columns("client_inventory_items"):
        op.add_column("client_inventory_items",
                      sa.Column("snmp_enabled", sa.Boolean(), nullable=False, server_default=sa.false()))
        op.execute("UPDATE client_inventory_items SET snmp_enabled = uses_client_ip")

    tables = sa.inspect(op.get_bind()).get_table_names()
    if "equipment_snmp_status" not in tables:
        op.create_table(
            "equipment_snmp_status",
            sa.Column("client_id", sa.Uuid(native_uuid=False), sa.ForeignKey("clients.id", ondelete="CASCADE"), nullable=False),
            sa.Column("ip", sa.String(45), nullable=False),
            sa.Column("reachable", sa.Boolean(), nullable=False, server_default=sa.false()),
            sa.Column("vendor", sa.String(20), nullable=True),
            sa.Column("sys_descr", sa.String(255), nullable=True),
            sa.Column("sys_name", sa.String(120), nullable=True),
            sa.Column("uptime_seconds", sa.BigInteger(), nullable=True),
            *_metric_columns(),
            sa.Column("quality", sa.Integer(), nullable=True),
            sa.Column("capacity", sa.Integer(), nullable=True),
            sa.Column("frequency_mhz", sa.Integer(), nullable=True),
            sa.Column("ssid", sa.String(64), nullable=True),
            sa.Column("ap_mac", sa.String(17), nullable=True),
            sa.Column("error", sa.String(255), nullable=True),
            sa.Column("last_ok_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("checked_at", sa.DateTime(timezone=True), nullable=False),
            sa.PrimaryKeyConstraint("client_id", "ip"),
        )
    if "equipment_snmp_samples" not in tables:
        op.create_table(
            "equipment_snmp_samples",
            sa.Column("client_id", sa.Uuid(native_uuid=False), sa.ForeignKey("clients.id", ondelete="CASCADE"), nullable=False),
            sa.Column("ip", sa.String(45), nullable=False),
            sa.Column("timestamp", sa.DateTime(timezone=True), nullable=False),
            *_metric_columns(),
            sa.PrimaryKeyConstraint("client_id", "ip", "timestamp"),
        )
        op.create_index("ix_equipment_snmp_samples_ts", "equipment_snmp_samples", ["timestamp"])


def downgrade() -> None:
    op.drop_index("ix_equipment_snmp_samples_ts", table_name="equipment_snmp_samples")
    op.drop_table("equipment_snmp_samples")
    op.drop_table("equipment_snmp_status")
    op.drop_column("client_inventory_items", "snmp_enabled")
    for name in SETTINGS_COLUMNS:
        op.drop_column("system_settings", name)
