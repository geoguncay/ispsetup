"""map_canvas_views: vistas guardadas de mapas/topología, cobertura sectorial y enlaces extendidos.

Revision ID: 0031_map_canvas_views
Revises: 0030_device_network_identity
Create Date: 2026-12-25

Idempotente: compatible con PostgreSQL y SQLite.
- Crea la tabla `map_views` para guardar vistas/presentaciones, filtros, viewport y posiciones del lienzo.
- Añade `beamwidth_deg` y `coverage_radius_m` a `map_access_points`.
- Extiende `map_links` (`source_type`, `target_type`, `kind` a varchar(20), más `label` y `metadata_json`).
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0031_map_canvas_views"
down_revision = "0030_device_network_identity"
branch_labels = None
depends_on = None

JSON_TYPE = sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = set(inspector.get_table_names())

    # 1. Extender map_access_points con parámetros de cobertura sectorial
    if "map_access_points" in tables:
        ap_cols = {c["name"] for c in inspector.get_columns("map_access_points")}
        with op.batch_alter_table("map_access_points") as batch:
            if "beamwidth_deg" not in ap_cols:
                batch.add_column(sa.Column("beamwidth_deg", sa.Integer(), nullable=True))
            if "coverage_radius_m" not in ap_cols:
                batch.add_column(sa.Column("coverage_radius_m", sa.Integer(), nullable=True))

    # 2. Extender map_links para soportar load_balancer y metadatos de enlace
    if "map_links" in tables:
        link_cols = {c["name"]: c for c in inspector.get_columns("map_links")}
        with op.batch_alter_table("map_links") as batch:
            for col_name in ("kind", "source_type", "target_type"):
                if col_name in link_cols:
                    batch.alter_column(
                        col_name,
                        existing_type=sa.String(length=10),
                        type_=sa.String(length=20),
                        existing_nullable=False,
                    )
            if "label" not in link_cols:
                batch.add_column(sa.Column("label", sa.String(length=80), nullable=True))
            if "metadata_json" not in link_cols:
                batch.add_column(sa.Column("metadata_json", JSON_TYPE, nullable=True))

    # 3. Crear tabla map_views
    if "map_views" not in tables:
        op.create_table(
            "map_views",
            sa.Column("id", sa.Uuid(native_uuid=False), primary_key=True),
            sa.Column("name", sa.String(length=120), nullable=False),
            sa.Column("description", sa.Text(), nullable=True),
            sa.Column("is_default", sa.Boolean(), nullable=False, server_default=sa.false()),
            sa.Column("view_mode", sa.String(length=20), nullable=False, server_default="topology"),
            sa.Column("map_style", sa.String(length=20), nullable=False, server_default="dark"),
            sa.Column("filters", JSON_TYPE, nullable=True),
            sa.Column("viewport", JSON_TYPE, nullable=True),
            sa.Column("node_positions", JSON_TYPE, nullable=True),
            sa.Column("included_nodes", JSON_TYPE, nullable=True),
            sa.Column("annotations", JSON_TYPE, nullable=True),
            sa.Column(
                "created_by_id",
                sa.Uuid(native_uuid=False),
                sa.ForeignKey("users.id", ondelete="SET NULL"),
                nullable=True,
            ),
            sa.Column(
                "created_at",
                sa.DateTime(timezone=True),
                server_default=sa.func.now(),
                nullable=False,
            ),
            sa.Column(
                "updated_at",
                sa.DateTime(timezone=True),
                server_default=sa.func.now(),
                nullable=False,
            ),
        )


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = set(inspector.get_table_names())

    if "map_views" in tables:
        op.drop_table("map_views")

    if "map_links" in tables:
        link_cols = {c["name"] for c in inspector.get_columns("map_links")}
        with op.batch_alter_table("map_links") as batch:
            for col in ("metadata_json", "label"):
                if col in link_cols:
                    batch.drop_column(col)

    if "map_access_points" in tables:
        ap_cols = {c["name"] for c in inspector.get_columns("map_access_points")}
        with op.batch_alter_table("map_access_points") as batch:
            for col in ("coverage_radius_m", "beamwidth_deg"):
                if col in ap_cols:
                    batch.drop_column(col)
