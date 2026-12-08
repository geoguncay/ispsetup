"""
Estadísticas de las interfaces configuradas de un balanceador (WAN, LAN y bridge):
agregación de las muestras, resumen por hora, retención y reporte por periodo.
"""
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import BigInteger, Integer, and_, case, cast, delete, func, select
from sqlalchemy.orm import Session

from app.models.load_balancer import LoadBalancer
from app.models.load_balancer_interface_hourly import LoadBalancerInterfaceHourly as Hourly
from app.models.load_balancer_interface_sample import LoadBalancerInterfaceSample as Sample
from app.models.load_balancer_port_event import LoadBalancerPortEvent
from app.models.system_settings import SystemSettings
from app.schemas.load_balancer import normalize_network_config

SAMPLE_INTERVAL_SECONDS = 5
# Si entre dos muestras pasa más tiempo, la diferencia de contadores no se reparte
# (sería atribuir a un instante el consumo de todo el hueco).
MAX_COUNTER_GAP_SECONDS = 300
RAW_RETENTION_DAYS = 7
HOURLY_RETENTION_DAYS = 365
MAX_CUSTOM_RANGE_DAYS = 366
MAX_OUTAGE_ROWS = 50


@dataclass
class Aggregate:
    """Muestras de una interfaz sumadas en un intervalo."""
    interface: str
    start: datetime
    samples: int = 0
    running: int = 0
    disabled: int = 0
    rx_bytes: int = 0
    tx_bytes: int = 0
    rx_rate_sum: int = 0
    tx_rate_sum: int = 0
    rx_rate_max: int = 0
    tx_rate_max: int = 0
    rx_peak_at: datetime | None = None
    tx_peak_at: datetime | None = None

    def add(self, other: "Aggregate") -> None:
        self.samples += other.samples
        self.running += other.running
        self.disabled += other.disabled
        self.rx_bytes += other.rx_bytes
        self.tx_bytes += other.tx_bytes
        self.rx_rate_sum += other.rx_rate_sum
        self.tx_rate_sum += other.tx_rate_sum
        if self.rx_peak_at is None or other.rx_rate_max > self.rx_rate_max:
            self.rx_rate_max, self.rx_peak_at = other.rx_rate_max, other.rx_peak_at or other.start
        if self.tx_peak_at is None or other.tx_rate_max > self.tx_rate_max:
            self.tx_rate_max, self.tx_peak_at = other.tx_rate_max, other.tx_peak_at or other.start


def _utc(value: datetime) -> datetime:
    """SQLite devuelve fechas sin zona: se guardaron en UTC."""
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)


def floor_hour(value: datetime) -> datetime:
    return value.replace(minute=0, second=0, microsecond=0)


