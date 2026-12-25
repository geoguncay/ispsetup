"""
conftest.py — Configuración global de pytest.

IMPORTANTE: Este archivo es importado por pytest ANTES que cualquier módulo
de la aplicación, por lo que establecer variables de entorno aquí garantiza
que `app.core.config.settings` las vea desde el primer momento.

Esto resuelve el error:
    psycopg2.OperationalError: could not translate host name "postgres"
que ocurre al correr los tests fuera de Docker porque DATABASE_URL apunta
a `postgres:5432` (host de Docker).  Aquí lo sobreescribimos con SQLite.
"""

import os

# ── Forzar variables de entorno de test ANTES de importar la app ─────────────
# Se usa asignación directa (no setdefault) para sobreescribir lo que venga
# del .env o del shell.  Así los tests nunca intentan conectar a los hosts
# Docker (postgres:5432, redis:6379) que solo existen dentro del contenedor.
os.environ["DATABASE_URL"] = "sqlite://"               # SQLite in-memory
os.environ["REDIS_URL"] = "redis://localhost:6379/0"   # Redis local; los tests mockean Redis

# SECRET_KEY y FERNET_KEY son requeridos por pydantic-settings.
# Si el usuario ya tiene valores en el entorno los respetamos; si no, ponemos
# valores de prueba válidos para que la validación de Settings no falle.
os.environ.setdefault(
    "SECRET_KEY",
    "0000000000000000000000000000000000000000000000000000000000000000",
)
os.environ.setdefault("ADMIN_SEED_PASSWORD", "test-admin-password")
os.environ.setdefault(
    "FERNET_KEY",
    "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
)


# ── Redis síncrono en memoria (locks de tareas, circuit breaker) ──────────────────
import pytest  # noqa: E402


class FakeSyncRedis:
    """Subconjunto de redis.Redis con TTL y reloj controlable (`now`)."""

    def __init__(self):
        self.store: dict[str, str] = {}
        self.expiry: dict[str, float] = {}
        self.now = 0.0

    def _purge(self):
        for key in [k for k, t in self.expiry.items() if t <= self.now]:
            self.store.pop(key, None)
            self.expiry.pop(key, None)

    def set(self, key, value, nx=False, ex=None):
        self._purge()
        if nx and key in self.store:
            return None
        self.store[key] = str(value)
        if ex:
            self.expiry[key] = self.now + ex
        else:
            self.expiry.pop(key, None)
        return True

    def get(self, key):
        self._purge()
        return self.store.get(key)

    def incr(self, key):
        self._purge()
        self.store[key] = str(int(self.store.get(key, 0)) + 1)
        return int(self.store[key])

    def expire(self, key, seconds):
        self.expiry[key] = self.now + seconds

    def ttl(self, key):
        self._purge()
        if key not in self.store:
            return -2
        if key not in self.expiry:
            return -1
        return int(self.expiry[key] - self.now)

    def delete(self, *keys):
        self._purge()
        removed = 0
        for k in keys:
            removed += self.store.pop(k, None) is not None
            self.expiry.pop(k, None)
        return removed

    def llen(self, key):
        return int(self.store.get(f"{key}:__len__", 0))

    def hgetall(self, key):
        return {}

    def scan_iter(self, match=None, count=None):
        import fnmatch

        self._purge()
        return iter([k for k in list(self.store) if match is None or fnmatch.fnmatch(k, match)])

    def eval(self, script, numkeys, key, token):
        self._purge()
        if self.store.get(key) == token:
            self.delete(key)
            return 1
        return 0


@pytest.fixture(autouse=True)
def fake_task_lock_redis(monkeypatch):
    from app.services.router import circuit_breaker
    from app.workers import locks

    fake = FakeSyncRedis()
    monkeypatch.setattr(locks, "_get_client", lambda: fake)
    monkeypatch.setattr(circuit_breaker, "_get_client", lambda: fake)
    return fake


class FakeAsyncSessionsRedis:
    """Subconjunto asíncrono de redis para sesiones y bloqueo de login, en memoria."""

    def __init__(self):
        self.store: dict[str, str] = {}

    async def get(self, key):
        return self.store.get(key)

    async def set(self, key, value, ex=None, nx=False):
        if nx and key in self.store:
            return None
        self.store[key] = str(value)
        return True

    async def setex(self, key, _ttl, value):
        self.store[key] = str(value)
        return True

    async def incr(self, key):
        self.store[key] = str(int(self.store.get(key, 0)) + 1)
        return int(self.store[key])

    async def expire(self, key, _seconds):
        return key in self.store

    async def delete(self, *keys):
        return sum(self.store.pop(k, None) is not None for k in keys)


@pytest.fixture(autouse=True)
def sessions_redis_en_memoria(monkeypatch):
    """Evita que el estado de login (contadores, bloqueos, refresh) se filtre entre tests vía Redis real."""
    fake = FakeAsyncSessionsRedis()
    monkeypatch.setattr("app.api.auth.sessions_client", fake)
    return fake
