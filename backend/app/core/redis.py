"""
Redis client singleton para la aplicación.
"""
import redis.asyncio as aioredis

from app.core.config import settings


def _client(url: str) -> aioredis.Redis:
    return aioredis.from_url(url, encoding="utf-8", decode_responses=True)


# Caché de estado + pub/sub de tráfico en vivo (descartable).
redis_client: aioredis.Redis = _client(settings.redis_cache_url)
# Refresh tokens (deben sobrevivir a un vaciado de la caché).
sessions_client: aioredis.Redis = _client(settings.redis_sessions_url)


def new_cache_client() -> aioredis.Redis:
    """Cliente nuevo hacia la caché; para código que vive dentro de su propio event loop (asyncio.run)."""
    return _client(settings.redis_cache_url)

# ── Claves Redis ──────────────────────────────────────────────────────────────
REFRESH_TOKEN_PREFIX = "refresh_token:"      # refresh_token:{user_id} → token
GATEWAY_HEALTH_PREFIX = "router:health:"      # router:health:{router_id} → JSON
ROUTER_STATUS_TTL = 45                        # segundos
# Un equipo que estaba en línea se da por caído solo tras fallar este número de intentos seguidos
# (separados por HEALTH_RETRY_DELAY_SECONDS), para que un timeout aislado no genere ruido.
HEALTH_FAILURE_ATTEMPTS = 2
HEALTH_RETRY_DELAY_SECONDS = 3
REFRESH_TOKEN_TTL = 60 * 60 * 24 * 7         # 7 días en segundos
LB_INTERFACES_PREFIX = "lb:interfaces:"       # lb:interfaces:{load_balancer_id} → JSON (snapshot de puertos)
LB_INTERFACES_TTL = 30                        # segundos — algo mayor que el intervalo de sondeo (5s)
LB_HEALTH_PREFIX = "lb:health:"               # lb:health:{load_balancer_id} → JSON (estado/versión/uptime)
LB_STATUS_TTL = 45                            # segundos
