"""
Agregados (rollups) de tráfico: cálculo incremental y lectura. Fase 3 de
docs/PLAN_ALMACENAMIENTO_TRAFICO.md.

Cálculo (`run_rollup`, tarea Celery cada 5 min):
  crudo (traffic_samples + router_poll_ticks) -> 5 min -> 1 h.
Cada nivel avanza con una marca de agua (`traffic_rollup_state`) y es idempotente
(INSERT ... ON CONFLICT DO UPDATE), de modo que se puede repetir o recalcular un tramo sin
duplicar nada. Los buckets recientes se recalculan en cada pasada (solapamiento) por si
llegaron muestras tardías.

Lectura: los lectores combinan los buckets ya calculados (anteriores a la marca de agua) con
los del crudo posterior a ella, calculados al vuelo con la misma consulta, así el resultado no
queda desfasado el retraso del rollup.

Funciona en PostgreSQL y SQLite (las pruebas). El bucket se calcula con aritmética de epoch,
no con date_bin, para que sea la misma expresión en ambos motores.
"""
import logging
import time
import uuid
from collections.abc import Collection
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta

from sqlalchemy import Integer, and_, case, cast, func, literal, or_, select
from sqlalchemy.dialects import postgresql, sqlite
from sqlalchemy.orm import Session

from app.core.config import settings
from app.models.router_poll_tick import RouterPollTick
from app.models.static_ip import StaticIP
from app.models.traffic_rollup import (
    RES_1D,
    RES_1H,
    RES_5M,
    TrafficClientRollup,
    TrafficRollupState,
    TrafficRouterRollup,
)
from app.models.traffic_sample import TrafficSample

logger = logging.getLogger(__name__)

# Un bucket se considera cerrado cuando pasó este margen desde su fin (muestras tardías).
LATE_SECONDS = 60
# Cuánto se recalcula hacia atrás en cada pasada.
OVERLAP_5M = timedelta(minutes=10)
OVERLAP_1H = timedelta(hours=1)
# Ventana máxima por sentencia (acota el trabajo de cada commit en un backfill grande).
CHUNK_5M = timedelta(hours=6)
CHUNK_1H = timedelta(days=2)
OVERLAP_1D = timedelta(days=1)
CHUNK_1D = timedelta(days=60)

KEY_5M = "5m"
KEY_1H = "1h"
KEY_1D = "1d"

TS = TrafficSample
CR = TrafficClientRollup.__table__.c
RR = TrafficRouterRollup.__table__.c

CLIENT_COLS = ["resolution", "bucket", "client_id", "rx_bytes", "tx_bytes", "rx_rate_sum", "tx_rate_sum",
               "rx_rate_max", "tx_rate_max", "samples"]
CLIENT_PK = ["resolution", "bucket", "client_id"]
ROUTER_DATA_COLS = ["resolution", "bucket", "router_id", "rx_bytes", "tx_bytes", "rx_rate_sum", "tx_rate_sum",
                    "rx_rate_max", "tx_rate_max", "ticks_with_data"]
ROUTER_TICK_COLS = ["resolution", "bucket", "router_id", "ticks_ok"]
ROUTER_PK = ["resolution", "bucket", "router_id"]


# ── utilidades de tiempo ─────────────────────────────────────────────────────

def aware(dt: datetime | None) -> datetime | None:
    return dt if dt is None or dt.tzinfo else dt.replace(tzinfo=UTC)


