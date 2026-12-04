"""
Exclusión entre ejecuciones de una misma tarea periódica.

`@single_instance(task_name)`: si otra ejecución de la misma tarea sigue en curso
(un tick de 5 s que tarda más, dos workers, un redelivery), esta se omite en vez de
solaparse. Lock en Redis (`SET NX EX`) con token propio: solo quien lo tomó lo libera,
y caduca solo por si el proceso muere (TTL = límite duro de la tarea + margen).
"""
import functools
import logging
import uuid

import redis

from app.core.config import settings
from app.workers.policy import TASK_POLICY

logger = logging.getLogger(__name__)

LOCK_PREFIX = "lock:task:"

# Libera solo si el valor sigue siendo nuestro token (compare-and-delete atómico).
_RELEASE_SCRIPT = """
if redis.call('get', KEYS[1]) == ARGV[1] then
    return redis.call('del', KEYS[1])
end
return 0
"""

_client: redis.Redis | None = None


def _get_client() -> redis.Redis:
    global _client
    if _client is None:
        _client = redis.Redis.from_url(settings.REDIS_URL, decode_responses=True)
    return _client


def single_instance(task_name: str):
    """Decorador para el cuerpo de una tarea Celery; devuelve None si se omite."""
    policy = TASK_POLICY[task_name]
    key = f"{LOCK_PREFIX}{task_name}"

    def decorator(func):
        @functools.wraps(func)
        def wrapper(*args, **kwargs):
            client = _get_client()
            token = uuid.uuid4().hex
            if not client.set(key, token, nx=True, ex=policy.lock_ttl):
                logger.info("%s omitida: otra ejecución sigue en curso.", task_name)
                return None
            try:
                return func(*args, **kwargs)
            finally:
                try:
                    client.eval(_RELEASE_SCRIPT, 1, key, token)
                except redis.RedisError as exc:
                    logger.warning("No se pudo liberar el lock de %s (caduca solo): %s", task_name, exc)

        return wrapper

    return decorator
