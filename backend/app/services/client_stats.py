"""
Estadísticas de un cliente para un periodo (docs/PLAN_ESTADISTICAS_CLIENTE.md, fase 2).

Una función por bloque, cada una testeable por separado, y `client_stats` que las reúne:
  availability  disponibilidad, cortes y serie por hora/día (historial de presencia)
  quality       latencia, pérdida y jitter, y comparación con el periodo anterior
  radio         señal, ruido, SNR, CCQ y tasas de las antenas (muestras SNMP, 35 días)
  usage         consumo, mapa de calor día × hora y saturación del plan (rollups de tráfico)
  billing       facturado, pagado, puntualidad, deuda e ingreso acumulado
  support       tickets y suspensiones
  health        puntaje 0–100 con el desglose de cada componente

Los conteos de estado son rondas del worker de presencia (≈ minutos).
"""
import uuid
from collections import Counter, defaultdict
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.models.client import Client
from app.models.client_status_history import ClientOutage, ClientStatusRollup, ClientStatusSample
from app.models.equipment_snmp import EquipmentSnmpSample, EquipmentSnmpStatus
from app.models.invoice import Invoice
from app.models.payment import ClientPayment
from app.models.plan import Plan
from app.models.suspension_log import SuspensionLog
from app.models.system_settings import SystemSettings
from app.models.ticket import ClientTicket
from app.models.traffic_rollup import RES_1D, RES_1H, TrafficClientRollup
from app.models.traffic_sample import TrafficSample
from app.schemas.client_health import ClientHealthConfig, parse_config
from app.services.client_history import WATERMARK_KEYS, StatusAcc, percentile
from app.services.plan_assignment import current_plan_of
from app.services.router.stats import _local_timezone
from app.services.traffic_rollups import (
    aware,
    bucket_expr,
    floor_to,
    get_watermark,
    read_client_series,
)

RANGES = {
    "1h": timedelta(hours=1), "24h": timedelta(hours=24), "7d": timedelta(days=7), "30d": timedelta(days=30),
    "90d": timedelta(days=90), "12m": timedelta(days=365),
}
MAX_CUSTOM_DAYS = 366
# Hasta este tamaño de periodo la serie va por hora; más largo, por día.
HOURLY_SERIES_MAX = timedelta(days=8)

MAX_OUTAGES_LISTED = 50
# Pesos, escalas y umbrales: Ajustes → Integraciones (app/schemas/client_health.py).
HEALTH_KEYS = ("availability", "quality", "radio", "billing", "support")


@dataclass(frozen=True)
class Period:
    start: datetime
    end: datetime

    @property
    def duration(self) -> timedelta:
        return self.end - self.start

    @property
    def resolution(self) -> int:
        return RES_1H if self.duration <= HOURLY_SERIES_MAX else RES_1D

    def previous(self) -> "Period":
        return Period(self.start - self.duration, self.start)


def resolve_period(range_: str, start: datetime | None, end: datetime | None, now: datetime) -> Period:
    """Periodo móvil que termina ahora, o personalizado. ValueError si no es válido."""
    if range_ == "custom":
        if start is None or end is None:
            raise ValueError("Los parámetros start y end son obligatorios para el rango personalizado")
        start, end = aware(start), aware(end)
        if start >= end:
            raise ValueError("La fecha inicial debe ser anterior a la final")
        if end - start > timedelta(days=MAX_CUSTOM_DAYS):
            raise ValueError(f"El rango personalizado no puede superar {MAX_CUSTOM_DAYS} días")
        return Period(start, min(end, now))
    if range_ not in RANGES:
        raise ValueError("Rango no válido (1h, 24h, 7d, 30d o custom)")
    return Period(now - RANGES[range_], now)


