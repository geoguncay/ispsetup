"""routers: retirar el modo de seguridad hotspot_api

Revision ID: 0009_retire_hotspot_mode
Revises: 0008_bulk_job_kind
Create Date: 2026-12-08

El modo `hotspot_api` nunca configuró nada en RouterOS (solo desactivaba el accounting PPP) y
el ISP no opera Hotspot. Los routers que lo tuvieran pasan a `none_api`, que es equivalente.
"""
import sqlalchemy as sa
from alembic import op

revision = "0009_retire_hotspot_mode"
down_revision = "0008_bulk_job_kind"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    if "routers" not in sa.inspect(bind).get_table_names():
        return
    op.execute("UPDATE routers SET security_mode = 'none_api' WHERE security_mode = 'hotspot_api'")


def downgrade() -> None:
    # No hay forma de saber qué routers estaban en hotspot_api; el modo equivalente se conserva.
    pass
