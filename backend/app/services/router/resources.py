"""Historial de recursos de un router: muestreo por API y lectura agrupada para las gráficas."""
import logging
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models.router import Router
from app.models.router_resource_sample import RETENTION_DAYS, RouterResourceSample
from app.services import traffic_rollups
from app.services.router.router_pool import router_pool

logger = logging.getLogger(__name__)

RS = RouterResourceSample
# Segundos por punto de la gráfica según el periodo (máx. ~300 puntos).
BIN_SECONDS = {"1h": 60, "24h": 300, "7d": 3600, "30d": 4 * 3600}
PERIOD_DELTA = {"1h": timedelta(hours=1), "24h": timedelta(hours=24), "7d": timedelta(days=7), "30d": timedelta(days=30)}
TEMPERATURE_NAMES = ("cpu-temperature", "temperature", "board-temperature")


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


def read_sample(api) -> dict:
    """Lee recursos, temperatura y carga de clientes. Lo que el equipo no tenga queda en None."""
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


def collect(router: Router) -> dict | None:
    """Una muestra del router, o None si no responde (el estado ya lo informa el health check)."""
    try:
        with router_pool.connect_to(router) as api:
            return read_sample(api)
    except Exception as exc:
        logger.debug("Sin muestra de recursos de %s: %s", router.name, exc)
        return None


def purge_old(db: Session, now: datetime) -> int:
    deleted = db.query(RS).filter(RS.timestamp < now - timedelta(days=RETENTION_DAYS)).delete(synchronize_session=False)
    db.commit()
    return deleted


def _memory_pct(free: int | None, total: int | None) -> float | None:
    return round((total - free) * 100 / total, 1) if free is not None and total else None


def read_resources(db: Session, router_id: uuid.UUID, period: str, now: datetime | None = None) -> dict:
    """Valores actuales, resumen del periodo y serie agrupada para graficar."""
    now = now or datetime.now(timezone.utc)
    start = now - PERIOD_DELTA[period]
    seconds = BIN_SECONDS[period]
    bucket = traffic_rollups.bucket_expr(db, RS.timestamp, seconds)
    mem_pct = (RS.total_memory - RS.free_memory) * 100.0 / func.nullif(RS.total_memory, 0)

    rows = db.execute(
        select(bucket, func.avg(RS.cpu_load), func.max(RS.cpu_load), func.avg(mem_pct), func.max(RS.temperature),
               func.max(RS.pppoe_sessions), func.max(RS.dhcp_leases), func.count())
        .where(RS.router_id == router_id, RS.timestamp >= start, RS.timestamp <= now)
        .group_by(bucket).order_by(bucket)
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

    last = db.query(RS).filter(RS.router_id == router_id).order_by(RS.timestamp.desc()).first()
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
    }