def _bucket_of(timestamp_epoch: float, size: int) -> datetime:
    return datetime.fromtimestamp(int(timestamp_epoch // size) * size, tz=timezone.utc)


def aggregate_samples(
    db: Session, load_balancer_id: uuid.UUID, start: datetime, end: datetime,
    bucket_seconds: int, interfaces: list[str] | None = None,
) -> list[Aggregate]:
    """Agrupa las muestras crudas de [start, end) en intervalos de `bucket_seconds`."""
    epoch = func.extract("epoch", Sample.timestamp)
    window = {"partition_by": Sample.interface_name, "order_by": Sample.timestamp}
    filters = [
        Sample.load_balancer_id == load_balancer_id,
        # Margen hacia atrás para tener la muestra anterior a la primera del periodo.
        Sample.timestamp >= start - timedelta(seconds=MAX_COUNTER_GAP_SECONDS),
        Sample.timestamp < end,
    ]
    if interfaces is not None:
        filters.append(Sample.interface_name.in_(interfaces))

    if db.get_bind().dialect.name == "sqlite":
        bucket = cast(epoch, Integer) // bucket_seconds
    else:
        bucket = cast(func.floor(epoch / bucket_seconds), BigInteger)

    inner = select(
        Sample.interface_name.label("interface"),
        Sample.timestamp.label("ts"),
        bucket.label("bucket"),
        case((Sample.running.is_(True), 1), else_=0).label("running"),
        case((Sample.disabled.is_(True), 1), else_=0).label("disabled"),
        Sample.rx_rate.label("rx_rate"),
        Sample.tx_rate.label("tx_rate"),
        (Sample.rx_bytes - func.lag(Sample.rx_bytes).over(**window)).label("rx_delta"),
        (Sample.tx_bytes - func.lag(Sample.tx_bytes).over(**window)).label("tx_delta"),
        (epoch - func.lag(epoch).over(**window)).label("gap"),
    ).where(*filters).subquery()

    def consumed(delta):
        # Un salto negativo es un reinicio del contador, no consumo.
        return func.sum(case((and_(delta > 0, inner.c.gap <= MAX_COUNTER_GAP_SECONDS), delta), else_=0))

    query = (
        select(
            inner.c.interface, inner.c.bucket, func.count(),
            func.sum(inner.c.running), func.sum(inner.c.disabled),
            consumed(inner.c.rx_delta), consumed(inner.c.tx_delta),
            func.sum(inner.c.rx_rate), func.sum(inner.c.tx_rate),
            func.max(inner.c.rx_rate), func.max(inner.c.tx_rate),
        )
        .where(inner.c.ts >= start)
        .group_by(inner.c.interface, inner.c.bucket)
        .order_by(inner.c.interface, inner.c.bucket)
    )
    result = []
    for name, index, *values in db.execute(query):
        begin = datetime.fromtimestamp(int(index) * bucket_seconds, tz=timezone.utc)
        result.append(Aggregate(name, begin, *(int(v or 0) for v in values)))
    return result


def _read_hourly(
    db: Session, load_balancer_id: uuid.UUID, start: datetime, end: datetime, interfaces: list[str],
) -> list[Aggregate]:
    rows = db.query(Hourly).filter(
        Hourly.load_balancer_id == load_balancer_id,
        Hourly.interface_name.in_(interfaces),
        Hourly.hour >= start,
        Hourly.hour < end,
    ).order_by(Hourly.interface_name, Hourly.hour).all()
    return [
        Aggregate(
            row.interface_name, _utc(row.hour), row.samples, row.running_samples, row.disabled_samples,
            row.rx_bytes, row.tx_bytes, row.rx_rate_avg * row.samples, row.tx_rate_avg * row.samples,
            row.rx_rate_max, row.tx_rate_max,
        )
        for row in rows
    ]


# ── Resumen y retención ─────────────────────────────────────────────────────

def rollup_load_balancer(db: Session, load_balancer_id: uuid.UUID, now: datetime) -> int:
    """
    Resume por hora las muestras pendientes (incluida la hora en curso, que se recalcula
    en cada ejecución). Solo reemplaza las horas para las que hay muestras, de modo que
    una hora cuyo detalle ya se borró nunca se pierde. Devuelve las filas escritas.
    """
    first, last = db.execute(
        select(func.min(Sample.timestamp), func.max(Sample.timestamp))
        .where(Sample.load_balancer_id == load_balancer_id)
    ).one()
    if first is None:
        return 0

    rolled = db.query(func.max(Hourly.hour)).filter(Hourly.load_balancer_id == load_balancer_id).scalar()
    start = floor_hour(_utc(first))
    if rolled is not None:
        start = max(start, _utc(rolled) - timedelta(hours=1))
    end = min(now, _utc(last) + timedelta(seconds=1))

    written = 0
    while start < end:
        chunk_end = min(start + timedelta(days=1), end)
        aggregates = aggregate_samples(db, load_balancer_id, start, chunk_end, 3600)
        for hour in {a.start for a in aggregates}:
            db.execute(delete(Hourly).where(Hourly.load_balancer_id == load_balancer_id, Hourly.hour == hour))
        db.add_all([
            Hourly(
                load_balancer_id=load_balancer_id, interface_name=a.interface, hour=a.start,
                samples=a.samples, running_samples=a.running, disabled_samples=a.disabled,
                rx_bytes=a.rx_bytes, tx_bytes=a.tx_bytes,
                rx_rate_avg=a.rx_rate_sum // a.samples, tx_rate_avg=a.tx_rate_sum // a.samples,
                rx_rate_max=a.rx_rate_max, tx_rate_max=a.tx_rate_max,
            )
            for a in aggregates
        ])
        db.commit()
        written += len(aggregates)
        start += timedelta(days=1)
    return written


def purge_old_data(db: Session, load_balancer_id: uuid.UUID, now: datetime) -> None:
    """Borra detalle y resúmenes vencidos. Llamar solo después de un resumen exitoso."""
    # Alineado a la hora: nunca queda una hora a medias que pudiera recalcularse mal.
    raw_cutoff = floor_hour(now - timedelta(days=RAW_RETENTION_DAYS))
    db.execute(delete(Sample).where(Sample.load_balancer_id == load_balancer_id, Sample.timestamp < raw_cutoff))
    db.execute(delete(Hourly).where(
        Hourly.load_balancer_id == load_balancer_id,
        Hourly.hour < now - timedelta(days=HOURLY_RETENTION_DAYS),
    ))
    db.commit()


# ── Reporte por periodo ─────────────────────────────────────────────────────

class StatsRangeError(ValueError):
    pass


def configured_interfaces(lb: LoadBalancer) -> list[dict]:
    """
    Interfaces configuradas con su papel ('wan', 'lan' o 'bridge'). `counted_in_total` marca
    las que se suman: cada WAN y la interfaz principal de cada LAN, para no contar dos veces.
    """
    result: dict[str, dict] = {}

    def add(name: str, role: str, label: str | None, counted: bool) -> None:
        result.setdefault(name, {"name": name, "role": role, "label": label, "counted_in_total": counted})

    for link in lb.wan_links or []:
        add(link["interface"], "wan", link.get("name"), True)

    link_names = {l["interface"]: l.get("name") for l in lb.lan_links or []}
    lans = (normalize_network_config(lb.network_config) or {}).get("lans") or []
    if not lans:
        for name, label in link_names.items():
            add(name, "lan", label, True)
        return list(result.values())

    def main_interface(lan: dict) -> str:
        if lan["use_bridge"]:
            return lan["bridge_name"]
        return f"vlan{lan['vlan_id']}" if lan["vlan_id"] else lan["interfaces"][0]

    untagged = [lan for lan in lans if not lan["vlan_id"]]
    owner = {port: lan["bridge_name"] for lan in untagged if lan["use_bridge"] for port in lan["interfaces"]}
    untagged_main = {main_interface(lan) for lan in untagged}
    for lan in lans:
        name = main_interface(lan)
        # Una VLAN montada sobre otra LAN ya viaja en los contadores de esa LAN.
        nested = bool(lan["vlan_id"]) and any(owner.get(p, p) in untagged_main for p in lan["interfaces"])
        add(name, "bridge" if lan["use_bridge"] else "lan", lan["name"] or link_names.get(name), not nested)
    for lan in lans:
        for port in lan["interfaces"]:
            add(port, "lan", None, False)
    return list(result.values())


def _local_timezone(db: Session) -> ZoneInfo:
    row = db.query(SystemSettings.loc_timezone).first()
    try:
        return ZoneInfo((row[0] if row else None) or "UTC")
    except (ZoneInfoNotFoundError, ValueError):
        return ZoneInfo("UTC")


def resolve_period(
    range_name: str, now: datetime, local: ZoneInfo,
    start: datetime | None = None, end: datetime | None = None,
) -> tuple[datetime, datetime, int, str]:
    """Devuelve (inicio, fin, segundos por punto, origen 'raw' | 'hourly')."""
    fixed = {
        "1h": (timedelta(hours=1), 60, "raw"),
        "24h": (timedelta(hours=24), 600, "raw"),
        "7d": (timedelta(days=7), 3600, "hourly"),
        "30d": (timedelta(days=30), 21600, "hourly"),
    }
    if range_name in fixed:
        span, bucket, source = fixed[range_name]
        begin = now - span
        return (floor_hour(begin) if source == "hourly" else begin), now, bucket, source

    if range_name == "month":
        start = now.astimezone(local).replace(day=1, hour=0, minute=0, second=0, microsecond=0)
        end = now
    if start is None or end is None:
        raise StatsRangeError("El periodo personalizado necesita fecha de inicio y de fin")
    start, end = _utc(start), min(_utc(end), now)
    span = end - start
    if span <= timedelta(0):
        raise StatsRangeError("La fecha de inicio debe ser anterior a la de fin")
    if span > timedelta(days=MAX_CUSTOM_RANGE_DAYS):
        raise StatsRangeError(f"El periodo no puede superar {MAX_CUSTOM_RANGE_DAYS} días")

    has_raw = start >= now - timedelta(days=RAW_RETENTION_DAYS)
    if span <= timedelta(hours=2) and has_raw:
        return start, end, 60, "raw"
    if span <= timedelta(hours=48) and has_raw:
        return start, end, 600, "raw"
    if span <= timedelta(days=8):
        bucket = 3600
    elif span <= timedelta(days=62):
        bucket = 21600
    else:
        bucket = 86400
    return floor_hour(start), end, bucket, "hourly"


def _consumption_slots(start: datetime, end: datetime, unit: str, local: ZoneInfo) -> list[datetime]:
    """Todas las horas o días (locales) del periodo, tengan datos o no."""
    slots: list[datetime] = []
    if unit == "hour":
        current = floor_hour(start)
        while current < end:
            slots.append(current)
            current += timedelta(hours=1)
        return slots
    day = start.astimezone(local).date()
    while (midnight := datetime.combine(day, datetime.min.time(), tzinfo=local)) < end:
        slots.append(midnight)
        day += timedelta(days=1)
    return slots


def _outage_list(
    db: Session, load_balancer_id: uuid.UUID, names: list[str], start: datetime, end: datetime,
) -> list[dict]:
    """
    Caídas del periodo, la más reciente primero. `ended_at` None = no se registró la
    recuperación (sigue caído, o el equipo dejó de responder).
    """
    events = db.query(LoadBalancerPortEvent).filter(
        LoadBalancerPortEvent.load_balancer_id == load_balancer_id,
        LoadBalancerPortEvent.interface_name.in_(names),
        LoadBalancerPortEvent.event_type.in_(("link_down", "link_up")),
        LoadBalancerPortEvent.created_at >= start,
        LoadBalancerPortEvent.created_at < end,
    ).order_by(LoadBalancerPortEvent.created_at).all()

    outages: list[dict] = []
    open_by_interface: dict[str, dict] = {}
    for event in events:
        at = _utc(event.created_at)
        if event.event_type == "link_down":
            outage = {"interface": event.interface_name, "started_at": at, "ended_at": None, "duration_seconds": None}
            open_by_interface[event.interface_name] = outage
            outages.append(outage)
            continue
        outage = open_by_interface.pop(event.interface_name, None)
        if outage is None:  # la caída empezó antes del periodo
            began = at - timedelta(seconds=event.duration_seconds) if event.duration_seconds is not None else None
            outage = {"interface": event.interface_name, "started_at": began, "ended_at": None, "duration_seconds": None}
            outages.append(outage)
        outage["ended_at"] = at
        outage["duration_seconds"] = event.duration_seconds
    outages.sort(key=lambda o: o["ended_at"] or o["started_at"], reverse=True)
    return outages[:MAX_OUTAGE_ROWS]


def build_stats(
    db: Session, lb: LoadBalancer, range_name: str, now: datetime,
    start: datetime | None = None, end: datetime | None = None,
) -> dict:
    """
    Reporte del periodo. "Descarga" significa lo mismo en todas las interfaces: en WAN es
    lo que el puerto recibe (rx) y en LAN/bridge lo que envía a los clientes (tx).
    Los intervalos sin muestras no aparecen (hueco, no cero).
    """
    local = _local_timezone(db)
    start, end, bucket_seconds, source = resolve_period(range_name, now, local, start, end)
    interfaces = configured_interfaces(lb)
    names = [item["name"] for item in interfaces]

    if source == "raw":
        rows = aggregate_samples(db, lb.id, start, end, bucket_seconds, names)
    else:
        rows = _read_hourly(db, lb.id, start, end, names)

    outages = dict(db.query(LoadBalancerPortEvent.interface_name, func.count()).filter(
        LoadBalancerPortEvent.load_balancer_id == lb.id,
        LoadBalancerPortEvent.event_type == "link_down",
        LoadBalancerPortEvent.created_at >= start,
        LoadBalancerPortEvent.created_at < end,
    ).group_by(LoadBalancerPortEvent.interface_name).all())

    unit = "hour" if end - start <= timedelta(hours=48) else "day"
    consumption: dict[datetime, dict] = {slot: {} for slot in _consumption_slots(start, end, unit, local)}
    expected = max(1, (end - start).total_seconds() / SAMPLE_INTERVAL_SECONDS)

    report = []
    for item in interfaces:
        name = item["name"]
        # (propio, ajeno): qué contador es "descarga" según el papel de la interfaz.
        down, up = ("rx", "tx") if item["role"] == "wan" else ("tx", "rx")
        total = Aggregate(name, start)
        series: dict[datetime, Aggregate] = {}
        for row in (r for r in rows if r.interface == name):
            total.add(row)
            point = _bucket_of(row.start.timestamp(), bucket_seconds)
            series.setdefault(point, Aggregate(name, point)).add(row)

            if unit == "hour":
                period = floor_hour(row.start)
            else:
                period = row.start.astimezone(local).replace(hour=0, minute=0, second=0, microsecond=0)
            slot = consumption.setdefault(period, {}).setdefault(name, {"download_bytes": 0, "upload_bytes": 0})
            slot["download_bytes"] += getattr(row, f"{down}_bytes")
            slot["upload_bytes"] += getattr(row, f"{up}_bytes")

        enabled = total.samples - total.disabled
        report.append({
            **item,
            "download_bytes": getattr(total, f"{down}_bytes"),
            "upload_bytes": getattr(total, f"{up}_bytes"),
            "download_avg_bps": getattr(total, f"{down}_rate_sum") // total.samples if total.samples else None,
            "upload_avg_bps": getattr(total, f"{up}_rate_sum") // total.samples if total.samples else None,
            "download_peak_bps": getattr(total, f"{down}_rate_max") if total.samples else None,
            "upload_peak_bps": getattr(total, f"{up}_rate_max") if total.samples else None,
            "download_peak_at": getattr(total, f"{down}_peak_at"),
            "upload_peak_at": getattr(total, f"{up}_peak_at"),
            # Disponibilidad sobre el tiempo con datos y el puerto habilitado.
            "availability_pct": round(total.running * 100 / enabled, 2) if enabled else None,
            "down_seconds": (enabled - total.running) * SAMPLE_INTERVAL_SECONDS,
            "coverage_pct": round(min(100.0, total.samples * 100 / expected), 1),
            "outages": outages.get(name, 0),
            "series": [
                {
                    "timestamp": point,
                    "download_bps": getattr(agg, f"{down}_rate_sum") // agg.samples,
                    "upload_bps": getattr(agg, f"{up}_rate_sum") // agg.samples,
                }
                for point, agg in sorted(series.items())
            ],
        })

    return {
        "range": range_name,
        "start": start,
        "end": end,
        "bucket_seconds": bucket_seconds,
        "source": source,
        "interfaces": report,
        "totals": _totals(report),
        "wan_share": _wan_share(lb, report),
        "outages": _outage_list(db, lb.id, names, start, end),
        "consumption": {
            "unit": unit,
            "buckets": [{"timestamp": key, "interfaces": value} for key, value in sorted(consumption.items())],
        },
    }


def _totals(report: list[dict]) -> dict:
    """WAN y LAN por separado, solo con las interfaces que no repiten tráfico."""
    groups = {
        "wan": [i for i in report if i["role"] == "wan"],
        "lan": [i for i in report if i["role"] != "wan" and i["counted_in_total"]],
    }
    return {
        group: {key: sum(i[key] for i in items) for key in ("download_bytes", "upload_bytes")}
        for group, items in groups.items()
    }


def _wan_share(lb: LoadBalancer, report: list[dict]) -> list[dict]:
    """Participación real de cada WAN frente a la configurada (peso PCC o prioridad)."""
    links = lb.wan_links or []
    used = {i["name"]: i["download_bytes"] + i["upload_bytes"] for i in report if i["role"] == "wan"}
    total_used = sum(used.values())
    total_weight = sum(max(1, link.get("weight") or 1) for link in links)
    is_pcc = (lb.algorithm or "pcc") == "pcc"
    return [
        {
            "interface": link["interface"],
            "label": link.get("name"),
            "weight": link.get("weight") if is_pcc else None,
            "priority": None if is_pcc else link.get("priority"),
            "configured_pct": round(max(1, link.get("weight") or 1) * 100 / total_weight, 1) if is_pcc else None,
            "actual_pct": round(used.get(link["interface"], 0) * 100 / total_used, 1) if total_used else None,
        }
        for link in links
    ]
