"""
RouterPool: pool de conexiones librouteros por router_id.
Timeout, intentos y SSL son propios de cada equipo (api_timeout, api_attempts, api_ssl).
"""
import asyncio
import logging
import ssl
import time
from contextlib import contextmanager
from typing import Generator, Protocol, runtime_checkable

import librouteros
from librouteros import connect
from librouteros.api import Api

from app.core.security import decrypt_secret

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

MAX_CONNECTIONS_PER_GATEWAY = 2
DEFAULT_TIMEOUT_SECONDS = 10
DEFAULT_ATTEMPTS = 1

# librouteros escribe en DEBUG cada palabra del protocolo, contraseñas incluidas:
# se deja fijo en WARNING y no es configurable.
logging.getLogger("librouteros").setLevel(logging.WARNING)


class RouterConnectionError(Exception):
    """Error al conectar a un router MikroTik."""
    pass


class RouterPool:
    """
    Singleton que administra conexiones activas a MikroTik.
    Usa un asyncio.Semaphore por router para limitar concurrencia.
    """

    _instance: "RouterPool | None" = None

    def __new__(cls) -> "RouterPool":
        if cls._instance is None:
            cls._instance = super().__new__(cls)
            cls._instance._semaphores: dict[str, asyncio.Semaphore] = {}
            cls._instance._active_connections: dict[str, Api] = {}
        return cls._instance

    def _get_semaphore(self, router_id: str) -> asyncio.Semaphore:
        if router_id not in self._semaphores:
            self._semaphores[router_id] = asyncio.Semaphore(MAX_CONNECTIONS_PER_GATEWAY)
        return self._semaphores[router_id]

    def _build_ssl_wrapper(self):
        ctx = ssl.create_default_context()
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
        return ctx.wrap_socket

    @contextmanager
    def connect_to(self, router: RouterOSDevice) -> Generator[Api, None, None]:
        """
        Context manager síncrono que devuelve una conexión activa al router.
        Aplica el timeout, los intentos y el SSL configurados en el propio equipo.
        """
        # Un objeto sin guardar aún no tiene los defaults de columna aplicados.
        timeout = router.api_timeout or DEFAULT_TIMEOUT_SECONDS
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
            except (librouteros.exceptions.TrapError,):
                # Error de autenticación — no tiene sentido reintentar
                raise RouterConnectionError(
                    f"Error de autenticación en {router.name}: credenciales incorrectas"
                )
            except (OSError, Exception) as exc:
                last_exc = exc
                logger.warning(
                    f"Intento {attempt + 1}/{attempts} fallido para {router.name}: {exc}"
                )
                if attempt < attempts - 1:
                    time.sleep(1)

        if api is None:
            raise RouterConnectionError(
                f"No se puede enlazar {router.ip}:{router.api_port} "
                f"tras {attempts} intento(s): {last_exc}"
            )

        try:
            yield api
        finally:
            try:
                api.close()
            except Exception:
                pass


# Singleton global
router_pool = RouterPool()
