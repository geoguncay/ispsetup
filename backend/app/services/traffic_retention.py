"""
Retención del tráfico almacenado. Fase 1b de docs/PLAN_ALMACENAMIENTO_TRAFICO.md.

- Crudo (`traffic_samples`, `router_poll_ticks`): se eliminan particiones mensuales completas
  (DROP TABLE: instantáneo, sin bloat), nunca con DELETE.
- Agregados: DELETE por ventanas de un día (acota cada transacción).

Protecciones para no perder datos de forma irreversible. Una partición solo se elimina si:
  1. TRAFFIC_RAW_RETENTION_DAYS > 0 (por defecto está en 0 = nunca),
  2. TRAFFIC_ROLLUP_READS está activo (los lectores ya usan los agregados),
  3. los agregados de 5 min y 1 h ya cubren todo el mes (marcas de agua >= fin del mes),
  4. su fin es anterior a hoy - N días, y no es el mes en curso ni uno futuro.
"""
import logging
import re
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone

from sqlalchemy import delete, func, select, text
from sqlalchemy.orm import Session

from app.core.config import settings
from app.models.traffic_rollup import RES_1D, RES_1H, RES_5M, TrafficClientRollup, TrafficRouterRollup
from app.services import traffic_rollups as tr
from app.services.partitions import TICKS_TABLE, TRAFFIC_TABLE

logger = logging.getLogger(__name__)

RAW_TABLES = (TRAFFIC_TABLE, TICKS_TABLE)
# Menos que esto no tiene sentido (los rollups tardan ~1 h en cerrar y hay muestras tardías).
MIN_RAW_RETENTION_DAYS = 7
LOCK_TIMEOUT = "5s"

_PARTITION_RE = re.compile(r"^(?P<table>[a-z_]+)_y(?P<year>\d{4})m(?P<month>\d{2})$")


@dataclass
class RetentionReport:
    dropped_partitions: list[str] = field(default_factory=list)
    skipped: dict[str, str] = field(default_factory=dict)       # partición -> motivo
    deleted_rollup_rows: dict[str, int] = field(default_factory=dict)
    notes: list[str] = field(default_factory=list)


def partition_end(name: str, table: str) -> datetime | None:
    """Primer instante posterior a la partición mensual `name` (UTC), o None si no es de `table`."""
    m = _PARTITION_RE.match(name)
    if not m or m.group("table") != table:
        return None
    year, month = int(m.group("year")), int(m.group("month"))
    year, month = (year + 1, 1) if month == 12 else (year, month + 1)
    return datetime(year, month, 1, tzinfo=timezone.utc)


def raw_retention_days() -> int:
    days = settings.TRAFFIC_RAW_RETENTION_DAYS
    if days <= 0:
        return 0
    return max(days, MIN_RAW_RETENTION_DAYS)


def raw_horizon(now: datetime) -> datetime | None:
    """
    Instante desde el cual el crudo sigue existiendo (inicio del mes más antiguo que se
    conserva), o None si la purga del crudo está desactivada. Antes de él solo hay agregados.
    """
    days = raw_retention_days()
    if not days or not settings.TRAFFIC_ROLLUP_READS:
        return None
    cutoff = tr.aware(now) - timedelta(days=days)
    return datetime(cutoff.year, cutoff.month, 1, tzinfo=timezone.utc)


def expired_partitions(names: list[str], table: str, now: datetime, days: int,
                       wm_5m: datetime | None, wm_1h: datetime | None) -> tuple[list[str], dict[str, str]]:
    """(a eliminar, {omitida: motivo}) entre las particiones `names` de `table`. Función pura."""
    now = tr.aware(now)
    cutoff = now - timedelta(days=days)
    drop, skipped = [], {}
    for name in sorted(names):
        end = partition_end(name, table)
        if end is None:
            continue
        if end > cutoff:
            continue  # todavía dentro de la retención (o es el mes en curso / futuro)
        if wm_5m is None or wm_1h is None or wm_5m < end or wm_1h < end:
            skipped[name] = "los agregados todavía no cubren todo el mes"
            continue
        drop.append(name)
    return drop, skipped


