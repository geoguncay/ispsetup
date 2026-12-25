"""Historial de recursos y latencia de un equipo RouterOS (router o balanceador): muestreo por API y lectura agrupada."""
import logging
import math
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.models.load_balancer_resource_sample import LoadBalancerResourceSample
from app.models.router_resource_sample import RETENTION_DAYS, RouterResourceSample
from app.services import traffic_rollups
from app.services.router.client_presence import jitter, parse_rtt
from app.services.router.router_pool import router_pool

logger = logging.getLogger(__name__)

RS = RouterResourceSample
LBRS = LoadBalancerResourceSample
# Segundos por punto de la gráfica según el periodo (máx. ~300 puntos).
BIN_SECONDS = {"1h": 60, "24h": 300, "7d": 3600, "30d": 4 * 3600}
# Segundos por barra del gráfico compacto de latencia (~60-180 barras en todo el periodo).
# El worker muestrea cada 60 s: la barra debe ser de 60 s o más. Con barras de 30 s, la mitad
# quedaba sin muestra y dos barras del mismo minuto se veían con la misma hora en el tooltip.
LATENCY_BAR_SECONDS = {"1h": 60, "24h": 600, "7d": 3600, "30d": 4 * 3600}
PERIOD_DELTA = {"1h": timedelta(hours=1), "24h": timedelta(hours=24), "7d": timedelta(days=7), "30d": timedelta(days=30)}
TEMPERATURE_NAMES = ("cpu-temperature", "temperature", "board-temperature")
PING_COUNT = 3


def _as_int(value: Any) -> int | None:
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _as_float(value: Any) -> float | None:
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def resolve_ping_target(device: Any) -> str:
    """Destino de ping definido en el formulario de agregar/editar del equipo (ping_target -> 1.1.1.1)."""
    direct = (getattr(device, "ping_target", None) or "").strip()
    return direct or "1.1.1.1"


def measure_ping(api: Any, target: str) -> tuple[float | None, int | None, float | None]:
    """Ping rápido desde RouterOS hacia `target`: (latency_ms, packet_loss_pct, jitter_ms)."""
    rows = None
    for path, interval in (("/ping", "0.2"), ("/tool/ping", "0.2s")):
        try:
            rows = list(api(path, address=target, count=str(PING_COUNT), interval=interval))
            break
        except Exception:
            continue
    if rows is None:
        return None, None, None
    if not rows:
        return None, 100, None

    times = [t for r in rows if (t := parse_rtt(r.get("time"))) is not None]
    jitter_ms = jitter(times)
    summary = next((r for r in reversed(rows) if r.get("packet-loss") is not None), None)
    if summary is not None:
        loss = _as_int(summary.get("packet-loss"))
        loss_pct = max(0, min(100, loss if loss is not None else 0))
        avg_rtt = parse_rtt(summary.get("avg-rtt")) if loss_pct < 100 else None
        if avg_rtt is None and times:
            avg_rtt = round(sum(times) / len(times), 2)
        return (round(avg_rtt, 2) if avg_rtt is not None else None), loss_pct, jitter_ms

    loss_pct = max(0, 100 - int(round(100 * len(times) / PING_COUNT)))
    avg_rtt = round(sum(times) / len(times), 2) if times else None
    return avg_rtt, loss_pct, jitter_ms


def read_sample(api) -> dict:
    """Lee recursos, temperatura y carga de sesiones/leases. Lo que el equipo no tenga queda en None."""
    resource = (list(api("/system/resource/print")) or [{}])[0]
    sample: dict[str, Any] = {
        "cpu_load": _as_int(resource.get("cpu-load")),
        "free_memory": _as_int(resource.get("free-memory")),
        "total_memory": _as_int(resource.get("total-memory")),
        "free_disk": _as_int(resource.get("free-hdd-space")),
        "total_disk": _as_int(resource.get("total-hdd-space")),
        "temperature": None, "pppoe_sessions": None, "dhcp_leases": None,
    }
    try:
        readings = {row.get("name"): row.get("value") for row in api("/system/health/print")}
        for name in TEMPERATURE_NAMES:
            if name in readings:
                sample["temperature"] = _as_float(readings[name])
                break
    except Exception:  # equipos sin sensores
        pass
    try:
        sample["pppoe_sessions"] = len(list(api("/ppp/active/print")))
    except Exception:
        pass
    try:
        sample["dhcp_leases"] = sum(1 for row in api("/ip/dhcp-server/lease/print") if row.get("status") == "bound")
    except Exception:
        pass
    return sample


def collect(device: Any) -> dict | None:
    """Una muestra del equipo (Router o LoadBalancer), incluyendo ping al target, o None si no responde."""
    target = resolve_ping_target(device)
    try:
        with router_pool.connect_to(device) as api:
            sample = read_sample(api)
            latency_ms, packet_loss, jitter_ms = measure_ping(api, target)
            sample["latency_ms"] = latency_ms
            sample["packet_loss"] = packet_loss
            sample["jitter_ms"] = jitter_ms
            sample["ping_target"] = target
            return sample
    except Exception as exc:
        logger.debug("Sin muestra de recursos de %s: %s", device.name, exc)
        return None


