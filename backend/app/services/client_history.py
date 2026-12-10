"""
Historial de presencia y calidad de los clientes (docs/PLAN_ESTADISTICAS_CLIENTE.md, fase 1).

  - `record_round`: en cada ronda del worker `client_presence` guarda una muestra por cliente y
    abre/cierra sus cortes. Va después de `client_presence.apply` (usa el estado ya actualizado).
  - `run_rollup`: resume las muestras en buckets de 1 h y 1 día (idempotente, con marca de agua).
  - `purge_old`: retención de muestras crudas y del resumen horario.

Reglas para no culpar al cliente de lo que no es suyo:
  - Si el router no respondió, la muestra es "unknown" y los cortes no se tocan.
  - Un cliente al que nunca se ha visto es "unknown" (salvo PPP, donde /ppp/active es definitivo).
  - Suspendido no es caído: la muestra es "suspended" y un corte abierto se cierra.
"""
import logging
import math
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone

from sqlalchemy import delete, func, insert, select
from sqlalchemy.orm import Session

from app.models.client_status import ClientStatus
from app.models.client_status_history import (
    HOURLY_RETENTION_DAYS,
    RAW_RETENTION_DAYS,
    STATE_OFFLINE,
    STATE_ONLINE,
    STATE_SUSPENDED,
    STATE_UNKNOWN,
    ClientOutage,
    ClientStatusRollup,
    ClientStatusSample,
)
from app.models.traffic_rollup import RES_1D, RES_1H
from app.services.router.client_presence import Observation, Target
from app.services.traffic_rollups import aware, floor_to, get_watermark, set_watermark

logger = logging.getLogger(__name__)

# Margen antes de dar por cerrado un bucket (la ronda escribe con la hora de inicio y tarda < 1 min).
LATE_SECONDS = 120
# Buckets por resolución y ejecución: limita el trabajo al ponerse al día tras una parada.
MAX_BUCKETS_PER_RUN = {RES_1H: 48, RES_1D: 3}
WATERMARK_KEYS = {RES_1H: "presence_1h", RES_1D: "presence_1d"}


# ── ronda del worker de presencia ─────────────────────────────────────────────

def sample_state(target: Target, obs: Observation | None, status: ClientStatus | None) -> str:
    """Estado de la muestra de un cliente en esta ronda."""
    if target.suspended:
        return STATE_SUSPENDED
    if obs is None or status is None:
        return STATE_UNKNOWN
    if status.online:
        return STATE_ONLINE
    if obs.online is False or status.last_seen_at is not None:
        return STATE_OFFLINE
    return STATE_UNKNOWN


def record_round(db: Session, router_id: uuid.UUID, targets: list[Target],
                 observations: dict[uuid.UUID, Observation] | None,
                 statuses: dict[uuid.UUID, ClientStatus],
                 open_outages: dict[uuid.UUID, ClientOutage], now: datetime) -> list[dict]:
    """
    Abre/cierra cortes (sin commit) y devuelve las filas de muestra de esta ronda para insertarlas
    en bloque. `observations=None`: el router no respondió. `statuses` ya debe venir actualizado
    por `client_presence.apply` (incluye las filas nuevas).
    """
    rows = []
    for t in targets:
        obs = observations.get(t.client_id) if observations is not None else None
        status = statuses.get(t.client_id)
        state = sample_state(t, obs, status)
        row = {"client_id": t.client_id, "timestamp": now, "state": state,
               "latency_ms": None, "packet_loss": None, "jitter_ms": None}
        if obs is not None and obs.pinged:
            row.update(latency_ms=obs.latency_ms, packet_loss=obs.packet_loss, jitter_ms=obs.jitter_ms)
        rows.append(row)

        outage = open_outages.get(t.client_id)
        if state == STATE_OFFLINE and outage is None and status is not None and status.last_seen_at is not None:
            # Desde la última vez que se le vio en línea (con IP estática puede ser hace unos minutos).
            outage = ClientOutage(client_id=t.client_id, router_id=router_id,
                                  started_at=aware(status.last_seen_at))
            db.add(outage)
            open_outages[t.client_id] = outage
        elif state in (STATE_ONLINE, STATE_SUSPENDED) and outage is not None:
            close_outage(outage, now, state)
            del open_outages[t.client_id]
    return rows


def close_outage(outage: ClientOutage, now: datetime, reason: str) -> None:
    outage.ended_at = now
    outage.duration_seconds = max(int((now - aware(outage.started_at)).total_seconds()), 0)
    outage.end_reason = reason


def load_open_outages(db: Session, client_ids: list[uuid.UUID]) -> dict[uuid.UUID, ClientOutage]:
    if not client_ids:
        return {}
    rows = db.query(ClientOutage).filter(ClientOutage.client_id.in_(client_ids),
                                         ClientOutage.ended_at.is_(None)).all()
    return {o.client_id: o for o in rows}


def insert_samples(db: Session, rows: list[dict]) -> None:
    if rows:
        db.flush()
        db.execute(insert(ClientStatusSample.__table__), rows)