def _list_partitions(db: Session, table: str) -> list[str]:
    return list(db.execute(text(
        "SELECT c.relname FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid "
        "JOIN pg_class p ON p.oid = i.inhparent WHERE p.relname = :t"
    ), {"t": table}).scalars().all())


def purge_raw_partitions(db: Session, now: datetime, report: RetentionReport) -> None:
    days = raw_retention_days()
    if not days:
        return
    if not settings.TRAFFIC_ROLLUP_READS:
        report.notes.append("Purga del crudo omitida: TRAFFIC_ROLLUP_READS está desactivado.")
        return
    if db.bind.dialect.name != "postgresql":
        return
    wm_5m, wm_1h = tr.get_watermark(db, tr.KEY_5M), tr.get_watermark(db, tr.KEY_1H)
    for table in RAW_TABLES:
        drop, skipped = expired_partitions(_list_partitions(db, table), table, now, days, wm_5m, wm_1h)
        report.skipped.update(skipped)
        for name in drop:
            try:
                # No esperar mucho el lock: bloquearía la ingesta. Si falla, se reintenta mañana.
                db.execute(text(f"SET LOCAL lock_timeout = '{LOCK_TIMEOUT}'"))
                db.execute(text(f"DROP TABLE IF EXISTS {name}"))
                db.commit()
                report.dropped_partitions.append(name)
                logger.info("Partición de tráfico eliminada por retención: %s", name)
            except Exception as exc:
                db.rollback()
                report.skipped[name] = f"no se pudo eliminar: {exc.__class__.__name__}"
                logger.warning("No se pudo eliminar la partición %s: %s", name, exc)


def _delete_buckets_before(db: Session, model, resolution: int, cutoff: datetime) -> int:
    """Borra buckets anteriores a `cutoff` en ventanas de un día (transacciones pequeñas)."""
    bucket = model.bucket
    oldest = db.scalar(select(func.min(bucket)).where(model.resolution == resolution))
    if oldest is None:
        return 0
    start = tr.floor_to(tr.aware(oldest), 86400)
    total = 0
    while start < cutoff:
        stop = min(start + timedelta(days=1), cutoff)
        result = db.execute(delete(model).where(model.resolution == resolution, bucket >= start, bucket < stop))
        db.commit()
        total += result.rowcount or 0
        start = stop
    return total


def purge_rollups(db: Session, now: datetime, report: RetentionReport) -> None:
    now = tr.aware(now)
    wm_1d = tr.get_watermark(db, tr.KEY_1D)
    for resolution, days, label in (
        (RES_5M, settings.TRAFFIC_ROLLUP_5M_RETENTION_DAYS, "5m"),
        (RES_1H, settings.TRAFFIC_ROLLUP_1H_RETENTION_DAYS, "1h"),
        (RES_1D, settings.TRAFFIC_ROLLUP_1D_RETENTION_DAYS, "1d"),
    ):
        if days <= 0:
            continue
        cutoff = tr.floor_to(now - timedelta(days=days), 86400)
        if resolution == RES_1H:
            # Lo que se borra de 1 h debe seguir existiendo como diario: si el diario no llegó
            # hasta ahí (o no se ha calculado), se conserva.
            if wm_1d is None:
                report.notes.append("Purga de 1 h omitida: aún no hay agregados diarios.")
                continue
            cutoff = min(cutoff, wm_1d)
        count = _delete_buckets_before(db, TrafficClientRollup, resolution, cutoff)
        count += _delete_buckets_before(db, TrafficRouterRollup, resolution, cutoff)
        report.deleted_rollup_rows[label] = count


def run_retention(db: Session, now: datetime | None = None) -> RetentionReport:
    now = tr.aware(now) or datetime.now(timezone.utc)
    report = RetentionReport()
    purge_raw_partitions(db, now, report)
    purge_rollups(db, now, report)
    return report
