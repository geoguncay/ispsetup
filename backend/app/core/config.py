"""
Configuración central de la aplicación usando Pydantic Settings v2.
Lee variables de entorno desde .env automáticamente.
"""
from functools import lru_cache
from typing import Literal
from urllib.parse import urlsplit, urlunsplit

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    # ── App ──────────────────────────────────────────────────
    APP_NAME: str = "ISP SETUP"
    ENVIRONMENT: Literal["development", "production"] = "development"
    DEBUG: bool = False

    # ── Base de datos ─────────────────────────────────────────
    DATABASE_URL: str

    # ── Redis ─────────────────────────────────────────────────
    REDIS_URL: str = "redis://redis:6379/0"
    # Separación por uso (ver `redis_url_for`). Si no se definen, se derivan de REDIS_URL
    # cambiando solo el número de base: broker=0, cache=1, sessions=2. Para aislar la
    # política de memoria de cada uso basta apuntar estas variables a instancias distintas.
    REDIS_BROKER_URL: str | None = None
    REDIS_CACHE_URL: str | None = None
    REDIS_SESSIONS_URL: str | None = None

    # ── JWT / Seguridad ───────────────────────────────────────
    # SECRET_KEY / FERNET_KEY son opcionales a nivel de Settings: cada rol declara
    # cuáles necesita en app/core/roles.py y falla al arrancar si faltan.
    SECRET_KEY: str | None = None
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 15
    REFRESH_TOKEN_EXPIRE_DAYS: int = 7
    ALGORITHM: str = "HS256"

    # ── Fernet (cifrado de credenciales de routers) ───────────
    FERNET_KEY: str | None = None

    # ── Integraciones locales ISPSETUP ──────────────────────
    # La IP del ISPSETUP ahora se configura desde la plataforma
    # (Ajustes ▸ Integraciones), no por variables de entorno.
    # Ver SystemSettings.ispsetup_server_ip.
    TRAFFIC_FLOW_PORT: int = 2055

    # ── Agregados de tráfico (Fase 3 de docs/PLAN_ALMACENAMIENTO_TRAFICO.md) ─
    # Los lectores usan los rollups solo con esto en true. Activar DESPUÉS de verificar los
    # rollups contra el crudo (`python -m scripts.verify_traffic_rollups`).
    TRAFFIC_ROLLUP_READS: bool = False

    # ── Retención de tráfico (Fase 1b del mismo plan) ─────────────────────────
    # Crudo (traffic_samples y router_poll_ticks): se eliminan PARTICIONES MENSUALES completas
    # cuyo fin sea anterior a hoy - N días; la retención efectiva es N días + hasta 1 mes.
    # 0 = no se purga nunca (valor por defecto: activar solo con los rollups verificados y
    # TRAFFIC_ROLLUP_READS=true; si no, se perdería la historia de las gráficas).
    TRAFFIC_RAW_RETENTION_DAYS: int = 0
    # Agregados: se borran los buckets más antiguos que N días (0 = nunca).
    TRAFFIC_ROLLUP_5M_RETENTION_DAYS: int = 180
    TRAFFIC_ROLLUP_1H_RETENTION_DAYS: int = 730
    # Agregados diarios: 0 = conservar siempre (ocupan ~1 fila por cliente y día).
    TRAFFIC_ROLLUP_1D_RETENTION_DAYS: int = 0
    # Desfase (min, hora local = UTC + desfase) que define el inicio del día de los agregados
    # diarios; se usa en horas completas. Ecuador: -300. Cambiarlo exige recalcular el diario.
    TRAFFIC_ROLLUP_DAY_OFFSET_MINUTES: int = 0

    # ── Colector NetFlow v9 (recibe lo que el modo Traffic Flow envía) ─
    NETFLOW_COLLECTOR_HOST: str = "0.0.0.0"
    NETFLOW_FLUSH_INTERVAL_SECONDS: int = 5
    NETFLOW_MAPPING_REFRESH_SECONDS: int = 20

    # ── Usuario admin inicial (seed) ──────────────────────────
    ADMIN_SEED_EMAIL: str = "admin@email.com"
    ADMIN_SEED_PASSWORD: str | None = None  # sin valor por defecto; opcional (si falta, el admin se crea en /setup)
    ADMIN_SEED_NAME: str = "Geo"
    # Clave secreta para el endpoint POST /auth/setup (requerida en producción)
    ADMIN_SEED_KEY: str | None = None


    # ── Observabilidad ────────────────────────────────────────
    LOG_LEVEL: str = "INFO"
    LOG_FORMAT: Literal["json", "text"] | None = None   # None: json en producción, text en desarrollo
    METRICS_ENABLED: bool = True                         # GET /api/metrics (bloquear desde fuera en nginx)
    HEARTBEAT_FILE: str = "/tmp/collector.heartbeat"     # lo toca el colector NetFlow; lo lee su healthcheck

    # ── Arranque por roles ────────────────────────────────────
    # Colas que consume el rol worker (separadas por coma). Ver Fase 3 del plan.
    CELERY_QUEUES: str = "default,poll"  # default | poll | device (ver app/workers/policy.py)
    CELERY_CONCURRENCY: int = 2
    WEB_CONCURRENCY: int = 2

    # ── Conexiones a equipos RouterOS (app/services/router/router_pool.py) ──
    # Máximo de sesiones API simultáneas por equipo y por proceso.
    ROUTER_MAX_CONNECTIONS_PER_DEVICE: int = 2
    # Circuit breaker (estado compartido en Redis entre api/workers): tras N fallos de
    # conexión seguidos el equipo se da por caído y se deja de intentar con backoff
    # exponencial (base → tope, en segundos). Un éxito lo cierra al instante.
    ROUTER_BREAKER_ENABLED: bool = True
    ROUTER_BREAKER_THRESHOLD: int = 3
    ROUTER_BREAKER_BASE_BACKOFF_SECONDS: int = 10
    ROUTER_BREAKER_MAX_BACKOFF_SECONDS: int = 60

    # ── Archivos subidos (logos, avatares) ────────────────────
    # Con varias réplicas de la API debe ser un volumen compartido. Ver app/core/storage.py.
    UPLOAD_DIR: str = "static/uploads"
    # Documentos de clientes (contratos, cédulas): almacén PRIVADO, fuera de /static; solo se sirve
    # por un endpoint autenticado. Con varias réplicas debe ser un volumen compartido.
    DOCUMENTS_DIR: str = "storage/documents"
    DOCUMENT_MAX_BYTES: int = 10 * 1024 * 1024

    # ── Mapa de Conexiones (geolocalización offline) ─────────
    # Base .mmdb de ciudades (DB-IP City Lite, CC BY 4.0). Ruta relativa al cwd del backend. Vacío o inexistente = sin ubicar.
    GEOIP_CITY_DB_PATH: str = "data/dbip-city-lite.mmdb"

    # ── Backups manuales (Ajustes de Sistema) ─────────────────
    BACKUP_DIR: str = "./backups"

    # ── CORS ──────────────────────────────────────────────────
    ALLOWED_ORIGINS: str | list[str] = [
        "http://localhost:5173",
        "http://localhost:80",
    ]

    @staticmethod
    def _with_db(url: str, db: int) -> str:
        parts = urlsplit(url)
        return urlunsplit(parts._replace(path=f"/{db}"))

    @property
    def redis_broker_url(self) -> str:
        """Cola de Celery, resultados y locks de tareas. No debe perder datos (noeviction)."""
        return self.REDIS_BROKER_URL or self._with_db(self.REDIS_URL, 0)

    @property
    def redis_cache_url(self) -> str:
        """Caché de estado, pub/sub de tráfico en vivo y estado del circuit breaker. Descartable."""
        return self.REDIS_CACHE_URL or self._with_db(self.REDIS_URL, 1)

    @property
    def redis_sessions_url(self) -> str:
        """Refresh tokens: deben sobrevivir a un vaciado de la caché."""
        return self.REDIS_SESSIONS_URL or self._with_db(self.REDIS_URL, 2)

    @field_validator("ALLOWED_ORIGINS", mode="before")
    @classmethod
    def parse_cors_origins(cls, v: str | list) -> list[str]:
        if isinstance(v, str):
            return [origin.strip() for origin in v.split(",")]
        return v


@lru_cache
def get_settings() -> Settings:
    """Singleton de configuración; se cachea tras la primera llamada."""
    return Settings()


settings = get_settings()
