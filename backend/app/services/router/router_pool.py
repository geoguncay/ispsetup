"""
RouterPool: pool de conexiones librouteros por router_id.
Timeout, intentos y SSL son propios de cada equipo (api_timeout, api_attempts, api_ssl).
"""
import logging
import ssl
import threading
import time
from collections.abc import Generator
from contextlib import contextmanager
from typing import Protocol, runtime_checkable

import librouteros
from librouteros import connect
from librouteros.api import Api

from app.core.config import settings
from app.core.security import decrypt_secret
from app.services.router import circuit_breaker

logger = logging.getLogger(__name__)


@runtime_checkable
class RouterOSDevice(Protocol):
    """
    Cualquier equipo que se conecte por la API RouterOS (Router, LoadBalancer, ...).
    RouterPool solo necesita estos atributos, no un modelo SQLAlchemy concreto.
    """
    name: str
    ip: str
    api_port: int
    api_username: str
    password_enc: str
    api_timeout: int
    api_attempts: int
    api_ssl: bool

DEFAULT_TIMEOUT_SECONDS = 10
DEFAULT_ATTEMPTS = 1

# librouteros escribe en DEBUG cada palabra del protocolo, contraseñas incluidas:
# se deja fijo en WARNING y no es configurable.
logging.getLogger("librouteros").setLevel(logging.WARNING)


class RouterConnectionError(Exception):
    """Error al conectar a un router MikroTik."""
    pass


class RouterCircuitOpenError(RouterConnectionError):
    """Equipo marcado como caído por el circuit breaker: no se intentó la conexión."""


class RouterBusyError(RouterConnectionError):
    """Demasiadas sesiones simultáneas hacia el equipo en este proceso."""


def device_key(router: RouterOSDevice) -> str:
    """Identidad física del equipo (también válida para objetos aún sin guardar)."""
    return f"{router.ip}:{router.api_port}"


class RouterPool:
    """
    Punto único de acceso a la API de los equipos RouterOS (routers y balanceadores).

    - Límite de sesiones simultáneas por equipo y por proceso (semáforo de hilos).
      Los hilos de la API y de los workers que esperan más que el timeout del equipo
      fallan con RouterBusyError en vez de apilarse sin límite.
    - Circuit breaker compartido vía Redis (circuit_breaker.py): un equipo que no
      responde deja de consumir hilos y timeouts en todos los roles.
    """

    _instance: "RouterPool | None" = None

    def __new__(cls) -> "RouterPool":
        if cls._instance is None:
            cls._instance = super().__new__(cls)
            cls._instance._semaphores: dict[str, threading.BoundedSemaphore] = {}
            cls._instance._semaphores_lock = threading.Lock()
        return cls._instance

    def _get_semaphore(self, key: str) -> threading.BoundedSemaphore:
        with self._semaphores_lock:
            sem = self._semaphores.get(key)
            if sem is None:
                sem = threading.BoundedSemaphore(max(1, settings.ROUTER_MAX_CONNECTIONS_PER_DEVICE))
                self._semaphores[key] = sem
            return sem

    def _build_ssl_wrapper(self):
        ctx = ssl.create_default_context()
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
        return ctx.wrap_socket

    @contextmanager
    def connect_to(
        self, router: RouterOSDevice, *, bypass_breaker: bool = False
    ) -> Generator[Api, None, None]:
        """
        Context manager síncrono que devuelve una conexión activa al router.
        Aplica el timeout, los intentos y el SSL configurados en el propio equipo.

        `bypass_breaker=True` intenta conectar aunque el circuito esté abierto (pruebas de
        conexión pedidas por el usuario y health checks, que son quienes detectan la
        recuperación); el resultado igualmente alimenta al breaker.
        """
        key = device_key(router)
        timeout = router.api_timeout or DEFAULT_TIMEOUT_SECONDS

        if not bypass_breaker:
            try:
                circuit_breaker.before_connect(key)
            except circuit_breaker.CircuitOpenError as exc:
                raise RouterCircuitOpenError(str(exc)) from exc

        sem = self._get_semaphore(key)
        if not sem.acquire(timeout=timeout):
            raise RouterBusyError(
                f"Demasiadas conexiones simultáneas a {router.name} ({key}); intenta de nuevo"
            )
        try:
            with self._open(router, key, timeout) as api:
                yield api
        finally:
            sem.release()

    @contextmanager
    def _open(self, router: RouterOSDevice, key: str, timeout: int) -> Generator[Api, None, None]:
        attempts = max(1, router.api_attempts or DEFAULT_ATTEMPTS)
        use_ssl = bool(router.api_ssl)
        password = decrypt_secret(router.password_enc)
        api: Api | None = None

        ssl_wrapper = self._build_ssl_wrapper() if use_ssl else None

        connect_kwargs: dict = {
            "host": router.ip,
            "username": router.api_username,
            "password": password,
            "port": router.api_port,
            "timeout": timeout,
            "encoding": "utf-8",
        }
        if ssl_wrapper is not None:
            connect_kwargs["ssl_wrapper"] = ssl_wrapper

        last_exc: Exception | None = None
        for attempt in range(attempts):
            try:
                api = connect(**connect_kwargs)
                logger.info(
                    f"Conexión establecida a {router.name} ({router.ip}) "
                    f"[intento {attempt + 1}/{attempts}, timeout={timeout}s, ssl={use_ssl}]"
                )
                break
            except librouteros.exceptions.TrapError:
                # Error de autenticación — no tiene sentido reintentar. El equipo sí respondió,
                # así que no cuenta como caído para el breaker.
                circuit_breaker.record_success(key)
                raise RouterConnectionError(
                    f"Error de autenticación en {router.name}: credenciales incorrectas"
                ) from None
            except (OSError, Exception) as exc:
                last_exc = exc
                logger.warning(
                    f"Intento {attempt + 1}/{attempts} fallido para {router.name}: {exc}"
                )
                if attempt < attempts - 1:
                    time.sleep(1)

        if api is None:
            circuit_breaker.record_failure(key)
            raise RouterConnectionError(
                f"No se puede enlazar {router.ip}:{router.api_port} "
                f"tras {attempts} intento(s): {last_exc}"
            )

        circuit_breaker.record_success(key)
        try:
            yield api
        finally:
            try:
                api.close()
            except Exception:
                pass


# Singleton global
router_pool = RouterPool()
