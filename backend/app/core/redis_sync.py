"""Clientes Redis síncronos compartidos (locks de tareas, circuit breaker de equipos)."""
import redis

from app.core.config import settings

_clients: dict[str, redis.Redis] = {}


def get_client(kind: str = "cache") -> redis.Redis:
    """kind: "cache" (descartable: breaker) o "broker" (no debe perder datos: locks de tareas)."""
    if kind not in ("cache", "broker"):
        raise ValueError(f"kind desconocido: {kind}")
    client = _clients.get(kind)
    if client is None:
        url = settings.redis_broker_url if kind == "broker" else settings.redis_cache_url
        client = _clients[kind] = redis.Redis.from_url(
            url,
            decode_responses=True,
            socket_connect_timeout=2,
            socket_timeout=2,
        )
    return client
