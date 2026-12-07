"""
Fase 0 del plan de almacenamiento de tráfico (docs/PLAN_ALMACENAMIENTO_TRAFICO.md).

Informe de SOLO LECTURA sobre la base real: tamaño y filas por partición, ritmo de
crecimiento, clientes/routers activos y EXPLAIN (ANALYZE, BUFFERS) de las consultas críticas.
EXPLAIN ANALYZE ejecuta las consultas (solo SELECT); correrlo fuera de hora punta.

Uso (desde backend/, con la misma DATABASE_URL que la app):
    python -m scripts.traffic_storage_report            > informe.txt
    python -m scripts.traffic_storage_report --no-explain
"""
import argparse
import sys

from sqlalchemy import text

from app.core import database

TABLES = ("traffic_samples", "lb_interface_samples")

PARTITIONS_SQL = """
SELECT c.relname AS partition,
       pg_total_relation_size(c.oid) AS total_bytes,
       pg_relation_size(c.oid) AS heap_bytes,
       pg_indexes_size(c.oid) AS index_bytes,
       GREATEST(c.reltuples, 0)::bigint AS est_rows
FROM pg_inherits i
JOIN pg_class c ON c.oid = i.inhrelid
JOIN pg_class p ON p.oid = i.inhparent
WHERE p.relname = :t
ORDER BY c.relname
"""


def human(n: int) -> str:
    size = float(n)
    for unit in ("B", "KB", "MB", "GB", "TB"):
        if size < 1024 or unit == "TB":
            return f"{size:,.1f} {unit}"
        size /= 1024
    return str(n)


def section(title: str) -> None:
    print(f"\n{'=' * 78}\n{title}\n{'=' * 78}")


def explain(conn, title: str, sql: str, params: dict) -> None:
    print(f"\n-- {title}")
    try:
        rows = conn.execute(text("EXPLAIN (ANALYZE, BUFFERS) " + sql), params).fetchall()
        print("\n".join(r[0] for r in rows))
    except Exception as e:  # noqa: BLE001 - informe: seguir con el resto
        conn.rollback()
        print(f"   (error: {e})")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--no-explain", action="store_true", help="omite los EXPLAIN ANALYZE")
    args = ap.parse_args()

    engine = database.engine
    if engine.dialect.name != "postgresql":
        print("Este informe requiere PostgreSQL.", file=sys.stderr)
        return 1

    with engine.connect() as conn:
        section("Particiones (filas estimadas por reltuples; ejecutar ANALYZE para afinar)")
        for table in TABLES:
            print(f"\n{table}")
            total = 0
            for r in conn.execute(text(PARTITIONS_SQL), {"t": table}):
                total += r.total_bytes
                print(f"  {r.partition:<42} {human(r.total_bytes):>11}  "
                      f"(heap {human(r.heap_bytes)}, idx {human(r.index_bytes)})  ~{r.est_rows:,} filas")
            print(f"  {'TOTAL':<42} {human(total):>11}")

        section("Ritmo de ingesta (traffic_samples, últimas 24 h; cuenta exacta)")
        row = conn.execute(text(
            "SELECT count(*) AS n, count(DISTINCT router_id) AS routers, "
            "count(DISTINCT client_id) AS clients, min(timestamp) AS first, max(timestamp) AS last "
            "FROM traffic_samples WHERE timestamp >= now() - interval '24 hours'"
        )).one()
        print(f"  filas 24 h: {row.n:,}  (~{row.n / 86400:,.1f} filas/s)")
        print(f"  routers con muestras: {row.routers}  clientes con muestras: {row.clients}")
        print(f"  rango: {row.first} -> {row.last}")
        zero = conn.execute(text(
            "SELECT count(*) FROM traffic_samples WHERE timestamp >= now() - interval '1 hour' "
            "AND rx_bytes = 0 AND tx_bytes = 0"
        )).scalar()
        total_1h = conn.execute(text(
            "SELECT count(*) FROM traffic_samples WHERE timestamp >= now() - interval '1 hour'"
        )).scalar()
        print(f"  filas con delta 0 (última hora): {zero:,} de {total_1h:,}")

        section("Crecimiento diario (traffic_samples, últimos 7 días)")
        for r in conn.execute(text(
            "SELECT date_trunc('day', timestamp) AS d, count(*) AS n FROM traffic_samples "
            "WHERE timestamp >= date_trunc('day', now()) - interval '7 days' AND timestamp <= now() GROUP BY 1 ORDER BY 1"
        )):
            print(f"  {r.d:%Y-%m-%d}  {r.n:>14,}")

        section("Equipos activos")
        for label, sql in (
            ("routers activos", "SELECT count(*) FROM routers WHERE active"),
            ("clientes activos", "SELECT count(*) FROM clients WHERE active"),
            ("balanceadores", "SELECT count(*) FROM load_balancers"),
        ):
            try:
                print(f"  {label}: {conn.execute(text(sql)).scalar():,}")
            except Exception as e:  # noqa: BLE001
                conn.rollback()
                print(f"  {label}: (error: {e})")

        if args.no_explain:
            return 0

        pick = conn.execute(text(
            "SELECT client_id, router_id FROM traffic_samples WHERE client_id IS NOT NULL "
            "ORDER BY timestamp DESC LIMIT 1"
        )).first()
        if not pick:
            print("\nSin muestras de clientes: se omiten los EXPLAIN.")
            return 0
        p = {"client": pick.client_id, "router": pick.router_id}

        section("EXPLAIN (ANALYZE, BUFFERS) de las consultas críticas")
        explain(conn, "Gráfica de un cliente, 30 días (agrupada por minuto)",
                "SELECT date_trunc('minute', timestamp) AS t, sum(rx_bytes), sum(tx_bytes) "
                "FROM traffic_samples WHERE client_id = :client "
                "AND timestamp >= now() - interval '30 days' GROUP BY 1 ORDER BY 1", p)
        explain(conn, "Gráfica de un router, 30 días (suma de clientes por marca de tiempo)",
                "SELECT timestamp, sum(rx_bytes), sum(tx_bytes) FROM traffic_samples "
                "WHERE router_id = :router AND timestamp >= now() - interval '30 days' "
                "GROUP BY timestamp ORDER BY timestamp", p)
        explain(conn, "Reporte de consumo del mes en curso, por cliente",
                "SELECT client_id, sum(rx_bytes), sum(tx_bytes) FROM traffic_samples "
                "WHERE client_id IS NOT NULL AND timestamp >= date_trunc('month', now()) "
                "GROUP BY client_id", p)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
