"""client_access_point: vinculación directa Cliente → Punto de Acceso (AP)

Revision ID: 0029_client_access_point
Revises: 0028_devices_lb_toggle
Create Date: 2026-12-23

Idempotente: en una base nueva el baseline ya crea la columna.
Rellena `clients.access_point_id` a partir de los enlaces `map_links` existentes (ap ↔ client).
"""
import sqlalchemy as sa

from alembic import op

revision = "0029_client_access_point"
down_revision = "0028_devices_lb_toggle"
branch_labels = None
depends_on = None

UUID = sa.Uuid(native_uuid=False)


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    cols = {c["name"] for c in inspector.get_columns("clients")}
    if "access_point_id" not in cols:
        with op.batch_alter_table("clients") as batch:
            batch.add_column(sa.Column("access_point_id", UUID, nullable=True))
            batch.create_foreign_key(
                "fk_clients_access_point_id",
                "map_access_points",
                ["access_point_id"],
                ["id"],
                ondelete="SET NULL",
            )
            batch.create_index("ix_clients_access_point_id", ["access_point_id"])

    # Backfill desde enlaces existentes en map_links (ap <-> client)
    links = bind.execute(sa.text(
        "SELECT source_type, source_id, target_type, target_id FROM map_links "
        "WHERE (source_type = 'ap' AND target_type = 'client') "
        "   OR (source_type = 'client' AND target_type = 'ap')"
    )).fetchall()
    for st, sid, _tt, tid in links:
        ap_id, client_id = (sid, tid) if st == "ap" else (tid, sid)
        bind.execute(
            sa.text(
                "UPDATE clients SET access_point_id = :ap_id "
                "WHERE id = :client_id AND access_point_id IS NULL"
            ),
            {"ap_id": ap_id, "client_id": client_id},
        )


def downgrade() -> None:
    inspector = sa.inspect(op.get_bind())
    fks = {fk["name"] for fk in inspector.get_foreign_keys("clients")}
    indexes = {ix["name"] for ix in inspector.get_indexes("clients")}
    with op.batch_alter_table("clients") as batch:
        if "ix_clients_access_point_id" in indexes:
            batch.drop_index("ix_clients_access_point_id")
        if "fk_clients_access_point_id" in fks:
            batch.drop_constraint("fk_clients_access_point_id", type_="foreignkey")
        batch.drop_column("access_point_id")
