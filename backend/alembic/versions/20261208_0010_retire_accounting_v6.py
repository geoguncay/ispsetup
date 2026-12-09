"""routers: retirar el modo de tráfico accounting_v6

Revision ID: 0010_retire_accounting_v6
Revises: 0009_retire_hotspot_mode
Create Date: 2026-12-08

`accounting_v6` activaba /ip/accounting en RouterOS 6 pero ningún proceso leía esos datos, así
que nunca produjo mediciones. Los routers que lo tuvieran pasan a `queue_accounting` (que sí
mide, por cola). No se toca nada en el MikroTik: el accounting que hubiera quedado activo se
desactiva la próxima vez que el router reciba sus ajustes.
"""
import sqlalchemy as sa
from alembic import op

revision = "0010_retire_accounting_v6"
down_revision = "0009_retire_hotspot_mode"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    if "routers" not in sa.inspect(bind).get_table_names():
        return
    op.execute(
        "UPDATE routers SET traffic_accounting = 'queue_accounting' "
        "WHERE traffic_accounting = 'accounting_v6'"
    )


def downgrade() -> None:
    pass
