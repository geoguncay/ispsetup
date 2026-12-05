"""
Métricas Prometheus calculadas al hacer scrape (sin contadores por proceso, así no
hay problema con varios workers de gunicorn): estado compartido que vive en Redis.

  isp_task_queue_length{queue}   mensajes esperando en cada cola de Celery
  isp_router_circuits_open       equipos con el circuit breaker abierto (ver router_pool)
  isp_redis_up                   1 si Redis respondió durante el scrape
"""
import logging

import redis
from prometheus_client import CollectorRegistry
from prometheus_client.core import GaugeMetricFamily

from app.core import redis_sync
from app.workers.policy import ALL_QUEUES

logger = logging.getLogger(__name__)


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


def build_registry() -> CollectorRegistry:
    registry = CollectorRegistry(auto_describe=False)
    registry.register(StateCollector())
    return registry
