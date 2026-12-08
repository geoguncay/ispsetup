"""traffic_samples: indices compuestos (client, ts) y (router, ts) + BRIN(ts)

Revision ID: 0002_traffic_indexes
Revises: 0001_baseline
Create Date: 2026-12-07

Fase 2 de docs/PLAN_ALMACENAMIENTO_TRAFICO.md. Reemplaza los indices de una sola columna
(router_id, client_id) por (router_id, timestamp), (client_id, timestamp) y un BRIN sobre
timestamp. Las consultas filtran siempre por equipo/cliente + rango de tiempo; el indice
compuesto evita filtrar despues y el BRIN es casi gratis en datos que entran ordenados.

Sin bloquear escrituras en tablas grandes: el indice del padre se crea `ON ONLY` (queda
invalido), cada particion construye el suyo con CREATE INDEX CONCURRENTLY y se adjunta.
Al adjuntar la ultima, el del padre pasa a valido; las particiones futuras heredan los
indices del padre al crearse. Alembic corre en AUTOCOMMIT (ver env.py), que CONCURRENTLY
exige. Idempotente: se puede repetir tras una interrupcion.
"""
from alembic import op
from sqlalchemy import text

revision = "0002_traffic_indexes"
down_revision = "0001_baseline"
branch_labels = None
depends_on = None

TABLE = "traffic_samples"

# nombre -> (definicion de columnas, metodo)
NEW_INDEXES = {
    "ix_traffic_samples_client_ts": ("(client_id, timestamp)", "btree"),
    "ix_traffic_samples_router_ts": ("(router_id, timestamp)", "btree"),
    "ix_traffic_samples_ts_brin": ("(timestamp)", "brin"),
}
OLD_INDEXES = {
    "ix_traffic_samples_router_id": "(router_id)",
    "ix_traffic_samples_client_id": "(client_id)",
}


def _partitions(conn) -> list[str]:
    rows = conn.execute(text(
        "SELECT c.relname FROM pg_inherits i "
        "JOIN pg_class c ON c.oid = i.inhrelid JOIN pg_class p ON p.oid = i.inhparent "
        "WHERE p.relname = :t ORDER BY c.relname"
    ), {"t": TABLE}).scalars().all()
    return list(rows)


def _build(conn, indexes: dict[str, tuple[str, str]]) -> None:
    partitions = _partitions(conn)
    for name, (cols, method) in indexes.items():
        conn.execute(text(f"CREATE INDEX IF NOT EXISTS {name} ON ONLY {TABLE} USING {method} {cols}"))
        for part in partitions:
            part_index = f"{part}_{name.removeprefix('ix_traffic_samples_')}"
            conn.execute(text(
                f"CREATE INDEX CONCURRENTLY IF NOT EXISTS {part_index} ON {part} USING {method} {cols}"
            ))
            conn.execute(text(f"ALTER INDEX {name} ATTACH PARTITION {part_index}"))


def upgrade() -> None:
    conn = op.get_bind()
    if conn.dialect.name != "postgresql":
        return
    _build(conn, NEW_INDEXES)
    for name in OLD_INDEXES:
        conn.execute(text(f"DROP INDEX IF EXISTS {name}"))


def downgrade() -> None:
    conn = op.get_bind()
    if conn.dialect.name != "postgresql":
        return
    _build(conn, {name: (cols, "btree") for name, cols in OLD_INDEXES.items()})
    for name in NEW_INDEXES:
        conn.execute(text(f"DROP INDEX IF EXISTS {name}"))
