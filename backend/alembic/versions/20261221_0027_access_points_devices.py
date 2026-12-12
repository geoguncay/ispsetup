"""access_points_devices: módulo opcional Dispositivos → APs (PtP/PtMP) y monitoreo SNMP

Revision ID: 0027_access_points_devices
Revises: 0026_collections
Create Date: 2026-12-21

Idempotente: en una base nueva el baseline ya crea las tablas y columnas.

- `system_settings.devices_aps_enabled`: activa el apartado Dispositivos → APs y su monitoreo.
- `map_access_points`: coordenadas opcionales + campos de dispositivo (link_mode, active, site_id,
  router_id, vendor, model, ssid, mac_address, web_port, web_https, snmp_*, notes, updated_at).
- Tablas `ap_snmp_status`, `ap_snmp_samples` y `ap_outages`.
"""
import sqlalchemy as sa
from alembic import op

revision = "0027_access_points_devices"
down_revision = "0026_collections"
branch_labels = None
depends_on = None

UUID = sa.Uuid(native_uuid=False)


def _columns(inspector, table: str) -> dict[str, dict]:
    return {c["name"]: c for c in inspector.get_columns(table)}


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)

    # 1. SystemSettings: toggle de módulo APs en Dispositivos
    settings_cols = _columns(inspector, "system_settings")
    if "devices_aps_enabled" not in settings_cols:
        op.add_column(
            "system_settings",
            sa.Column("devices_aps_enabled", sa.Boolean(), nullable=False, server_default=sa.false()),
        )

    # 2. MapAccessPoint: coordenadas opcionales + metadatos de dispositivo y SNMP
    ap_cols = _columns(inspector, "map_access_points")
    need_lat_nullable = "latitude" in ap_cols and not ap_cols["latitude"].get("nullable", True)
    need_lng_nullable = "longitude" in ap_cols and not ap_cols["longitude"].get("nullable", True)

    new_ap_columns: list[tuple[str, sa.Column]] = [
        ("link_mode", sa.Column("link_mode", sa.String(10), nullable=False, server_default="ptmp")),
        ("active", sa.Column("active", sa.Boolean(), nullable=False, server_default=sa.true())),
        ("site_id", sa.Column("site_id", UUID, nullable=True)),
        ("router_id", sa.Column("router_id", UUID, nullable=True)),
        ("vendor", sa.Column("vendor", sa.String(30), nullable=True)),
        ("model", sa.Column("model", sa.String(120), nullable=True)),
        ("ssid", sa.Column("ssid", sa.String(64), nullable=True)),
        ("mac_address", sa.Column("mac_address", sa.String(17), nullable=True)),
        ("web_port", sa.Column("web_port", sa.Integer(), nullable=True)),
        ("web_https", sa.Column("web_https", sa.Boolean(), nullable=False, server_default=sa.true())),
        ("snmp_enabled", sa.Column("snmp_enabled", sa.Boolean(), nullable=False, server_default=sa.true())),
        ("snmp_community_encrypted", sa.Column("snmp_community_encrypted", sa.Text(), nullable=True)),
        ("snmp_port", sa.Column("snmp_port", sa.Integer(), nullable=True)),
        ("notes", sa.Column("notes", sa.Text(), nullable=True)),
        ("updated_at", sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False)),
    ]
    missing_cols = [(name, col) for name, col in new_ap_columns if name not in ap_cols]
    if need_lat_nullable or need_lng_nullable or missing_cols:
        with op.batch_alter_table("map_access_points") as batch:
            if need_lat_nullable:
                batch.alter_column("latitude", existing_type=sa.Float(), nullable=True)
            if need_lng_nullable:
                batch.alter_column("longitude", existing_type=sa.Float(), nullable=True)
            for name, col in missing_cols:
                batch.add_column(col)
                if name == "site_id":
                    batch.create_foreign_key("fk_map_access_points_site_id", "sites", ["site_id"], ["id"], ondelete="SET NULL")
                elif name == "router_id":
                    batch.create_foreign_key("fk_map_access_points_router_id", "routers", ["router_id"], ["id"], ondelete="SET NULL")

    # Backfill link_mode='ptp' para radios que ya participan en un enlace PtP
    bind.execute(sa.text(
        "UPDATE map_access_points SET link_mode = 'ptp' "
        "WHERE link_mode = 'ptmp' AND id IN ("
        "  SELECT source_id FROM map_links WHERE kind = 'ptp' AND source_type = 'ap' "
        "  UNION "
        "  SELECT target_id FROM map_links WHERE kind = 'ptp' AND target_type = 'ap'"
        ")"
    ))

    # 3. Tablas de monitoreo SNMP de APs
    tables = set(inspector.get_table_names())
    if "ap_snmp_status" not in tables:
        op.create_table(
            "ap_snmp_status",
            sa.Column("ap_id", UUID, sa.ForeignKey("map_access_points.id", ondelete="CASCADE"), primary_key=True),
            sa.Column("status", sa.String(20), nullable=False, server_default="unknown"),
            sa.Column("reachable", sa.Boolean(), nullable=False, server_default=sa.false()),
            sa.Column("vendor_detected", sa.String(20), nullable=True),
            sa.Column("sys_descr", sa.String(255), nullable=True),
            sa.Column("sys_name", sa.String(120), nullable=True),
            sa.Column("firmware", sa.String(120), nullable=True),
            sa.Column("uptime_seconds", sa.BigInteger(), nullable=True),
            sa.Column("cpu_load", sa.Float(), nullable=True),
            sa.Column("memory_used_pct", sa.Float(), nullable=True),
            sa.Column("signal_dbm", sa.Float(), nullable=True),
            sa.Column("noise_dbm", sa.Float(), nullable=True),
            sa.Column("ccq", sa.Float(), nullable=True),
            sa.Column("tx_rate_mbps", sa.Float(), nullable=True),
            sa.Column("rx_rate_mbps", sa.Float(), nullable=True),
            sa.Column("airmax_quality", sa.Integer(), nullable=True),
            sa.Column("airmax_capacity", sa.Integer(), nullable=True),
            sa.Column("frequency_mhz", sa.Integer(), nullable=True),
            sa.Column("channel_width_mhz", sa.Integer(), nullable=True),
            sa.Column("ssid_detected", sa.String(64), nullable=True),
            sa.Column("mac_detected", sa.String(17), nullable=True),
            sa.Column("connected_stations", sa.Integer(), nullable=True),
            sa.Column("tx_bps", sa.Float(), nullable=True),
            sa.Column("rx_bps", sa.Float(), nullable=True),
            sa.Column("last_if_in_octets", sa.BigInteger(), nullable=True),
            sa.Column("last_if_out_octets", sa.BigInteger(), nullable=True),
            sa.Column("last_if_ts", sa.DateTime(timezone=True), nullable=True),
            sa.Column("stations_json", sa.JSON(), nullable=True),
            sa.Column("error", sa.String(255), nullable=True),
            sa.Column("last_ok_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("checked_at", sa.DateTime(timezone=True), nullable=False),
        )

    if "ap_snmp_samples" not in tables:
        op.create_table(
            "ap_snmp_samples",
            sa.Column("ap_id", UUID, sa.ForeignKey("map_access_points.id", ondelete="CASCADE"), nullable=False),
            sa.Column("timestamp", sa.DateTime(timezone=True), nullable=False),
            sa.Column("reachable", sa.Boolean(), nullable=False, server_default=sa.true()),
            sa.Column("signal_dbm", sa.Float(), nullable=True),
            sa.Column("noise_dbm", sa.Float(), nullable=True),
            sa.Column("ccq", sa.Float(), nullable=True),
            sa.Column("tx_rate_mbps", sa.Float(), nullable=True),
            sa.Column("rx_rate_mbps", sa.Float(), nullable=True),
            sa.Column("connected_stations", sa.Integer(), nullable=True),
            sa.Column("tx_bps", sa.Float(), nullable=True),
            sa.Column("rx_bps", sa.Float(), nullable=True),
            sa.Column("cpu_load", sa.Float(), nullable=True),
            sa.PrimaryKeyConstraint("ap_id", "timestamp"),
        )
        op.create_index("ix_ap_snmp_samples_ts", "ap_snmp_samples", ["timestamp"])

    if "ap_outages" not in tables:
        op.create_table(
            "ap_outages",
            sa.Column("id", UUID, primary_key=True),
            sa.Column("ap_id", UUID, sa.ForeignKey("map_access_points.id", ondelete="CASCADE"), nullable=False),
            sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("ended_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("duration_seconds", sa.Integer(), nullable=True),
            sa.Column("reason", sa.String(255), nullable=True),
        )
        op.create_index("ix_ap_outages_ap_id", "ap_outages", ["ap_id"])


def downgrade() -> None:
    op.drop_index("ix_ap_outages_ap_id", table_name="ap_outages")
    op.drop_table("ap_outages")
    op.drop_index("ix_ap_snmp_samples_ts", table_name="ap_snmp_samples")
    op.drop_table("ap_snmp_samples")
    op.drop_table("ap_snmp_status")

    inspector = sa.inspect(op.get_bind())
    fks = {fk["name"] for fk in inspector.get_foreign_keys("map_access_points")}
    with op.batch_alter_table("map_access_points") as batch:
        for fk_name in ("fk_map_access_points_router_id", "fk_map_access_points_site_id"):
            if fk_name in fks:
                batch.drop_constraint(fk_name, type_="foreignkey")
        for col_name in (
            "updated_at", "notes", "snmp_port", "snmp_community_encrypted", "snmp_enabled",
            "web_https", "web_port", "mac_address", "ssid", "model", "vendor",
            "router_id", "site_id", "active", "link_mode",
        ):
            batch.drop_column(col_name)

    op.drop_column("system_settings", "devices_aps_enabled")
