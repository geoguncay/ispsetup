"""
Circuit breaker por equipo (ip:puerto API), con estado en Redis para que lo compartan
la API y todos los workers: si el worker de sondeo descubre que un router no responde,
la API deja de gastar un hilo y 10 s de timeout en cada petición.

Estados (todos con TTL, sin tareas de limpieza):
  cerrado      sin clave `open`. Los fallos de conexión se cuentan en una ventana.
  abierto      clave `open` viva: las conexiones fallan al instante con CircuitOpenError.
  semiabierto  `open` expiró pero `level` > 0: pasa UNA sonda; si falla se reabre con
               más espera (backoff exponencial hasta el tope); si funciona se cierra.

Si Redis no responde el breaker se desactiva (fail-open): nunca debe impedir operar.
"""
import logging

import redis

from app.core import redis_sync
from app.core.config import settings

logger = logging.getLogger(__name__)

PREFIX = "router:cb:"
FAIL_WINDOW_SECONDS = 60       # ventana en la que se cuentan fallos seguidos
LEVEL_TTL_SECONDS = 3600       # cuánto se recuerda el nivel de backoff sin actividad
PROBE_TTL_SECONDS = 15         # una sola sonda en semiabierto (cubre un timeout de conexión)


def _get_client() -> redis.Redis:
    return redis_sync.get_client()


class CircuitOpenError(Exception):
    """El equipo está marcado como caído; no se intentó conectar."""

    def __init__(self, device_key: str, retry_after: int):
        self.device_key = device_key
        self.retry_after = retry_after
        super().__init__(
            f"Equipo {device_key} sin respuesta (circuito abierto); reintento en ~{retry_after}s"
        )


def _keys(device_key: str) -> dict[str, str]:
    base = f"{PREFIX}{device_key}"
    return {n: f"{base}:{n}" for n in ("fail", "open", "level", "probe")}


def _backoff(level: int) -> int:
    return min(
        settings.ROUTER_BREAKER_BASE_BACKOFF_SECONDS * 2 ** max(level - 1, 0),
        settings.ROUTER_BREAKER_MAX_BACKOFF_SECONDS,
    )


def before_connect(device_key: str) -> None:
    """Lanza CircuitOpenError si no se debe intentar la conexión."""
    if not settings.ROUTER_BREAKER_ENABLED:
        return
    try:
        client, k = _get_client(), _keys(device_key)
        ttl = client.ttl(k["open"])
        if ttl and ttl > 0:
            raise CircuitOpenError(device_key, int(ttl))
        if int(client.get(k["level"]) or 0) > 0:
            # semiabierto: solo una sonda a la vez
            if not client.set(k["probe"], "1", nx=True, ex=PROBE_TTL_SECONDS):
                raise CircuitOpenError(device_key, max(int(client.ttl(k["probe"]) or 1), 1))
    except redis.RedisError as exc:
        logger.warning("Circuit breaker desactivado por error de Redis: %s", exc)


def record_failure(device_key: str) -> None:
    if not settings.ROUTER_BREAKER_ENABLED:
        return
    try:
        client, k = _get_client(), _keys(device_key)
        level = int(client.get(k["level"]) or 0)
        if level == 0:
            count = client.incr(k["fail"])
            if count == 1:
                client.expire(k["fail"], FAIL_WINDOW_SECONDS)
            if count < settings.ROUTER_BREAKER_THRESHOLD:
                return
        level += 1
        wait = _backoff(level)
        client.set(k["open"], "1", ex=wait)
        client.set(k["level"], level, ex=LEVEL_TTL_SECONDS)
        client.delete(k["fail"], k["probe"])
        logger.warning("Circuito abierto para %s (nivel %s): sin intentos durante %ss", device_key, level, wait)
    except redis.RedisError as exc:
        logger.warning("No se pudo registrar el fallo en el breaker: %s", exc)


def record_success(device_key: str) -> None:
    if not settings.ROUTER_BREAKER_ENABLED:
        return
    try:
        client, k = _get_client(), _keys(device_key)
        if client.delete(*k.values()):
            logger.info("Circuito cerrado para %s", device_key)
    except redis.RedisError as exc:
        logger.warning("No se pudo registrar el éxito en el breaker: %s", exc)
