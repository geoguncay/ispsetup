"""
Compara los agregados de tráfico con el crudo (Fase 3 de docs/PLAN_ALMACENAMIENTO_TRAFICO.md).
Solo lectura. Código de salida 0 si coinciden, 1 si hay diferencias o aún no hay rollups.
Debe pasar durante un periodo de prueba ANTES de activar TRAFFIC_ROLLUP_READS.

Uso (desde backend/, con la misma DATABASE_URL que la app):
    python -m scripts.verify_traffic_rollups            # últimos 7 días calculados
    python -m scripts.verify_traffic_rollups --days 30
"""
import argparse
import sys
from datetime import timedelta

from app.core import database
from app.services import traffic_rollups as tr


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--days", type=int, default=7)
    args = ap.parse_args()

    db = database.SessionLocal()
    try:
        wm = tr.get_watermark(db, tr.KEY_1H)
        if wm is None:
            print("Todavía no hay agregados calculados (traffic_rollup_state vacío).", file=sys.stderr)
            return 1
        end = tr.floor_to(wm, 3600)
        start = end - timedelta(days=args.days)
        result = tr.verify_rollups(db, start, end)
        print(f"Ventana: {result['window'][0]} -> {result['window'][1]}")
        print(f"Bytes en crudo:        {result['raw_total']:,}")
        for label in ("5m", "1h"):
            bad = result[label]["mismatched_clients"]
            print(f"Rollup {label}: {result[label]['rollup_total']:,} bytes, clientes con diferencia: {len(bad)}")
            for client_id, (raw, rolled) in list(bad.items())[:10]:
                print(f"   {client_id}: crudo={raw:,} rollup={rolled:,}")
        for label in ("5m", "1h"):
            print(f"Rollup de router {label} coincide: {result[f'router_{label}_matches']}")
        if "1d" in result:
            bad = result["1d"]["mismatched_clients"]
            print(f"Rollup 1d ({result['1d']['window'][0]} -> {result['1d']['window'][1]}): "
                  f"{result['1d']['rollup_total']:,} bytes, clientes con diferencia: {len(bad)}")
            for client_id, (raw, rolled) in list(bad.items())[:10]:
                print(f"   {client_id}: crudo={raw:,} rollup={rolled:,}")
        else:
            print("Rollup 1d: sin días completos en la ventana (no verificado).")
        print("RESULTADO:", "OK" if result["ok"] else "HAY DIFERENCIAS")
        return 0 if result["ok"] else 1
    finally:
        db.close()


if __name__ == "__main__":
    raise SystemExit(main())
