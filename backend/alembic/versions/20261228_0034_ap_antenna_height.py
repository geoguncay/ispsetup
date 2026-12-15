"""ap_antenna_height: altura de instalación de antena/torre (metros sobre el suelo) en map_access_points.

Revision ID: 0034_ap_antenna_height
Revises: 0033_device_alert_config
Create Date: 2026-12-28

Idempotente: añade `antenna_height_m` (Float) a `map_access_points`.
"""
import sqlalchemy as sa
from alembic import op

revision = "0034_ap_antenna_height"
down_revision = "0033_device_alert_config"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    cols = {c["name"] for c in inspector.get_columns("map_access_points")}
    if "antenna_height_m" not in cols:
        with op.batch_alter_table("map_access_points") as batch:
            batch.add_column(sa.Column("antenna_height_m", sa.Float(), nullable=True))


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    cols = {c["name"] for c in inspector.get_columns("map_access_points")}
    if "antenna_height_m" in cols:
        with op.batch_alter_table("map_access_points") as batch:
            batch.drop_column("antenna_height_m")