def purge_old(db: Session, now: datetime) -> int:
    cutoff = now - timedelta(days=RETENTION_DAYS)
    deleted_routers = db.query(RS).filter(RS.timestamp < cutoff).delete(synchronize_session=False)
    deleted_lbs = db.query(LBRS).filter(LBRS.timestamp < cutoff).delete(synchronize_session=False)
    db.commit()
    return deleted_routers + deleted_lbs


def _memory_pct(free: int | None, total: int | None) -> float | None:
    return round((total - free) * 100 / total, 1) if free is not None and total else None


def _build_latency_report(
    db: Session,
    sample_model: Any,
    id_column: Any,
    device_id: uuid.UUID,
    period: str,
    start: datetime,
    now: datetime,
    last: Any,
    target: str,
) -> dict:
    bar_seconds = LATENCY_BAR_SECONDS[period]
    bar_bucket = traffic_rollups.bucket_expr(db, sample_model.timestamp, bar_seconds)
    target_filter = (
        or_(sample_model.ping_target == target, sample_model.ping_target.is_(None))
        if target == "1.1.1.1"
        else (sample_model.ping_target == target)
    )

    bar_rows = db.execute(
        select(
            bar_bucket,
            func.avg(sample_model.latency_ms),
            func.min(sample_model.latency_ms),
            func.max(sample_model.latency_ms),
            func.avg(sample_model.packet_loss),
            func.avg(sample_model.jitter_ms),
        )
        .where(
            id_column == device_id,
            sample_model.timestamp >= start,
            sample_model.timestamp <= now,
            target_filter,
            (sample_model.latency_ms.is_not(None)) | (sample_model.packet_loss.is_not(None)),
        )
        .group_by(bar_bucket)
        .order_by(bar_bucket)
    ).all()

    by_epoch: dict[int, dict[str, Any]] = {}
    min_vals: list[float] = []
    max_vals: list[float] = []
    loss_vals: list[float] = []
    for raw_at, avg_ms, min_ms, max_ms, avg_loss, avg_jitter in bar_rows:
        dt = traffic_rollups.aware(traffic_rollups._to_dt(raw_at))
        slot = int(math.floor(dt.timestamp() / bar_seconds) * bar_seconds)
        if min_ms is not None:
            min_vals.append(float(min_ms))
        if max_ms is not None:
            max_vals.append(float(max_ms))
        if avg_loss is not None:
            loss_vals.append(float(avg_loss))
        by_epoch[slot] = {
            "ms": round(float(avg_ms), 1) if avg_ms is not None else None,
            "max_ms": round(float(max_ms), 1) if max_ms is not None else None,
            "loss_pct": round(float(avg_loss)) if avg_loss is not None else None,
            "jitter_ms": round(float(avg_jitter), 1) if avg_jitter is not None else None,
        }

    start_slot = int(math.floor(start.timestamp() / bar_seconds) * bar_seconds)
    end_epoch = int(now.timestamp())
    bars = []
    at_epoch = start_slot
    while at_epoch <= end_epoch:
        found = by_epoch.get(at_epoch)
        bars.append({
            "at": datetime.fromtimestamp(at_epoch, tz=UTC),
            "ms": found["ms"] if found else None,
            "max_ms": found["max_ms"] if found else None,
            "loss_pct": found["loss_pct"] if found else None,
            "jitter_ms": found["jitter_ms"] if found else None,
        })
        at_epoch += bar_seconds

    last_matches_target = (
        last is not None
        and (
            getattr(last, "ping_target", None) == target
            or (getattr(last, "ping_target", None) is None and target == "1.1.1.1")
        )
    )
    last_for_target = (
        last
        if last_matches_target
        else (
            db.query(sample_model)
            .filter(id_column == device_id, target_filter)
            .order_by(sample_model.timestamp.desc())
            .first()
        )
    )

    current_ms = (
        round(float(last_for_target.latency_ms), 1)
        if last_for_target is not None and getattr(last_for_target, "latency_ms", None) is not None
        else None
    )
    current_loss = (
        int(last_for_target.packet_loss)
        if last_for_target is not None and getattr(last_for_target, "packet_loss", None) is not None
        else (round(sum(loss_vals) / len(loss_vals)) if loss_vals else None)
    )
    current_jitter = (
        round(float(last_for_target.jitter_ms), 1)
        if last_for_target is not None and getattr(last_for_target, "jitter_ms", None) is not None
        else None
    )
    return {
        "target": target,
        "bar_seconds": bar_seconds,
        "current_ms": current_ms,
        "current_jitter_ms": current_jitter,
        "min_ms": round(min(min_vals), 1) if min_vals else current_ms,
        "max_ms": round(max(max_vals), 1) if max_vals else current_ms,
        "loss_pct": current_loss,
        "bars": bars,
    }