# ── resumen por hora / día ────────────────────────────────────────────────────

@dataclass
class StatusAcc:
    online: int = 0
    offline: int = 0
    suspended: int = 0
    unknown: int = 0
    latencies: list[float] = field(default_factory=list)
    loss_count: int = 0
    loss_sum: int = 0
    jitter_count: int = 0
    jitter_sum: float = 0.0

    def add(self, state: str, latency: float | None, loss: int | None, jitter: float | None) -> None:
        if state == STATE_ONLINE:
            self.online += 1
        elif state == STATE_OFFLINE:
            self.offline += 1
        elif state == STATE_SUSPENDED:
            self.suspended += 1
        else:
            self.unknown += 1
        # La calidad se mide solo con el cliente en línea: el ping a un cliente caído o nunca visto
        # pierde todo y mezclaría un corte (o una IP inalcanzable) con mala calidad.
        if state != STATE_ONLINE:
            return
        if latency is not None:
            self.latencies.append(latency)
        if loss is not None:
            self.loss_count += 1
            self.loss_sum += loss
        if jitter is not None:
            self.jitter_count += 1
            self.jitter_sum += jitter


def percentile(values: list[float], pct: float) -> float | None:
    """Percentil por rango más cercano (sin interpolar)."""
    if not values:
        return None
    ordered = sorted(values)
    return ordered[max(math.ceil(pct / 100 * len(ordered)) - 1, 0)]


def aggregate_window(db: Session, resolution: int, a: datetime, b: datetime) -> int:
    """Recalcula los buckets de `resolution` que empiezan en [a, b). Devuelve las filas escritas."""
    sample = ClientStatusSample
    stmt = (select(sample.client_id, sample.timestamp, sample.state, sample.latency_ms,
                   sample.packet_loss, sample.jitter_ms)
            .where(sample.timestamp >= a, sample.timestamp < b)
            .execution_options(yield_per=10_000))
    accs: dict[tuple[datetime, uuid.UUID], StatusAcc] = {}
    for client_id, ts, state, latency, loss, jitter in db.execute(stmt):
        key = (floor_to(ts, resolution), client_id)
        acc = accs.get(key)
        if acc is None:
            acc = accs[key] = StatusAcc()
        acc.add(state, latency, loss, jitter)

    rollup = ClientStatusRollup
    db.execute(delete(rollup).where(rollup.resolution == resolution, rollup.bucket >= a, rollup.bucket < b),
               execution_options={"synchronize_session": False})
    rows = [{
        "resolution": resolution, "bucket": bucket, "client_id": client_id,
        "rounds_online": acc.online, "rounds_offline": acc.offline,
        "rounds_suspended": acc.suspended, "rounds_unknown": acc.unknown,
        "ping_count": len(acc.latencies),
        "latency_sum": round(sum(acc.latencies), 3),
        "latency_max": max(acc.latencies) if acc.latencies else None,
        "latency_p95": percentile(acc.latencies, 95),
        "loss_count": acc.loss_count, "loss_sum": acc.loss_sum,
        "jitter_count": acc.jitter_count, "jitter_sum": round(acc.jitter_sum, 3),
    } for (bucket, client_id), acc in accs.items()]
    if rows:
        db.execute(insert(rollup.__table__), rows)
    return len(rows)


def run_rollup(db: Session, now: datetime | None = None) -> dict[int, int]:
    """Calcula los buckets cerrados pendientes de cada resolución. Devuelve buckets procesados."""
    now = now or datetime.now(timezone.utc)
    done: dict[int, int] = {}
    for resolution in (RES_1H, RES_1D):
        key = WATERMARK_KEYS[resolution]
        start = get_watermark(db, key)
        if start is None:
            first = db.scalar(select(func.min(ClientStatusSample.timestamp)))
            if first is None:
                continue
            start = floor_to(aware(first), resolution)
        closed_until = floor_to(now - timedelta(seconds=LATE_SECONDS), resolution)
        count = 0
        while start < closed_until and count < MAX_BUCKETS_PER_RUN[resolution]:
            end = start + timedelta(seconds=resolution)
            aggregate_window(db, resolution, start, end)
            set_watermark(db, key, end)
            db.commit()
            start, count = end, count + 1
        done[resolution] = count
    return done


# ── retención ────────────────────────────────────────────────────────────────

def purge_old(db: Session, now: datetime) -> tuple[int, int]:
    """Borra muestras crudas y resumen horario vencidos. Devuelve (muestras, buckets) borrados."""
    raw = db.execute(delete(ClientStatusSample).where(
        ClientStatusSample.timestamp < now - timedelta(days=RAW_RETENTION_DAYS)),
        execution_options={"synchronize_session": False}).rowcount
    hourly = db.execute(delete(ClientStatusRollup).where(
        ClientStatusRollup.resolution == RES_1H,
        ClientStatusRollup.bucket < now - timedelta(days=HOURLY_RETENTION_DAYS)),
        execution_options={"synchronize_session": False}).rowcount
    db.commit()
    return raw or 0, hourly or 0