def month_bounds(month: str, tz: ZoneInfo) -> tuple[datetime, datetime]:
    """Inicio y fin (UTC) de un mes local "AAAA-MM". Lanza ValueError si no es válido."""
    try:
        year, mon = (int(x) for x in month.split("-"))
        start = datetime(year, mon, 1, tzinfo=tz)
    except (TypeError, ValueError) as exc:
        raise ValueError("Mes no válido: use AAAA-MM") from exc
    end = datetime(year + mon // 12, mon % 12 + 1, 1, tzinfo=tz)
    return start.astimezone(timezone.utc), end.astimezone(timezone.utc)


def _pct(part: float, total: float) -> float | None:
    return round(part * 100 / total, 2) if total else None


def _avg(total: float, count: int) -> float | None:
    return round(total / count, 2) if count else None


def _mean(values) -> float | None:
    vals = [v for v in values if v is not None]
    return _avg(sum(vals), len(vals))


def weighted_percentile(pairs: list[tuple[float, int]], pct: float) -> float | None:
    """Percentil de valores con peso (p. ej. p95 de cada hora ponderado por sus pings)."""
    pairs = sorted((v, w) for v, w in pairs if v is not None and w > 0)
    total = sum(w for _, w in pairs)
    if not total:
        return None
    target, acc = pct / 100 * total, 0
    for value, weight in pairs:
        acc += weight
        if acc >= target:
            return value
    return pairs[-1][0]


# ── presencia: disponibilidad y calidad ───────────────────────────────────────

@dataclass
class _Bucket:
    online: int = 0
    offline: int = 0
    suspended: int = 0
    unknown: int = 0
    ping_count: int = 0
    latency_sum: float = 0.0
    latency_max: float | None = None
    latency_p95: float | None = None
    loss_count: int = 0
    loss_sum: int = 0
    jitter_count: int = 0
    jitter_sum: float = 0.0

    @classmethod
    def from_acc(cls, acc: StatusAcc) -> "_Bucket":
        lat = acc.latencies
        return cls(acc.online, acc.offline, acc.suspended, acc.unknown, len(lat), sum(lat),
                   max(lat) if lat else None, percentile(lat, 95),
                   acc.loss_count, acc.loss_sum, acc.jitter_count, acc.jitter_sum)


def read_status_buckets(db: Session, client_id: uuid.UUID, period: Period, resolution: int) -> dict[datetime, _Bucket]:
    """Buckets de estado del cliente: resumen hasta la marca de agua y crudo desde ella."""
    wm = get_watermark(db, WATERMARK_KEYS[resolution])
    a = floor_to(period.start, resolution)
    out: dict[datetime, _Bucket] = {}
    rollup = ClientStatusRollup
    if wm is not None and a < wm:
        rows = db.execute(select(rollup).where(
            rollup.client_id == client_id, rollup.resolution == resolution, rollup.bucket >= a,
            rollup.bucket < min(period.end, wm),
        )).scalars()
        for r in rows:
            out[aware(r.bucket)] = _Bucket(
                r.rounds_online, r.rounds_offline, r.rounds_suspended, r.rounds_unknown, r.ping_count,
                r.latency_sum, r.latency_max, r.latency_p95, r.loss_count, r.loss_sum, r.jitter_count, r.jitter_sum)
    tail_from = max(a, wm) if wm is not None else a
    if tail_from < period.end:
        sample = ClientStatusSample
        accs: dict[datetime, StatusAcc] = defaultdict(StatusAcc)
        for ts, state, lat, loss, jit in db.execute(
                select(sample.timestamp, sample.state, sample.latency_ms, sample.packet_loss, sample.jitter_ms)
                .where(sample.client_id == client_id, sample.timestamp >= tail_from, sample.timestamp < period.end)):
            accs[floor_to(ts, resolution)].add(state, lat, loss, jit)
        for bucket, acc in accs.items():
            out[bucket] = _Bucket.from_acc(acc)
    return dict(sorted(out.items()))


def _summarize(buckets: dict[datetime, _Bucket]) -> dict:
    b = list(buckets.values())
    online, offline = sum(x.online for x in b), sum(x.offline for x in b)
    suspended, unknown = sum(x.suspended for x in b), sum(x.unknown for x in b)
    pings = sum(x.ping_count for x in b)
    loss_n = sum(x.loss_count for x in b)
    jit_n = sum(x.jitter_count for x in b)
    maxes = [x.latency_max for x in b if x.latency_max is not None]
    return {
        "rounds": {"online": online, "offline": offline, "suspended": suspended, "unknown": unknown},
        "availability_pct": _pct(online, online + offline),
        # Parte del periodo con dato concluyente (en línea o caído).
        "coverage_pct": _pct(online + offline, online + offline + suspended + unknown),
        "latency_avg_ms": _avg(sum(x.latency_sum for x in b), pings),
        "latency_p95_ms": weighted_percentile([(x.latency_p95, x.ping_count) for x in b], 95),
        "latency_max_ms": max(maxes) if maxes else None,
        "packet_loss_avg_pct": _avg(sum(x.loss_sum for x in b), loss_n),
        "jitter_avg_ms": _avg(sum(x.jitter_sum for x in b), jit_n),
        "pings": pings,
    }


def _series_point(bucket: datetime, x: _Bucket) -> dict:
    return {
        "bucket": bucket,
        "online": x.online, "offline": x.offline, "suspended": x.suspended, "unknown": x.unknown,
        "availability_pct": _pct(x.online, x.online + x.offline),
        "latency_avg_ms": _avg(x.latency_sum, x.ping_count),
        "latency_p95_ms": x.latency_p95,
        "packet_loss_avg_pct": _avg(x.loss_sum, x.loss_count),
        "jitter_avg_ms": _avg(x.jitter_sum, x.jitter_count),
    }


def outages_in(db: Session, client_id: uuid.UUID, period: Period, now: datetime) -> dict:
    """Cortes que se solapan con el periodo; la duración se recorta a sus bordes."""
    rows = (db.query(ClientOutage)
            .filter(ClientOutage.client_id == client_id, ClientOutage.started_at < period.end,
                    or_(ClientOutage.ended_at.is_(None), ClientOutage.ended_at > period.start))
            .order_by(ClientOutage.started_at.desc()).all())
    items, clipped_total, closed = [], 0, []
    for o in rows:
        started, ended = aware(o.started_at), aware(o.ended_at) if o.ended_at else None
        full = int(((ended or now) - started).total_seconds())
        clipped = int((min(ended or now, period.end) - max(started, period.start)).total_seconds())
        clipped_total += max(clipped, 0)
        if ended is not None:
            closed.append(full)
        items.append({"started_at": started, "ended_at": ended, "duration_seconds": full,
                      "ongoing": ended is None, "end_reason": o.end_reason})
    return {
        "count": len(rows),
        "downtime_seconds": clipped_total,
        "longest_seconds": max((i["duration_seconds"] for i in items), default=None),
        "mttr_seconds": int(sum(closed) / len(closed)) if closed else None,
        "ongoing": next((i for i in items if i["ongoing"]), None),
        "items": items[:MAX_OUTAGES_LISTED],
    }


def presence_stats(db: Session, client_id: uuid.UUID, period: Period, now: datetime) -> tuple[dict, dict]:
    """(availability, quality) del periodo, con la comparación con el periodo anterior."""
    buckets = read_status_buckets(db, client_id, period, period.resolution)
    summary = _summarize(buckets)
    prev = _summarize(read_status_buckets(db, client_id, period.previous(), RES_1D))
    series = [_series_point(b, x) for b, x in buckets.items()]

    availability = {
        "availability_pct": summary["availability_pct"],
        "coverage_pct": summary["coverage_pct"],
        "rounds": summary["rounds"],
        "previous_availability_pct": prev["availability_pct"],
        "outages": outages_in(db, client_id, period, now),
        "series": [{k: p[k] for k in ("bucket", "online", "offline", "suspended", "unknown", "availability_pct")}
                   for p in series],
    }
    keys = ("latency_avg_ms", "latency_p95_ms", "latency_max_ms", "packet_loss_avg_pct", "jitter_avg_ms", "pings")
    quality = {
        **{k: summary[k] for k in keys},
        "previous": {k: prev[k] for k in keys},
        "series": [{k: p[k] for k in ("bucket", "latency_avg_ms", "latency_p95_ms", "packet_loss_avg_pct",
                                      "jitter_avg_ms")} for p in series if p["latency_avg_ms"] is not None
                   or p["packet_loss_avg_pct"] is not None],
    }
    return availability, quality


# ── radio (SNMP) ──────────────────────────────────────────────────────────────

def load_health_config(db: Session) -> ClientHealthConfig:
    raw = db.query(SystemSettings.client_health_config).first()
    return parse_config(raw[0] if raw else None)


def radio_stats(db: Session, client_id: uuid.UUID, period: Period, weak_dbm: float = -75.0) -> dict:
    """Por equipo: medias del periodo, % del tiempo con señal débil y serie de señal/ruido/CCQ."""
    snmp = EquipmentSnmpSample
    rows = db.execute(select(snmp.ip, snmp.timestamp, snmp.signal_dbm, snmp.noise_dbm, snmp.ccq,
                             snmp.tx_rate_mbps, snmp.rx_rate_mbps)
                      .where(snmp.client_id == client_id, snmp.timestamp >= period.start,
                             snmp.timestamp < period.end)
                      .order_by(snmp.ip, snmp.timestamp)).all()
    statuses = {s.ip: s for s in db.query(EquipmentSnmpStatus).filter(EquipmentSnmpStatus.client_id == client_id)}
    by_ip: dict[str, list] = defaultdict(list)
    for r in rows:
        by_ip[r.ip].append(r)

    devices = []
    for ip in sorted(set(by_ip) | set(statuses)):
        samples, st = by_ip.get(ip, []), statuses.get(ip)

        signal = [r.signal_dbm for r in samples if r.signal_dbm is not None]
        snr = [r.signal_dbm - r.noise_dbm for r in samples if r.signal_dbm is not None and r.noise_dbm is not None]
        series: dict[datetime, list] = defaultdict(list)
        for r in samples:
            series[floor_to(r.timestamp, period.resolution)].append(r)
        devices.append({
            "ip": ip,
            "vendor": st.vendor if st else None,
            "reachable": st.reachable if st else None,
            "samples": len(samples),
            "signal_avg_dbm": _mean(signal),
            "signal_min_dbm": min(signal) if signal else None,
            "noise_avg_dbm": _mean(r.noise_dbm for r in samples),
            "snr_avg_db": _mean(snr),
            "ccq_avg_pct": _mean(r.ccq for r in samples),
            "tx_rate_avg_mbps": _mean(r.tx_rate_mbps for r in samples),
            "rx_rate_avg_mbps": _mean(r.rx_rate_mbps for r in samples),
            "weak_signal_pct": _pct(sum(1 for v in signal if v < weak_dbm), len(signal)),
            "series": [{
                "bucket": b,
                "signal_avg_dbm": _mean(x.signal_dbm for x in rs),
                "noise_avg_dbm": _mean(x.noise_dbm for x in rs),
                "ccq_avg_pct": _mean(x.ccq for x in rs),
            } for b, rs in sorted(series.items())],
        })
    return {"weak_signal_threshold_dbm": weak_dbm, "devices": devices}


# ── uso (tráfico) ─────────────────────────────────────────────────────────────

def plan_down_bps(plan: Plan | None) -> int | None:
    if plan is None:
        return None
    kbps = plan.speed_down_kbps or (plan.speed_down_mbps or 0) * 1000
    return kbps * 1000 or None


def _traffic_series(db: Session, client_id: uuid.UUID, period: Period, resolution: int) -> list[tuple[datetime, int, int]]:
    """(bucket, rx, tx) desde los rollups; si aún no hay, agrupando el crudo."""
    series = read_client_series(db, client_id, period.start, period.end, resolution)
    if series is not None:
        return series
    expr = bucket_expr(db, TrafficSample.timestamp, resolution)
    rows = db.execute(select(expr, func.sum(TrafficSample.rx_delta_bytes), func.sum(TrafficSample.tx_delta_bytes))
                      .where(TrafficSample.client_id == client_id, TrafficSample.timestamp >= period.start,
                             TrafficSample.timestamp < period.end).group_by(expr)).all()
    out = []
    for bucket, rx, tx in rows:
        b = bucket if isinstance(bucket, datetime) else datetime.fromisoformat(str(bucket))
        out.append((aware(b), int(rx or 0), int(tx or 0)))
    return sorted(out)


def usage_stats(db: Session, client_id: uuid.UUID, period: Period, plan: Plan | None, tz: ZoneInfo,
                saturation_pct: int = 90) -> dict:
    """Consumo (rx = descarga), mapa de calor día × hora local y saturación del plan."""
    series = _traffic_series(db, client_id, period, period.resolution)
    hourly = series if period.resolution == RES_1H else _traffic_series(db, client_id, period, RES_1H)
    down, up = sum(s[1] for s in series), sum(s[2] for s in series)
    days = max(period.duration.total_seconds() / 86400, 1 / 24)

    # Promedio de bytes por hora en cada celda (día de la semana local × hora local).
    cells: dict[tuple[int, int], list[int]] = defaultdict(list)
    for bucket, rx, tx in hourly:
        local = bucket.astimezone(tz)
        cells[(local.weekday(), local.hour)].append(rx + tx)
    heatmap = [[int(sum(cells[(d, h)]) / len(cells[(d, h)])) if cells.get((d, h)) else 0 for h in range(24)]
               for d in range(7)]

    # Tasas: solo las horas ya resumidas (el crudo no guarda máximos por hora).
    tr = TrafficClientRollup
    rates = db.execute(select(tr.rx_rate_max, tr.rx_rate_sum, tr.samples).where(
        tr.client_id == client_id, tr.resolution == RES_1H, tr.bucket >= floor_to(period.start, RES_1H),
        tr.bucket < period.end)).all()
    plan_bps = plan_down_bps(plan)
    hour_avgs = [int(s / n) for _, s, n in rates if n]
    return {
        "download_bytes": down,
        "upload_bytes": up,
        "daily_avg_bytes": int((down + up) / days),
        "series": [{"bucket": b, "download_bytes": rx, "upload_bytes": tx} for b, rx, tx in series],
        "heatmap": heatmap,  # [día 0 = lunes][hora 0–23], bytes medios por hora
        "peak_download_bps": max((int(m) for m, _, _ in rates), default=None),
        "p95_hourly_download_bps": percentile(hour_avgs, 95),
        "plan_download_bps": plan_bps,
        "saturated_hours": sum(1 for m, _, _ in rates if plan_bps and m >= saturation_pct / 100 * plan_bps)
        if plan_bps else None,
        "saturation_threshold_pct": saturation_pct,
        "hours_with_rates": len(rates),
    }


# ── facturación ───────────────────────────────────────────────────────────────

def billing_stats(db: Session, client: Client, period: Period, now: datetime) -> dict:
    """
    Solo columnas base de facturas y pagos (funciona con o sin el libro de pagos de
    docs/PLAN_FACTURACION_CLIENTE.md). La fecha de pago de una factura es el último pago enlazado.
    """
    inv_rows = db.execute(select(Invoice.id, Invoice.amount, Invoice.issue_date, Invoice.due_date, Invoice.status)
                          .where(Invoice.client_id == client.id, Invoice.status != "cancelled")).all()
    pay_rows = db.execute(select(ClientPayment.invoice_id, ClientPayment.amount, ClientPayment.payment_date,
                                 ClientPayment.method)
                          .where(ClientPayment.client_id == client.id, ClientPayment.status == "completed")).all()
    paid_on: dict[uuid.UUID, datetime] = {}
    for p in pay_rows:
        if p.invoice_id:
            d = aware(p.payment_date)
            paid_on[p.invoice_id] = max(paid_on.get(p.invoice_id, d), d)

    def in_period(dt):
        return dt is not None and period.start <= aware(dt) < period.end

    issued = [i for i in inv_rows if in_period(i.issue_date)]
    on_time, late_days = 0, []
    for inv in inv_rows:
        if inv.status != "paid" or not in_period(inv.due_date) or inv.id not in paid_on:
            continue  # sin pago enlazado (crédito, ajuste) no se puede medir
        # Se toma el día completo de vencimiento.
        delay = (paid_on[inv.id] - (aware(inv.due_date) + timedelta(days=1))).total_seconds()
        if delay <= 0:
            on_time += 1
        else:
            late_days.append(delay / 86400)
    measured = on_time + len(late_days)
    open_inv = [i for i in inv_rows if i.status in ("pending", "partial", "overdue")]
    overdue = [i for i in open_inv if i.status == "overdue" or aware(i.due_date) < now]
    period_pay = [p for p in pay_rows if in_period(p.payment_date)]
    since = aware(client.billing_start or client.created_at)
    methods = Counter(p.method for p in pay_rows)
    return {
        "invoiced_amount": round(sum(float(i.amount) for i in issued), 2),
        "invoices_issued": len(issued),
        "paid_amount": round(sum(float(p.amount) for p in period_pay), 2),
        "payments": len(period_pay),
        "on_time_pct": _pct(on_time, measured),
        "invoices_measured": measured,
        "avg_days_late": round(sum(late_days) / len(late_days), 1) if late_days else None,
        # Importe de las facturas abiertas (con abonos parciales, el saldo real es menor).
        "open_debt": round(sum(float(i.amount) for i in open_inv), 2),
        "overdue_debt": round(sum(float(i.amount) for i in overdue), 2),
        "overdue_invoices": len(overdue),
        "lifetime_paid": round(sum(float(p.amount) for p in pay_rows), 2),
        "months_as_client": max(int((now - since).days / 30.44), 0) if since else None,
        "client_since": since,
        "preferred_method": methods.most_common(1)[0][0] if methods else None,
    }


# ── soporte ──────────────────────────────────────────────────────────────────

def support_stats(db: Session, client_id: uuid.UUID, period: Period, now: datetime) -> dict:
    tickets = db.query(ClientTicket).filter(ClientTicket.client_id == client_id).all()
    in_range = [t for t in tickets if period.start <= aware(t.created_at) < period.end]
    done = [t for t in in_range if t.status in ("resolved", "closed")]
    # Aproximado: no hay fecha de resolución; se usa la última modificación del ticket.
    hours = [(aware(t.updated_at) - aware(t.created_at)).total_seconds() / 3600 for t in done]
    by_month = Counter(aware(t.created_at).strftime("%Y-%m") for t in in_range)

    susp = db.query(SuspensionLog).filter(SuspensionLog.client_id == client_id,
                                          SuspensionLog.suspended_at < period.end,
                                          or_(SuspensionLog.reactivated_at.is_(None),
                                              SuspensionLog.reactivated_at > period.start)).all()
    suspended_seconds = sum(max(int((min(aware(s.reactivated_at) if s.reactivated_at else now, period.end)
                                     - max(aware(s.suspended_at), period.start)).total_seconds()), 0) for s in susp)
    return {
        "tickets": len(in_range),
        "tickets_by_status": dict(Counter(t.status for t in in_range)),
        "tickets_by_priority": dict(Counter(t.priority for t in in_range)),
        "open_tickets": sum(1 for t in tickets if t.status in ("open", "in_progress")),
        "avg_resolution_hours": round(sum(hours) / len(hours), 1) if hours else None,
        "tickets_by_month": [{"month": m, "count": c} for m, c in sorted(by_month.items())],
        "suspensions": len(susp),
        "suspended_seconds": suspended_seconds,
    }


# ── puntaje de salud ──────────────────────────────────────────────────────────

def _num(value: float, digits: int) -> str:
    """Número con coma decimal, como en el resto de la interfaz."""
    return f"{value:.{digits}f}".replace(".", ",")


def _scale(value: float, bad: float, good: float) -> float:
    """0 en `bad`, 100 en `good`, lineal entre ambos (sirve con good < bad)."""
    t = (value - bad) / (good - bad)
    return round(max(0.0, min(1.0, t)) * 100, 1)


def health_score(availability: dict, quality: dict, radio: dict, billing: dict, support: dict,
                 cfg: ClientHealthConfig | None = None) -> dict:
    cfg = cfg or ClientHealthConfig()
    comps: dict[str, dict] = {}
    if availability["availability_pct"] is not None:
        a = availability["availability_pct"]
        comps["availability"] = {"score": _scale(a, cfg.availability_bad_pct, cfg.availability_good_pct),
                                 "reason": f"Disponibilidad {_num(a, 2)} %"}
    if quality["latency_p95_ms"] is not None:
        lat, loss = quality["latency_p95_ms"], quality["packet_loss_avg_pct"] or 0
        score = min(_scale(lat, cfg.latency_bad_ms, cfg.latency_good_ms), _scale(loss, 10, 0))
        comps["quality"] = {"score": score, "reason": f"Latencia p95 {lat:.0f} ms, pérdida {_num(loss, 1)} %"}
    signals = [d["signal_avg_dbm"] for d in radio["devices"] if d["signal_avg_dbm"] is not None]
    if signals:
        worst = min(signals)
        comps["radio"] = {"score": _scale(worst, cfg.signal_bad_dbm, cfg.signal_good_dbm),
                          "reason": f"Señal media {worst:.0f} dBm"}
    if billing["on_time_pct"] is not None or billing["overdue_debt"]:
        score = billing["on_time_pct"] if billing["on_time_pct"] is not None else 100.0
        if billing["overdue_debt"]:
            score = max(score - 30, 0)
        reason = (f"{billing['on_time_pct']:.0f} % de facturas a tiempo" if billing["on_time_pct"] is not None
                  else "Sin facturas medibles")
        if billing["overdue_debt"]:
            reason += f", deuda vencida ${billing['overdue_debt']:.2f}"
        comps["billing"] = {"score": round(score, 1), "reason": reason}
    comps["support"] = {"score": float(max(100 - 20 * support["tickets"], 0)),
                        "reason": f"{support['tickets']} ticket{'' if support['tickets'] == 1 else 's'} en el periodo"}

    weights = cfg.weights.model_dump()
    for k, c in comps.items():
        c["weight"] = weights[k]
    total_w = sum(c["weight"] for c in comps.values())
    if total_w:
        score = round(sum(c["score"] * c["weight"] for c in comps.values()) / total_w, 1)
    else:  # solo hay componentes con peso 0: se promedian por igual
        score = round(sum(c["score"] for c in comps.values()) / len(comps), 1)
    # Sin ningún dato de red (presencia, ping o SNMP) el puntaje no dice nada del servicio.
    has_network = any(k in comps for k in ("availability", "quality", "radio"))
    return {
        "score": score,
        "level": health_level(score) if has_network else "unknown",
        "components": comps,
        "missing": [k for k in HEALTH_KEYS if k not in comps],
    }


def health_level(score: float) -> str:
    return "good" if score >= 80 else "fair" if score >= 60 else "poor"


# ── todo junto ────────────────────────────────────────────────────────────────

def client_stats(db: Session, client: Client, period: Period, now: datetime | None = None,
                 cfg: ClientHealthConfig | None = None, tz: ZoneInfo | None = None) -> dict:
    now = now or datetime.now(timezone.utc)
    cfg = cfg or load_health_config(db)
    tz = tz or _local_timezone(db)
    plan = current_plan_of(db, client)
    availability, quality = presence_stats(db, client.id, period, now)
    radio = radio_stats(db, client.id, period, cfg.weak_signal_dbm)
    usage = usage_stats(db, client.id, period, plan, tz, cfg.saturation_pct)
    billing = billing_stats(db, client, period, now)
    support = support_stats(db, client.id, period, now)
    return {
        "client_id": client.id,
        "period": {"start": period.start, "end": period.end, "resolution_seconds": period.resolution},
        "timezone": str(tz),
        "plan": {"name": plan.name, "download_mbps": plan.speed_down_mbps, "upload_mbps": plan.speed_up_mbps}
        if plan else None,
        "availability": availability,
        "quality": quality,
        "radio": radio,
        "usage": usage,
        "billing": billing,
        "support": support,
        "health": health_score(availability, quality, radio, billing, support, cfg),
    }
