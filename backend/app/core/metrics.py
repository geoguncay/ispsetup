"""
Métricas Prometheus calculadas al hacer scrape (sin contadores por proceso, así no
hay problema con varios workers de gunicorn): estado compartido que vive en Redis.

  isp_task_queue_length{queue}   mensajes esperando en cada cola de Celery
  isp_router_circuits_open       equipos con el circuit breaker abierto (ver router_pool)
  isp_redis_up                   1 si Redis respondió durante el scrape

Almacenamiento de tráfico (Fase 5 de docs/PLAN_ALMACENAMIENTO_TRAFICO.md), ver
`app/services/traffic_metrics.py`:
  isp_traffic_ingest_{rows,ticks,failed_ticks,flushes}_total{source}   contadores de ingesta
  isp_traffic_ingest_flush_seconds_total{source}                         tiempo acumulado de volcado
  isp_traffic_last_ingest_timestamp_seconds{source}                      último volcado (epoch)
  isp_traffic_rollup_lag_seconds{resolution}                             retraso del rollup
  isp_traffic_partitions{table}, isp_traffic_partition_bytes{table}
  isp_traffic_next_partition_present{table}                              0 = falta el mes siguiente
  isp_traffic_expired_partitions_pending{table}                          particiones por purgar
  isp_traffic_db_scrape_ok                                               1 si la consulta a la base funcionó
"""
import logging
import time

import redis
from prometheus_client import CollectorRegistry
from prometheus_client.core import CounterMetricFamily, GaugeMetricFamily

from app.core import database, redis_sync
from app.services import traffic_metrics
from app.workers.policy import ALL_QUEUES

logger = logging.getLogger(__name__)


# La parte de base de datos se cachea: un scrape cada pocos segundos no debe consultar
# pg_inherits / pg_total_relation_size cada vez.
DB_CACHE_SECONDS = 60
_db_cache: dict = {"at": 0.0, "snapshot": None}


def _db_snapshot():
    if _db_cache["snapshot"] is not None and time.monotonic() - _db_cache["at"] < DB_CACHE_SECONDS:
        return _db_cache["snapshot"]
    db = database.SessionLocal()
    try:
        snapshot = traffic_metrics.snapshot_db(db)
    finally:
        db.close()
    _db_cache.update(at=time.monotonic(), snapshot=snapshot)
    return snapshot


class StateCollector:
    def collect(self):
        queues = GaugeMetricFamily("isp_task_queue_length", "Mensajes pendientes por cola de Celery", labels=["queue"])
        circuits = GaugeMetricFamily("isp_router_circuits_open", "Equipos con circuit breaker abierto")
        up = GaugeMetricFamily("isp_redis_up", "Redis respondió durante el scrape")
        try:
            broker = redis_sync.get_client("broker")
            for name in ALL_QUEUES:
                queues.add_metric([name], broker.llen(name))
            cache = redis_sync.get_client("cache")
            circuits.add_metric([], sum(1 for _ in cache.scan_iter("router:cb:*:open", count=500)))
            up.add_metric([], 1)
        except redis.RedisError as exc:
            logger.warning("Scrape de métricas sin Redis: %s", exc)
            up.add_metric([], 0)
        yield queues
        yield circuits
        yield up
        yield from self._traffic()

    def _traffic(self):
        counters = {
            "rows": CounterMetricFamily("isp_traffic_ingest_rows", "Filas de tráfico insertadas", labels=["source"]),
            "ticks": CounterMetricFamily("isp_traffic_ingest_ticks", "Latidos de sondeo registrados", labels=["source"]),
            "failed_ticks": CounterMetricFamily("isp_traffic_ingest_failed_ticks", "Latidos con fallo", labels=["source"]),
            "flushes": CounterMetricFamily("isp_traffic_ingest_flushes", "Volcados a la base", labels=["source"]),
            "flush_ms": CounterMetricFamily("isp_traffic_ingest_flush_seconds", "Segundos acumulados volcando", labels=["source"]),
        }
        last = GaugeMetricFamily("isp_traffic_last_ingest_timestamp_seconds", "Epoch del último volcado", labels=["source"])
        try:
            cache = redis_sync.get_client("cache")
            for source in (traffic_metrics.SOURCE_POLL, traffic_metrics.SOURCE_NETFLOW):
                data = traffic_metrics.read_ingest(cache, source)
                if not data:
                    continue
                for name, family in counters.items():
                    value = data.get(name, 0.0)
                    family.add_metric([source], value / 1000 if name == "flush_ms" else value)
                last.add_metric([source], data.get("last_ts", 0.0))
        except redis.RedisError:
            pass  # isp_redis_up ya lo refleja
        yield from counters.values()
        yield last

        lag = GaugeMetricFamily("isp_traffic_rollup_lag_seconds", "Retraso de la marca de agua del rollup", labels=["resolution"])
        parts = GaugeMetricFamily("isp_traffic_partitions", "Particiones de la tabla", labels=["table"])
        size = GaugeMetricFamily("isp_traffic_partition_bytes", "Tamaño de la partición del mes en curso", labels=["table"])
        nxt = GaugeMetricFamily("isp_traffic_next_partition_present", "1 si existe la partición del mes siguiente", labels=["table"])
        pending = GaugeMetricFamily("isp_traffic_expired_partitions_pending", "Particiones vencidas aún sin purgar", labels=["table"])
        ok = GaugeMetricFamily("isp_traffic_db_scrape_ok", "La consulta de estado de tráfico a la base funcionó")
        try:
            snap = _db_snapshot()
            for label, seconds in snap.rollup_lag_seconds.items():
                lag.add_metric([label], seconds)
            for table, count in snap.partition_count.items():
                parts.add_metric([table], count)
            for table, value in snap.partition_bytes.items():
                size.add_metric([table], value)
            for table, present in snap.next_month_present.items():
                nxt.add_metric([table], 1 if present else 0)
            for table, count in snap.expired_pending.items():
                pending.add_metric([table], count)
            ok.add_metric([], 1)
        except Exception as exc:
            logger.warning("Scrape de métricas de tráfico sin base de datos: %s", exc)
            ok.add_metric([], 0)
        for family in (lag, parts, size, nxt, pending, ok):
            yield family


def build_registry() -> CollectorRegistry:
    registry = CollectorRegistry(auto_describe=False)
    registry.register(StateCollector())
    return registry
