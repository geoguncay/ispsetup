"""
Configuración de logs común a todos los roles.

LOG_FORMAT=json (por defecto en producción) emite una línea JSON por registro con
`role`, `logger` y, dentro de una tarea Celery, `task_id` y `task_name`, para poder
filtrar por rol/tarea en cualquier agregador. LOG_FORMAT=text conserva el formato legible.
"""
import json
import logging
import os
from datetime import datetime, timezone

from app.core.config import settings

_RESERVED = set(logging.LogRecord("", 0, "", 0, "", (), None).__dict__) | {"message", "asctime", "taskName"}


def current_role() -> str:
    return os.environ.get("APP_ROLE", "app")


def _current_task() -> tuple[str | None, str | None]:
    try:
        from celery._state import get_current_task

        task = get_current_task()
    except Exception:
        return None, None
    if task is None or task.request is None:
        return None, None
    return task.request.id, task.name


class _ContextFilter(logging.Filter):
    def __init__(self, role: str):
        super().__init__()
        self.role = role

    def filter(self, record: logging.LogRecord) -> bool:
        record.role = self.role
        task_id, task_name = _current_task()
        if task_id:
            record.task_id, record.task_name = task_id, task_name
        return True


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        payload = {
            "ts": datetime.fromtimestamp(record.created, timezone.utc).isoformat(timespec="milliseconds"),
            "level": record.levelname,
            "logger": record.name,
            "role": getattr(record, "role", None),
            "msg": record.getMessage(),
        }
        for key in ("task_id", "task_name"):
            if getattr(record, key, None):
                payload[key] = getattr(record, key)
        # Campos extra pasados con logger.info(..., extra={...})
        for key, value in record.__dict__.items():
            if key not in _RESERVED and key not in payload and not key.startswith("_"):
                payload[key] = value
        if record.exc_info:
            payload["exc"] = self.formatException(record.exc_info)
        return json.dumps(payload, ensure_ascii=False, default=str)


def default_format() -> str:
    return settings.LOG_FORMAT or ("json" if settings.ENVIRONMENT == "production" else "text")


def configure_logging(role: str | None = None) -> None:
    """Reemplaza los handlers del logger raíz; idempotente."""
    role = role or current_role()
    handler = logging.StreamHandler()
    handler.addFilter(_ContextFilter(role))
    if default_format() == "json":
        handler.setFormatter(JsonFormatter())
    else:
        handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s [%(role)s] %(name)s: %(message)s"))
    root = logging.getLogger()
    root.handlers[:] = [handler]
    root.setLevel(settings.LOG_LEVEL.upper())