# Como MikroDash: si alguien mira la ficha, la muestra se refresca bajo demanda en vez de
# esperar al minuto. Se encola como mucho una muestra cada LIVE_SAMPLE_MAX_AGE segundos.
LIVE_SAMPLE_MAX_AGE = timedelta(seconds=10)


def request_fresh_sample(db: Session, kind: str, sample_model: Any, id_column: Any, device_id: uuid.UUID) -> None:
    """Encola un muestreo inmediato si la última muestra del equipo tiene más de LIVE_SAMPLE_MAX_AGE."""
    from app.workers.router_resources import enqueue_device_resource_sample

    last = db.query(sample_model.timestamp).filter(id_column == device_id).order_by(sample_model.timestamp.desc()).limit(1).scalar()
    now = datetime.now(UTC)
    if last is not None and last.tzinfo is None:
        last = last.replace(tzinfo=UTC)
    if last is None or now - last > LIVE_SAMPLE_MAX_AGE:
        enqueue_device_resource_sample(kind, device_id)


def _read_device_resources(
    db: Session,
    sample_model: Any,
    id_column: Any,
    device_id: uuid.UUID,
    period: str,
    now: datetime | None = None,
    target: str = "1.1.1.1",
) -> dict:
    """Valores actuales, resumen del periodo, serie agrupada de recursos y barras de latencia."""
    now = now or datetime.now(UTC)
    start = now - PERIOD_DELTA[period]
    seconds = BIN_SECONDS[period]
    bucket = traffic_rollups.bucket_expr(db, sample_model.timestamp, seconds)
    mem_pct = (sample_model.total_memory - sample_model.free_memory) * 100.0 / func.nullif(sample_model.total_memory, 0)

    rows = db.execute(
        select(
            bucket,
            func.avg(sample_model.cpu_load),
            func.max(sample_model.cpu_load),
            func.avg(mem_pct),
            func.max(sample_model.temperature),
            func.max(sample_model.pppoe_sessions),
            func.max(sample_model.dhcp_leases),
            func.count(),
        )
        .where(id_column == device_id, sample_model.timestamp >= start, sample_model.timestamp <= now)
        .group_by(bucket)
        .order_by(bucket)
    ).all()
    series = [{
        "at": traffic_rollups.aware(traffic_rollups._to_dt(at)),
        "cpu_avg": round(cpu_avg, 1) if cpu_avg is not None else None,
        "cpu_max": cpu_max,
        "memory_pct": round(mem, 1) if mem is not None else None,
        "temperature": temp,
        "pppoe_sessions": ppp,
        "dhcp_leases": dhcp,
    } for at, cpu_avg, cpu_max, mem, temp, ppp, dhcp, _ in rows]

    last = db.query(sample_model).filter(id_column == device_id).order_by(sample_model.timestamp.desc()).first()
    current = None
    if last is not None:
        current = {
            "at": traffic_rollups.aware(last.timestamp),
            "cpu_load": last.cpu_load,
            "memory_pct": _memory_pct(last.free_memory, last.total_memory),
            "memory_total": last.total_memory,
            "disk_pct": _memory_pct(last.free_disk, last.total_disk),
            "disk_total": last.total_disk,
            "temperature": last.temperature,
            "pppoe_sessions": last.pppoe_sessions,
            "dhcp_leases": last.dhcp_leases,
        }

    def peak(key: str):
        values = [point[key] for point in series if point[key] is not None]
        return max(values) if values else None

    cpu_points = [p["cpu_avg"] for p in series if p["cpu_avg"] is not None]
    latency = _build_latency_report(db, sample_model, id_column, device_id, period, start, now, last, target)

    return {
        "period": period,
        "bin_seconds": seconds,
        "current": current,
        "summary": {
            "cpu_avg": round(sum(cpu_points) / len(cpu_points), 1) if cpu_points else None,
            "cpu_peak": peak("cpu_max"),
            "memory_peak": peak("memory_pct"),
            "temperature_peak": peak("temperature"),
            "pppoe_peak": peak("pppoe_sessions"),
            "dhcp_peak": peak("dhcp_leases"),
        },
        "series": series,
        "latency": latency,
    }


def read_resources(
    db: Session, router_id: uuid.UUID, period: str, now: datetime | None = None, target: str = "1.1.1.1"
) -> dict:
    return _read_device_resources(db, RS, RS.router_id, router_id, period, now, target=target)


def read_lb_resources(
    db: Session, load_balancer_id: uuid.UUID, period: str, now: datetime | None = None, target: str = "1.1.1.1"
) -> dict:
    return _read_device_resources(db, LBRS, LBRS.load_balancer_id, load_balancer_id, period, now, target=target)
