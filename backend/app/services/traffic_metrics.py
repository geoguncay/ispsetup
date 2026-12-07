"""
Métricas del almacenamiento de tráfico (Fase 5 de docs/PLAN_ALMACENAMIENTO_TRAFICO.md).

Dos mitades, ambas pensadas para no afectar a la ingesta:
  - Escritura: los procesos que insertan (`poll_traffic`, colector NetFlow) acumulan contadores
    en un hash de Redis (`metrics:traffic:{fuente}`), compartido entre procesos como el resto de
    métricas de `app/core/metrics.py`. Es "mejor esfuerzo": un fallo de Redis nunca interrumpe
    un volcado.
  - Lectura: `snapshot_db` consulta la base (marca de agua de los rollups, particiones) y el
    colector de Prometheus la cachea unos segundos para que un scrape frecuente no la golpee.
"""
import logging
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone

from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.config import settings
from app.services import traffic_retention as retention
from app.services import traffic_rollups as tr
from app.services.partitions import PARTITIONED_TABLES, _add_months, partition_name

logger = logging.getLogger(__name__)

SOURCE_POLL = "poll"
SOURCE_NETFLOW = "netflow"
KEY = "metrics:traffic:{source}"
# Campos del hash (todos enteros salvo `last_ts`, que es epoch en segundos).
FIELDS = ("rows", "ticks", "failed_ticks", "flushes", "flush_ms")


def _increments(rows: int, ticks: int, failed_ticks: int, duration_s: float | None) -> dict[str, int]:
    return {
        "rows": rows, "ticks": ticks, "failed_ticks": failed_ticks, "flushes": 1,
        "flush_ms": int(round((duration_s or 0) * 1000)),
    }


def record_ingest(client, source: str, *, rows: int, ticks: int = 0, failed_ticks: int = 0,
                  duration_s: float | None = None) -> None:
    """Suma un volcado a los contadores (cliente Redis síncrono). Nunca lanza."""
    try:
        key = KEY.format(source=source)
        pipe = client.pipeline()
        for name, value in _increments(rows, ticks, failed_ticks, duration_s).items():
            pipe.hincrby(key, name, value)
        pipe.hset(key, "last_ts", int(time.time()))
        pipe.execute()
    except Exception:
        logger.debug("No se pudieron registrar las métricas de ingesta (%s)", source, exc_info=True)


async def arecord_ingest(client, source: str, *, rows: int, ticks: int = 0, failed_ticks: int = 0,
                         duration_s: float | None = None) -> None:
    """Igual que `record_ingest` con un cliente Redis asíncrono (colector NetFlow)."""
    try:
        key = KEY.format(source=source)
        pipe = client.pipeline()
        for name, value in _increments(rows, ticks, failed_ticks, duration_s).items():
            pipe.hincrby(key, name, value)
        pipe.hset(key, "last_ts", int(time.time()))
        await pipe.execute()
    except Exception:
        logger.debug("No se pudieron registrar las métricas de ingesta (%s)", source, exc_info=True)


def read_ingest(client, source: str) -> dict[str, float]:
    """Contadores acumulados de la fuente ({} si todavía no hay)."""
    raw = client.hgetall(KEY.format(source=source)) or {}
    return {k: float(v) for k, v in raw.items()}


@dataclass
class DbSnapshot:
    """Estado de la base relevante para alertas. Los campos ausentes (None) no se publican."""
    rollup_lag_seconds: dict[str, float] = field(default_factory=dict)       # resolución -> retraso
    partition_count: dict[str, int] = field(default_factory=dict)            # tabla -> nº de particiones
    partition_bytes: dict[str, int] = field(default_factory=dict)            # tabla -> bytes del mes actual
    next_month_present: dict[str, bool] = field(default_factory=dict)        # tabla -> existe el mes siguiente
    expired_pending: dict[str, int] = field(default_factory=dict)            # tabla -> particiones por purgar


def snapshot_db(db: Session, now: datetime | None = None) -> DbSnapshot:
    now = tr.aware(now) or datetime.now(timezone.utc)
    snap = DbSnapshot()
    for label, key in (("5m", tr.KEY_5M), ("1h", tr.KEY_1H), ("1d", tr.KEY_1D)):
        wm = tr.get_watermark(db, key)
        if wm is not None:
            snap.rollup_lag_seconds[label] = max(0.0, (now - wm).total_seconds())

    if db.bind.dialect.name != "postgresql":
        return snap
    wm_5m, wm_1h = tr.get_watermark(db, tr.KEY_5M), tr.get_watermark(db, tr.KEY_1H)
    days = retention.raw_retention_days()
    nxt_year, nxt_month = _add_months(now.year, now.month, 1)
    for table in PARTITIONED_TABLES:
        names = retention._list_partitions(db, table)
        snap.partition_count[table] = len(names)
        snap.next_month_present[table] = partition_name(table, nxt_year, nxt_month) in names
        current = partition_name(table, now.year, now.month)
        if current in names:
            snap.partition_bytes[table] = int(db.scalar(text("SELECT pg_total_relation_size(:n)"), {"n": current}) or 0)
        if days and settings.TRAFFIC_ROLLUP_READS and table in retention.RAW_TABLES:
            drop, _ = retention.expired_partitions(names, table, now, days, wm_5m, wm_1h)
            snap.expired_pending[table] = len(drop)
    return snap