def day_offset_seconds() -> int:
    """
    Desfase del día de los agregados diarios respecto a UTC (hora local = UTC + desfase), en
    horas completas para que cada día se componga de buckets de 1 h. Ecuador: -300 min.
    Cambiarlo exige recalcular los agregados diarios (borrar resolution = 86400 y la marca '1d').
    """
    return (settings.TRAFFIC_ROLLUP_DAY_OFFSET_MINUTES // 60) * 3600


def _offset_for(seconds: int) -> int:
    return day_offset_seconds() if seconds == RES_1D else 0


def floor_to(dt: datetime, seconds: int) -> datetime:
    """Inicio del intervalo de `seconds` que contiene `dt` (el diario sigue el desfase local)."""
    offset = _offset_for(seconds)
    epoch = int(aware(dt).timestamp()) + offset
    return datetime.fromtimestamp(epoch - epoch % seconds - offset, tz=UTC)


def bucket_expr(db: Session, column, seconds: int):
    """Inicio (UTC) del intervalo de `seconds` que contiene `column`; mismo resultado en PG y SQLite."""
    offset = _offset_for(seconds)
    if db.bind.dialect.name == "sqlite":
        epoch = cast(func.strftime("%s", column), Integer) + offset
        # Mismo formato que guarda SQLAlchemy ('... HH:MM:SS.ffffff'): las comparaciones en SQLite
        # son de texto y '00:00:00' < '00:00:00.000000' haría fallar los límites inclusivos.
        return func.datetime(epoch - epoch % seconds - offset, "unixepoch").op("||")(literal(".000000"))
    epoch = func.extract("epoch", column) + offset
    return func.to_timestamp(func.floor(epoch / seconds) * seconds - offset)


def _upsert(db: Session, model, select_stmt, columns: list[str], pk: list[str], update: list[str]) -> None:
    dialect_insert = sqlite.insert if db.bind.dialect.name == "sqlite" else postgresql.insert
    stmt = dialect_insert(model.__table__).from_select(columns, select_stmt)
    stmt = stmt.on_conflict_do_update(index_elements=pk, set_={c: stmt.excluded[c] for c in update})
    db.execute(stmt)


# ── consultas de agregación (las usan el cálculo y los lectores) ─────────────

def client_raw_select(db: Session, seconds: int, a: datetime, b: datetime):
    """Filas de cliente por bucket, calculadas desde el crudo en [a, b). Columnas = CLIENT_COLS."""
    bucket = bucket_expr(db, TS.timestamp, seconds)
    return (
        select(
            literal(seconds).label("resolution"), bucket.label("bucket"), TS.client_id,
            func.sum(TS.rx_delta_bytes), func.sum(TS.tx_delta_bytes),
            func.sum(TS.rx_rate), func.sum(TS.tx_rate), func.max(TS.rx_rate), func.max(TS.tx_rate),
            func.count(),
        )
        .where(TS.client_id.is_not(None), TS.timestamp >= a, TS.timestamp < b)
        .group_by(bucket, TS.client_id)
    )


def client_from_5m_select(db: Session, seconds: int, a: datetime, b: datetime, source: int = RES_5M):
    """Reagrupa buckets de `source` (5 min por omisión) en `seconds` (más gruesos). Columnas = CLIENT_COLS."""
    bucket = bucket_expr(db, CR.bucket, seconds)
    return (
        select(
            literal(seconds).label("resolution"), bucket.label("bucket"), CR.client_id,
            func.sum(CR.rx_bytes), func.sum(CR.tx_bytes), func.sum(CR.rx_rate_sum), func.sum(CR.tx_rate_sum),
            func.max(CR.rx_rate_max), func.max(CR.tx_rate_max), func.sum(CR.samples),
        )
        .where(CR.resolution == source, CR.bucket >= a, CR.bucket < b)
        .group_by(bucket, CR.client_id)
    )


def router_raw_data_select(db: Session, seconds: int, a: datetime, b: datetime,
                           router_id: uuid.UUID | None = None):
    """Suma del tráfico de clientes/equipos por router y bucket desde el crudo."""
    per_tick_q = (
        select(
            TS.router_id.label("router_id"), TS.timestamp.label("ts"),
            func.sum(TS.rx_delta_bytes).label("rxb"), func.sum(TS.tx_delta_bytes).label("txb"),
            func.sum(TS.rx_rate).label("rxr"), func.sum(TS.tx_rate).label("txr"),
        )
        .where(
            or_(TS.client_id.is_not(None), TS.ip_address.is_not(None)),
            TS.interface_name.is_(None), TS.timestamp >= a, TS.timestamp < b,
        )
        .group_by(TS.router_id, TS.timestamp)
    )
    if router_id is not None:
        per_tick_q = per_tick_q.where(TS.router_id == router_id)
    per_tick = per_tick_q.subquery()
    bucket = bucket_expr(db, per_tick.c.ts, seconds)
    return (
        select(
            literal(seconds).label("resolution"), bucket.label("bucket"), per_tick.c.router_id,
            func.sum(per_tick.c.rxb), func.sum(per_tick.c.txb), func.sum(per_tick.c.rxr), func.sum(per_tick.c.txr),
            func.max(per_tick.c.rxr), func.max(per_tick.c.txr), func.count(),
        )
        .group_by(bucket, per_tick.c.router_id)
    )


def router_raw_ticks_select(db: Session, seconds: int, a: datetime, b: datetime,
                            router_id: uuid.UUID | None = None):
    """Ticks con cobertura por router y bucket. Columnas = ROUTER_TICK_COLS."""
    bucket = bucket_expr(db, RouterPollTick.timestamp, seconds)
    covered = case((and_(RouterPollTick.ok.is_(True), RouterPollTick.flow_ok.is_not(False)), 1), else_=0)
    stmt = (
        select(literal(seconds).label("resolution"), bucket.label("bucket"), RouterPollTick.router_id, func.sum(covered))
        .where(RouterPollTick.timestamp >= a, RouterPollTick.timestamp < b)
        .group_by(bucket, RouterPollTick.router_id)
    )
    if router_id is not None:
        stmt = stmt.where(RouterPollTick.router_id == router_id)
    return stmt


def router_from_5m_select(db: Session, seconds: int, a: datetime, b: datetime, source: int = RES_5M):
    """Reagrupa los buckets de router de `source` (5 min por omisión). Columnas = ROUTER_DATA_COLS + ticks_ok."""
    bucket = bucket_expr(db, RR.bucket, seconds)
    return (
        select(
            literal(seconds).label("resolution"), bucket.label("bucket"), RR.router_id,
            func.sum(RR.rx_bytes), func.sum(RR.tx_bytes), func.sum(RR.rx_rate_sum), func.sum(RR.tx_rate_sum),
            func.max(RR.rx_rate_max), func.max(RR.tx_rate_max), func.sum(RR.ticks_with_data), func.sum(RR.ticks_ok),
        )
        .where(RR.resolution == source, RR.bucket >= a, RR.bucket < b)
        .group_by(bucket, RR.router_id)
    )


# ── marca de agua ─────────────────────────────────────────────────────────────

def get_watermark(db: Session, key: str) -> datetime | None:
    row = db.get(TrafficRollupState, key)
    return aware(row.watermark) if row else None


def set_watermark(db: Session, key: str, value: datetime) -> None:
    row = db.get(TrafficRollupState, key)
    if row is None:
        db.add(TrafficRollupState(key=key, watermark=value))
    else:
        row.watermark = value


# ── cálculo ───────────────────────────────────────────────────────────────────

def _rollup_5m_window(db: Session, a: datetime, b: datetime) -> None:
    _upsert(db, TrafficClientRollup, client_raw_select(db, RES_5M, a, b), CLIENT_COLS, CLIENT_PK, CLIENT_COLS[3:])
    _upsert(db, TrafficRouterRollup, router_raw_data_select(db, RES_5M, a, b), ROUTER_DATA_COLS, ROUTER_PK,
            ROUTER_DATA_COLS[3:])
    # Los ticks van aparte: un router inactivo tiene ticks pero ninguna fila de cliente.
    _upsert(db, TrafficRouterRollup, router_raw_ticks_select(db, RES_5M, a, b), ROUTER_TICK_COLS, ROUTER_PK,
            ["ticks_ok"])


def _rollup_1h_window(db: Session, a: datetime, b: datetime) -> None:
    _upsert(db, TrafficClientRollup, client_from_5m_select(db, RES_1H, a, b), CLIENT_COLS, CLIENT_PK, CLIENT_COLS[3:])
    _upsert(db, TrafficRouterRollup, router_from_5m_select(db, RES_1H, a, b), ROUTER_DATA_COLS + ["ticks_ok"],
            ROUTER_PK, ROUTER_DATA_COLS[3:] + ["ticks_ok"])


def _rollup_1d_window(db: Session, a: datetime, b: datetime) -> None:
    _upsert(db, TrafficClientRollup, client_from_5m_select(db, RES_1D, a, b, RES_1H), CLIENT_COLS, CLIENT_PK,
            CLIENT_COLS[3:])
    _upsert(db, TrafficRouterRollup, router_from_5m_select(db, RES_1D, a, b, RES_1H), ROUTER_DATA_COLS + ["ticks_ok"],
            ROUTER_PK, ROUTER_DATA_COLS[3:] + ["ticks_ok"])


@dataclass
class RollupReport:
    windows_5m: int = 0
    windows_1h: int = 0
    windows_1d: int = 0
    watermark_5m: datetime | None = None
    watermark_1h: datetime | None = None
    watermark_1d: datetime | None = None
    timed_out: bool = False
    notes: list[str] = field(default_factory=list)


def _first_data_time(db: Session) -> datetime | None:
    candidates = [
        aware(db.scalar(select(func.min(TS.timestamp)).where(TS.client_id.is_not(None)))),
        aware(db.scalar(select(func.min(RouterPollTick.timestamp)))),
    ]
    candidates = [c for c in candidates if c is not None]
    return min(candidates) if candidates else None


def run_rollup(db: Session, now: datetime | None = None, budget_seconds: float | None = None) -> RollupReport:
    """
    Calcula los buckets cerrados que falten (5 min y luego 1 h). Se puede interrumpir en
    cualquier momento (`budget_seconds`): cada ventana confirma su marca de agua y la
    siguiente pasada continúa donde quedó.
    """
    now = aware(now) or datetime.now(UTC)
    deadline = time.monotonic() + budget_seconds if budget_seconds else None
    report = RollupReport()

    end_5m = floor_to(now - timedelta(seconds=LATE_SECONDS), RES_5M)
    wm_5m = get_watermark(db, KEY_5M)
    if wm_5m is None:
        first = _first_data_time(db)
        if first is None:
            return report
        start = floor_to(first, RES_5M)
    else:
        start = wm_5m - OVERLAP_5M

    while start < end_5m:
        if deadline and time.monotonic() > deadline:
            report.timed_out = True
            break
        stop = min(start + CHUNK_5M, end_5m)
        _rollup_5m_window(db, start, stop)
        set_watermark(db, KEY_5M, stop)
        db.commit()
        report.windows_5m += 1
        start = stop
    report.watermark_5m = get_watermark(db, KEY_5M)
    if report.watermark_5m is None:
        return report

    # 1 h: solo horas completas cuyos 5 min ya estén calculados.
    end_1h = floor_to(report.watermark_5m, RES_1H)
    wm_1h = get_watermark(db, KEY_1H)
    start_1h = floor_to(_first_data_time(db) or end_1h, RES_1H) if wm_1h is None else wm_1h - OVERLAP_1H
    start_1h = floor_to(start_1h, RES_1H)
    while start_1h < end_1h and not report.timed_out:
        if deadline and time.monotonic() > deadline:
            report.timed_out = True
            break
        stop = min(start_1h + CHUNK_1H, end_1h)
        _rollup_1h_window(db, start_1h, stop)
        set_watermark(db, KEY_1H, stop)
        db.commit()
        report.windows_1h += 1
        start_1h = stop
    report.watermark_1h = get_watermark(db, KEY_1H)
    if report.watermark_1h is None or report.timed_out:
        return report

    # 1 d: solo días completos (en la hora local configurada) cuyas horas ya estén calculadas.
    end_1d = floor_to(report.watermark_1h, RES_1D)
    wm_1d = get_watermark(db, KEY_1D)
    start_1d = floor_to(_first_data_time(db) or end_1d, RES_1D) if wm_1d is None else floor_to(wm_1d - OVERLAP_1D, RES_1D)
    while start_1d < end_1d:
        if deadline and time.monotonic() > deadline:
            report.timed_out = True
            break
        stop = min(start_1d + CHUNK_1D, end_1d)
        _rollup_1d_window(db, start_1d, stop)
        set_watermark(db, KEY_1D, stop)
        db.commit()
        report.windows_1d += 1
        start_1d = stop
    report.watermark_1d = get_watermark(db, KEY_1D)
    return report


# ── verificación contra el crudo ──────────────────────────────────────────────

def verify_rollups(db: Session, a: datetime, b: datetime) -> dict:
    """
    Compara las sumas de bytes del rollup con las del crudo en [a, b) (alineado a 1 h). Debe
    dar cero diferencias antes de activar la lectura desde rollups.
    """
    a, b = floor_to(a, RES_1H), floor_to(b, RES_1H)
    raw = dict(db.execute(
        select(TS.client_id, func.sum(TS.rx_delta_bytes + TS.tx_delta_bytes))
        .where(TS.client_id.is_not(None), TS.timestamp >= a, TS.timestamp < b).group_by(TS.client_id)
    ).all())
    result: dict = {"window": (a, b), "raw_total": int(sum(v or 0 for v in raw.values()))}
    for label, res in (("5m", RES_5M), ("1h", RES_1H)):
        rolled = dict(db.execute(
            select(CR.client_id, func.sum(CR.rx_bytes + CR.tx_bytes))
            .where(CR.resolution == res, CR.bucket >= a, CR.bucket < b).group_by(CR.client_id)
        ).all())
        bad = {c: (int(raw.get(c) or 0), int(rolled.get(c) or 0))
               for c in set(raw) | set(rolled) if int(raw.get(c) or 0) != int(rolled.get(c) or 0)}
        result[label] = {"rollup_total": int(sum(v or 0 for v in rolled.values())), "mismatched_clients": bad}
    router_raw = int(db.scalar(select(func.sum(TS.rx_delta_bytes + TS.tx_delta_bytes))
                               .where(or_(TS.client_id.is_not(None), TS.ip_address.is_not(None)),
                                      TS.interface_name.is_(None), TS.timestamp >= a, TS.timestamp < b)) or 0)
    for label, res in (("5m", RES_5M), ("1h", RES_1H)):
        total = int(db.scalar(select(func.sum(RR.rx_bytes + RR.tx_bytes))
                              .where(RR.resolution == res, RR.bucket >= a, RR.bucket < b)) or 0)
        result[f"router_{label}_total"] = total
        result[f"router_{label}_matches"] = total == router_raw
    result["ok"] = (not result["5m"]["mismatched_clients"] and not result["1h"]["mismatched_clients"]
                    and result["router_5m_matches"] and result["router_1h_matches"])

    # 1 d: solo los días completos que ya cubre su marca de agua dentro de la ventana.
    wm_1d = get_watermark(db, KEY_1D)
    if wm_1d is not None:
        d0, d1 = ceil_to(a, RES_1D), floor_to(min(b, wm_1d), RES_1D)
        if d0 < d1:
            raw_d = dict(db.execute(
                select(TS.client_id, func.sum(TS.rx_delta_bytes + TS.tx_delta_bytes))
                .where(TS.client_id.is_not(None), TS.timestamp >= d0, TS.timestamp < d1).group_by(TS.client_id)
            ).all())
            rolled_d = dict(db.execute(
                select(CR.client_id, func.sum(CR.rx_bytes + CR.tx_bytes))
                .where(CR.resolution == RES_1D, CR.bucket >= d0, CR.bucket < d1).group_by(CR.client_id)
            ).all())
            bad_d = {c: (int(raw_d.get(c) or 0), int(rolled_d.get(c) or 0))
                     for c in set(raw_d) | set(rolled_d) if int(raw_d.get(c) or 0) != int(rolled_d.get(c) or 0)}
            result["1d"] = {"window": (d0, d1), "rollup_total": int(sum(v or 0 for v in rolled_d.values())),
                            "mismatched_clients": bad_d}
            result["ok"] = result["ok"] and not bad_d
    return result


# ── lectura ───────────────────────────────────────────────────────────────────

def rollups_available(db: Session, resolution: int) -> datetime | None:
    """Marca de agua de la resolución, o None si todavía no hay rollup calculado."""
    return get_watermark(db, {RES_5M: KEY_5M, RES_1H: KEY_1H, RES_1D: KEY_1D}[resolution])


def _pending_ip_buckets(
    db: Session, a: datetime, b: datetime, router_id: uuid.UUID | None = None,
) -> dict[datetime, tuple[int, int]]:
    """Buckets crudos de equipos sin asignar aún ausentes de rollups anteriores al cambio."""
    if b <= a:
        return {}
    bucket = bucket_expr(db, TS.timestamp, RES_5M)
    stmt = (
        select(bucket, func.sum(TS.rx_delta_bytes), func.sum(TS.tx_delta_bytes))
        .where(
            TS.client_id.is_(None), TS.ip_address.is_not(None), TS.interface_name.is_(None),
            TS.timestamp >= a, TS.timestamp < b,
        )
        .group_by(bucket)
    )
    if router_id is not None:
        stmt = stmt.where(TS.router_id == router_id)
    return {
        aware(_to_dt(bucket_at)): (int(rx or 0), int(tx or 0))
        for bucket_at, rx, tx in db.execute(stmt).all()
    }


def read_client_series(db: Session, client_id: uuid.UUID, start: datetime, end: datetime,
                       resolution: int) -> list[tuple[datetime, int, int]] | None:
    """
    (bucket, rx_bytes, tx_bytes) del cliente en [start, end): rollup hasta la marca de agua y
    crudo desde ella. None si no hay rollup (el llamador usa el crudo). El primer bucket
    puede incluir bytes anteriores a `start` (se alinea al inicio del intervalo).
    """
    wm = rollups_available(db, resolution)
    if wm is None:
        return None
    # La asignación puede vincular muestras antiguas después de que el rollup calculó
    # esos buckets. En ese caso el crudo es la fuente exacta para este cliente.
    if _has_retroactive_ip_samples(db, start, end, client_ids=[client_id]):
        return None
    a = floor_to(start, resolution)
    rows: dict[datetime, list[int]] = {}
    if a < wm:
        stored = db.execute(
            select(CR.bucket, CR.rx_bytes, CR.tx_bytes)
            .where(CR.client_id == client_id, CR.resolution == resolution, CR.bucket >= a,
                   CR.bucket < min(end, wm))
        ).all()
        for bucket, rx, tx in stored:
            rows[aware(_to_dt(bucket))] = [int(rx or 0), int(tx or 0)]
    tail_from = max(a, wm)
    if tail_from < end:
        tail = db.execute(
            select(bucket_expr(db, TS.timestamp, resolution), func.sum(TS.rx_delta_bytes), func.sum(TS.tx_delta_bytes))
            .where(TS.client_id == client_id, TS.timestamp >= tail_from, TS.timestamp < end)
            .group_by(bucket_expr(db, TS.timestamp, resolution))
        ).all()
        for bucket, rx, tx in tail:
            cur = rows.setdefault(aware(_to_dt(bucket)), [0, 0])
            cur[0] += int(rx or 0)
            cur[1] += int(tx or 0)
    return sorted((b, v[0], v[1]) for b, v in rows.items())


def _has_retroactive_ip_samples(
    db: Session,
    start: datetime,
    end: datetime,
    *,
    client_ids: Collection[uuid.UUID] | None = None,
) -> bool:
    query = db.query(TS.timestamp).join(
        StaticIP,
        and_(TS.client_id == StaticIP.client_id, TS.router_id == StaticIP.router_id, TS.ip_address == StaticIP.ip),
    ).filter(TS.timestamp >= start, TS.timestamp < end, TS.timestamp < StaticIP.updated_at)
    if client_ids is not None:
        if not client_ids:
            return False
        query = query.filter(TS.client_id.in_(client_ids))
    return query.first() is not None


def read_router_series(db: Session, router_id: uuid.UUID, start: datetime, end: datetime,
                       resolution: int) -> list[dict] | None:
    """
    Por bucket: sumas de tasa y denominadores del promedio. Mismas reglas que
    `read_client_series`. Cada elemento: {bucket, rx_rate_sum, tx_rate_sum, ticks_ok, ticks_with_data}.
    """
    wm = rollups_available(db, resolution)
    if wm is None:
        return None
    a = floor_to(start, resolution)
    rows: dict[datetime, dict] = {}

    def slot(bucket) -> dict:
        return rows.setdefault(aware(_to_dt(bucket)),
                               {"rx_rate_sum": 0, "tx_rate_sum": 0, "rx_bytes": 0, "tx_bytes": 0,
                                "ticks_ok": 0, "ticks_with_data": 0})

    if a < wm:
        for bucket, rxs, txs, ok, data, rxb, txb in db.execute(
            select(RR.bucket, RR.rx_rate_sum, RR.tx_rate_sum, RR.ticks_ok, RR.ticks_with_data,
                   RR.rx_bytes, RR.tx_bytes)
            .where(RR.router_id == router_id, RR.resolution == resolution, RR.bucket >= a, RR.bucket < min(end, wm))
        ).all():
            cur = slot(bucket)
            cur["rx_rate_sum"] += int(rxs or 0)
            cur["tx_rate_sum"] += int(txs or 0)
            cur["rx_bytes"] += int(rxb or 0)
            cur["tx_bytes"] += int(txb or 0)
            cur["ticks_ok"] += int(ok or 0)
            cur["ticks_with_data"] += int(data or 0)
    tail_from = max(a, wm)
    if tail_from < end:
        for row in db.execute(router_raw_data_select(db, resolution, tail_from, end, router_id)).all():
            cur = slot(row[1])
            cur["rx_rate_sum"] += int(row[5] or 0)
            cur["tx_rate_sum"] += int(row[6] or 0)
            cur["rx_bytes"] += int(row[3] or 0)
            cur["tx_bytes"] += int(row[4] or 0)
            cur["ticks_with_data"] += int(row[9] or 0)
        for row in db.execute(router_raw_ticks_select(db, resolution, tail_from, end, router_id)).all():
            slot(row[1])["ticks_ok"] += int(row[3] or 0)
    return [{"bucket": b, **v} for b, v in sorted(rows.items())]


def _to_dt(value) -> datetime:
    """Los buckets calculados con func.datetime() (SQLite) llegan como texto."""
    if isinstance(value, str):
        return datetime.fromisoformat(value)
    return value


# ── agrupación para gráficas ──────────────────────────────────────────────────

def bin_start(bucket: datetime, seconds: int) -> datetime:
    """Inicio del grupo de `seconds` (múltiplo de la resolución) que contiene `bucket`."""
    return floor_to(bucket, seconds)


def client_volume_points(series: list[tuple[datetime, int, int]], bin_seconds: int) -> list[tuple[datetime, int, int]]:
    """Reagrupa (bucket, rx, tx) en grupos de `bin_seconds`. El 4 h parte de epoch, igual que date_bin('2000-01-01')."""
    grouped: dict[datetime, list[int]] = {}
    for bucket, rx, tx in series:
        cur = grouped.setdefault(bin_start(bucket, bin_seconds), [0, 0])
        cur[0] += rx
        cur[1] += tx
    return sorted((b, v[0], v[1]) for b, v in grouped.items())


def router_volume_points(series: list[dict], bin_seconds: int) -> list[tuple[datetime, float, float]]:
    """Tasa media del router por grupo calculada desde el volumen: bytes del grupo * 8 / segundos."""
    grouped: dict[datetime, list[int]] = {}
    for point in series:
        cur = grouped.setdefault(bin_start(point["bucket"], bin_seconds), [0, 0])
        cur[0] += point["rx_bytes"]
        cur[1] += point["tx_bytes"]
    return [(b, rx * 8 / bin_seconds, tx * 8 / bin_seconds) for b, (rx, tx) in sorted(grouped.items())]


def router_rate_points(series: list[dict], bin_seconds: int) -> list[tuple[datetime, float, float]]:
    """
    Tasa promedio del router por grupo: suma de tasas / ticks. El denominador son los ticks con
    cobertura del latido; antes de que existiera, los ticks con filas de clientes.
    """
    grouped: dict[datetime, list[int]] = {}
    for point in series:
        cur = grouped.setdefault(bin_start(point["bucket"], bin_seconds), [0, 0, 0, 0])
        cur[0] += point["rx_rate_sum"]
        cur[1] += point["tx_rate_sum"]
        cur[2] += point["ticks_ok"]
        cur[3] += point["ticks_with_data"]
    out = []
    for b, (rx, tx, ok, data) in sorted(grouped.items()):
        denom = ok or data
        out.append((b, rx / denom if denom else 0.0, tx / denom if denom else 0.0))
    return out


# ── totales exactos por rango (reportes) ──────────────────────────────────────

def ceil_to(dt: datetime, seconds: int) -> datetime:
    f = floor_to(dt, seconds)
    return f if f == aware(dt) else f + timedelta(seconds=seconds)


def segments(a: datetime, b: datetime, wm_1h: datetime | None, wm_5m: datetime | None,
             wm_1d: datetime | None = None) -> list[tuple[int, datetime, datetime]]:
    """
    Parte [a, b] en tramos (resolución, x, y), con 0 = crudo, de modo que ningún dato se cuente
    dos veces ni quede fuera: días completos desde el rollup diario (si `wm_1d`), horas completas
    desde el de 1 h, 5 min completos desde el de 5 min y solo los bordes (y lo posterior a la
    marca de agua) desde el crudo. Todos son [x, y) salvo el último tramo crudo, que incluye `b`;
    por eso un tramo crudo puede ser x == y.
    """
    a, b = aware(a), aware(b)
    out: list[tuple[int, datetime, datetime]] = []

    def carve(x: datetime, y: datetime) -> None:
        # [x, y) por rollup de 5 min dentro de lo calculado, bordes por crudo.
        if wm_5m is not None:
            m0, m1 = ceil_to(x, RES_5M), floor_to(min(y, wm_5m), RES_5M)
            if m0 < m1:
                if x < m0:
                    out.append((0, x, m0))
                out.append((RES_5M, m0, m1))
                out.append((0, m1, y))
                return
        out.append((0, x, y))

    def hourly(x: datetime, y: datetime) -> None:
        if wm_1h is not None:
            h0, h1 = ceil_to(x, RES_1H), floor_to(min(y, wm_1h), RES_1H)
            if h0 < h1:
                if x < h0:
                    carve(x, h0)
                out.append((RES_1H, h0, h1))
                carve(h1, y)
                return
        carve(x, y)

    if wm_1d is not None:
        d0, d1 = ceil_to(a, RES_1D), floor_to(min(b, wm_1d), RES_1D)
        if d0 < d1:
            if a < d0:
                hourly(a, d0)
            out.append((RES_1D, d0, d1))
            hourly(d1, b)
            return out
    hourly(a, b)
    return out


def totals_by_client(db: Session, a: datetime, b: datetime,
                     client_ids: Collection[uuid.UUID] | None = None) -> dict[uuid.UUID, int] | None:
    """
    Bytes (rx + tx) por cliente en [a, b], exactos. None si todavía no hay rollup.
    `client_ids` limita el cálculo a esos clientes (p. ej. los de un router).
    """
    wm_1h, wm_5m, wm_1d = get_watermark(db, KEY_1H), get_watermark(db, KEY_5M), get_watermark(db, KEY_1D)
    if wm_5m is None:
        return None
    if _has_retroactive_ip_samples(db, a, b, client_ids=client_ids):
        return None
    totals: dict[uuid.UUID, int] = {}
    parts = segments(a, b, wm_1h, wm_5m, wm_1d)
    for index, (res, x, y) in enumerate(parts):
        last_raw = res == 0 and index == len(parts) - 1
        if res == 0:
            upper = TS.timestamp <= y if last_raw else TS.timestamp < y
            stmt = (select(TS.client_id, func.sum(TS.rx_delta_bytes + TS.tx_delta_bytes))
                    .where(TS.client_id.is_not(None), TS.timestamp >= x, upper).group_by(TS.client_id))
            if client_ids is not None:
                stmt = stmt.where(TS.client_id.in_(client_ids))
        else:
            stmt = (select(CR.client_id, func.sum(CR.rx_bytes + CR.tx_bytes))
                    .where(CR.resolution == res, CR.bucket >= x, CR.bucket < y).group_by(CR.client_id))
            if client_ids is not None:
                stmt = stmt.where(CR.client_id.in_(client_ids))
        for client_id, total in db.execute(stmt).all():
            key = client_id if isinstance(client_id, uuid.UUID) else uuid.UUID(str(client_id))
            totals[key] = totals.get(key, 0) + int(total or 0)
    return totals


def bucket_totals(db: Session, a: datetime, b: datetime,
                  router_id: uuid.UUID | None = None) -> list[tuple[datetime, int]] | None:
    """
    (inicio del bucket, bytes rx + tx) en [a, b], exactos, a la resolución más fina disponible
    (5 min del crudo o del rollup, 1 h para lo antiguo). `router_id` limita a un router.
    None si todavía no hay rollup.
    """
    wm_1h, wm_5m = get_watermark(db, KEY_1H), get_watermark(db, KEY_5M)
    if wm_5m is None:
        return None
    out: list[tuple[datetime, int]] = []
    parts = segments(a, b, wm_1h, wm_5m)
    for index, (res, x, y) in enumerate(parts):
        last_raw = res == 0 and index == len(parts) - 1
        if res == 0:
            bucket = bucket_expr(db, TS.timestamp, RES_5M)
            upper = TS.timestamp <= y if last_raw else TS.timestamp < y
            stmt = (select(bucket, func.sum(TS.rx_delta_bytes + TS.tx_delta_bytes))
                    .where(or_(TS.client_id.is_not(None), TS.ip_address.is_not(None)),
                           TS.interface_name.is_(None), TS.timestamp >= x, upper).group_by(bucket))
            if router_id is not None:
                stmt = stmt.where(TS.router_id == router_id)
        else:
            stmt = (select(RR.bucket, func.sum(RR.rx_bytes + RR.tx_bytes))
                    .where(RR.resolution == res, RR.bucket >= x, RR.bucket < y).group_by(RR.bucket))
            if router_id is not None:
                stmt = stmt.where(RR.router_id == router_id)
        for bucket_value, total in db.execute(stmt).all():
            out.append((aware(_to_dt(bucket_value)), int(total or 0)))
    wm_5m = get_watermark(db, KEY_5M)
    if wm_5m is not None:
        pending = _pending_ip_buckets(db, a, min(b, wm_5m), router_id)
        merged = {bucket: total for bucket, total in out}
        for bucket, (rx, tx) in pending.items():
            merged[bucket] = merged.get(bucket, 0) + rx + tx
        return sorted(merged.items())
    return out


def router_split_buckets(db: Session, a: datetime, b: datetime,
                         router_id: uuid.UUID) -> list[tuple[datetime, int, int]] | None:
    """
    (inicio del bucket, bytes de bajada, bytes de subida) de un router en [a, b], exactos, con la
    misma segmentación que `bucket_totals` (suma de clientes). None si todavía no hay rollup.
    """
    wm_1h, wm_5m = get_watermark(db, KEY_1H), get_watermark(db, KEY_5M)
    if wm_5m is None:
        return None
    out: list[tuple[datetime, int, int]] = []
    parts = segments(a, b, wm_1h, wm_5m)
    for index, (res, x, y) in enumerate(parts):
        last_raw = res == 0 and index == len(parts) - 1
        if res == 0:
            bucket = bucket_expr(db, TS.timestamp, RES_5M)
            upper = TS.timestamp <= y if last_raw else TS.timestamp < y
            stmt = (select(bucket, func.sum(TS.rx_delta_bytes), func.sum(TS.tx_delta_bytes))
                    .where(or_(TS.client_id.is_not(None), TS.ip_address.is_not(None)),
                           TS.interface_name.is_(None), TS.timestamp >= x, upper, TS.router_id == router_id)
                    .group_by(bucket))
        else:
            stmt = (select(RR.bucket, func.sum(RR.rx_bytes), func.sum(RR.tx_bytes))
                    .where(RR.resolution == res, RR.bucket >= x, RR.bucket < y, RR.router_id == router_id)
                    .group_by(RR.bucket))
        for bucket_value, rx, tx in db.execute(stmt).all():
            out.append((aware(_to_dt(bucket_value)), int(rx or 0), int(tx or 0)))
    pending = _pending_ip_buckets(db, a, min(b, wm_5m), router_id)
    merged = {bucket: (rx, tx) for bucket, rx, tx in out}
    for bucket, (rx, tx) in pending.items():
        old_rx, old_tx = merged.get(bucket, (0, 0))
        merged[bucket] = (old_rx + rx, old_tx + tx)
    return [(bucket, rx, tx) for bucket, (rx, tx) in sorted(merged.items())]


def totals_by_hour_of_day(db: Session, a: datetime, b: datetime) -> dict[int, int] | None:
    """Bytes (rx + tx) por hora del día (UTC) en [a, b], exactos. None si todavía no hay rollup."""
    buckets = bucket_totals(db, a, b)
    if buckets is None:
        return None
    totals: dict[int, int] = {}
    for bucket, total in buckets:
        hour = bucket.astimezone(UTC).hour
        totals[hour] = totals.get(hour, 0) + total
    return totals


def detailed_totals_by_client(
    db: Session,
    a: datetime,
    b: datetime,
    client_ids: Collection[uuid.UUID] | None = None,
) -> dict[uuid.UUID, tuple[int, int, int]] | None:
    """
    (rx_bytes, tx_bytes, peak_rate_bps) por cliente en [a, b], exactos.
    None si todavía no hay rollup.
    """
    wm_1h, wm_5m, wm_1d = get_watermark(db, KEY_1H), get_watermark(db, KEY_5M), get_watermark(db, KEY_1D)
    if wm_5m is None:
        return None
    if client_ids is not None and len(client_ids) == 0:
        return {}
    if _has_retroactive_ip_samples(db, a, b, client_ids=client_ids):
        return None
    totals: dict[uuid.UUID, list[int]] = {}
    parts = segments(a, b, wm_1h, wm_5m, wm_1d)
    for index, (res, x, y) in enumerate(parts):
        last_raw = res == 0 and index == len(parts) - 1
        if res == 0:
            upper = TS.timestamp <= y if last_raw else TS.timestamp < y
            stmt = (
                select(
                    TS.client_id,
                    func.sum(TS.rx_delta_bytes),
                    func.sum(TS.tx_delta_bytes),
                    func.max(TS.rx_rate),
                    func.max(TS.tx_rate),
                )
                .where(or_(TS.client_id.is_not(None), TS.ip_address.is_not(None)),
                       TS.interface_name.is_(None), TS.timestamp >= x, upper)
                .group_by(TS.client_id)
            )
            if client_ids is not None:
                stmt = stmt.where(TS.client_id.in_(client_ids))
        else:
            stmt = (
                select(
                    CR.client_id,
                    func.sum(CR.rx_bytes),
                    func.sum(CR.tx_bytes),
                    func.max(CR.rx_rate_max),
                    func.max(CR.tx_rate_max),
                )
                .where(CR.resolution == res, CR.bucket >= x, CR.bucket < y)
                .group_by(CR.client_id)
            )
            if client_ids is not None:
                stmt = stmt.where(CR.client_id.in_(client_ids))
        for client_id, rx, tx, rx_max, tx_max in db.execute(stmt).all():
            key = client_id if isinstance(client_id, uuid.UUID) else uuid.UUID(str(client_id))
            cur = totals.setdefault(key, [0, 0, 0])
            cur[0] += int(rx or 0)
            cur[1] += int(tx or 0)
            cur[2] = max(cur[2], int(rx_max or 0), int(tx_max or 0))
    return {cid: (v[0], v[1], v[2]) for cid, v in totals.items()}


def detailed_bucket_totals(
    db: Session,
    a: datetime,
    b: datetime,
    router_id: uuid.UUID | None = None,
    client_ids: Collection[uuid.UUID] | None = None,
) -> list[tuple[datetime, int, int]] | None:
    """
    (inicio del bucket UTC, rx_bytes, tx_bytes) en [a, b], exactos, a la resolución
    más fina disponible (5 min del crudo/rollup, 1 h para lo antiguo).
    Si se pasa `client_ids`, agrega desde el rollup por cliente.
    None si todavía no hay rollup.
    """
    wm_1h, wm_5m = get_watermark(db, KEY_1H), get_watermark(db, KEY_5M)
    if wm_5m is None:
        return None
    if client_ids is not None and len(client_ids) == 0:
        return []
    if client_ids is not None and _has_retroactive_ip_samples(db, a, b, client_ids=client_ids):
        return None
    out: list[tuple[datetime, int, int]] = []
    parts = segments(a, b, wm_1h, wm_5m)
    for index, (res, x, y) in enumerate(parts):
        last_raw = res == 0 and index == len(parts) - 1
        if res == 0:
            bucket = bucket_expr(db, TS.timestamp, RES_5M)
            upper = TS.timestamp <= y if last_raw else TS.timestamp < y
            stmt = select(bucket, func.sum(TS.rx_delta_bytes), func.sum(TS.tx_delta_bytes))
            if client_ids is None:
                stmt = stmt.where(
                    or_(TS.client_id.is_not(None), TS.ip_address.is_not(None)),
                    TS.interface_name.is_(None), TS.timestamp >= x, upper,
                )
            else:
                stmt = stmt.where(TS.client_id.is_not(None), TS.timestamp >= x, upper)
            stmt = stmt.group_by(bucket)
            if router_id is not None:
                stmt = stmt.where(TS.router_id == router_id)
            if client_ids is not None:
                stmt = stmt.where(TS.client_id.in_(client_ids))
        elif client_ids is not None:
            stmt = (
                select(CR.bucket, func.sum(CR.rx_bytes), func.sum(CR.tx_bytes))
                .where(CR.resolution == res, CR.bucket >= x, CR.bucket < y, CR.client_id.in_(client_ids))
                .group_by(CR.bucket)
            )
        else:
            stmt = (
                select(RR.bucket, func.sum(RR.rx_bytes), func.sum(RR.tx_bytes))
                .where(RR.resolution == res, RR.bucket >= x, RR.bucket < y)
                .group_by(RR.bucket)
            )
            if router_id is not None:
                stmt = stmt.where(RR.router_id == router_id)
        for bucket_value, rx, tx in db.execute(stmt).all():
            out.append((aware(_to_dt(bucket_value)), int(rx or 0), int(tx or 0)))
    if client_ids is None:
        pending = _pending_ip_buckets(db, a, min(b, wm_5m), router_id)
        merged = {bucket: (rx, tx) for bucket, rx, tx in out}
        for bucket, (rx, tx) in pending.items():
            old_rx, old_tx = merged.get(bucket, (0, 0))
            merged[bucket] = (old_rx + rx, old_tx + tx)
        return [(bucket, rx, tx) for bucket, (rx, tx) in sorted(merged.items())]
    return out


# ── cobertura histórica (cuando el crudo ya fue purgado) ──────────────────────

# Un bucket de 5 min cuenta como cubierto si tuvo al menos la mitad de sus ticks esperados
# (el sondeo corre cada 5 s: 60 ticks por bucket).
EXPECTED_TICKS_5M = 60
MIN_COVERED_TICKS_5M = EXPECTED_TICKS_5M // 2


def router_coverage_gaps(db: Session, router_id: uuid.UUID, start: datetime, end: datetime) -> list[tuple[datetime, datetime]]:
    """
    Huecos de cobertura del router en [start, end) a partir de los agregados de 5 min: tramos
    sin ningún bucket cubierto. Para periodos cuyo crudo ya no existe; antes del latido se usa
    `ticks_with_data` (filas de clientes) como evidencia de cobertura. Resolución de 5 min.
    """
    a, b = floor_to(start, RES_5M), aware(end)
    rows = db.execute(
        select(RR.bucket, RR.ticks_ok, RR.ticks_with_data)
        .where(RR.router_id == router_id, RR.resolution == RES_5M, RR.bucket >= a, RR.bucket < b)
        .order_by(RR.bucket)
    ).all()
    good = [aware(_to_dt(bucket)) for bucket, ok, data in rows
            if max(int(ok or 0), int(data or 0)) >= MIN_COVERED_TICKS_5M]
    step = timedelta(seconds=RES_5M)
    gaps: list[tuple[datetime, datetime]] = []
    cursor = aware(start)
    for bucket in good:
        if bucket - cursor >= step:
            gaps.append((cursor, bucket))
        cursor = max(cursor, bucket + step)
    if b - cursor >= step:
        gaps.append((cursor, b))
    return gaps
