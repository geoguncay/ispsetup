"""traffic_samples sin clave primaria ni columna id (UUID aleatorio)

Revision ID: 0006_traffic_samples_no_pk
Revises: 0005_rollup_daily
Create Date: 2026-12-07

Fase 2 de docs/PLAN_ALMACENAMIENTO_TRAFICO.md. La PK (id, timestamp) con `id` = uuid4 obligaba
a insertar en una posicion aleatoria de un indice grande por cada fila. Ninguna consulta usa
`id`. Una tabla particionada puede carecer de PK; los accesos reales los cubren los indices
(client_id, timestamp), (router_id, timestamp) y el BRIN de la migracion 0002.

Nota: una particion no puede tener columnas distintas de su padre, asi que el plan original de
"crear las particiones nuevas con el esquema nuevo" no es posible; en PostgreSQL DROP CONSTRAINT
y DROP COLUMN sobre el padre son operaciones de catalogo (sin reescribir datos) que toman un lock
exclusivo muy breve. `lock_timeout` evita esperar tras una transaccion larga: si falla, se repite.
Idempotente. El downgrade recrea `id` vacia y sin PK (los ids no se pueden recuperar).
"""
from alembic import op
from sqlalchemy import text

revision = "0006_traffic_samples_no_pk"
down_revision = "0005_rollup_daily"
branch_labels = None
depends_on = None


def upgrade() -> None:
    conn = op.get_bind()
    if conn.dialect.name != "postgresql":
        return
    conn.execute(text("SET lock_timeout = '15s'"))
    conn.execute(text("ALTER TABLE traffic_samples DROP CONSTRAINT IF EXISTS traffic_samples_pkey"))
    conn.execute(text("ALTER TABLE traffic_samples DROP COLUMN IF EXISTS id"))


def downgrade() -> None:
    conn = op.get_bind()
    if conn.dialect.name != "postgresql":
        return
    conn.execute(text("SET lock_timeout = '15s'"))
    conn.execute(text("ALTER TABLE traffic_samples ADD COLUMN IF NOT EXISTS id CHAR(32)"))
