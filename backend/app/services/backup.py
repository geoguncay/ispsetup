"""Respaldo de la base de datos con pg_dump (lo ejecuta el worker, no la API)."""
import os
import subprocess
from dataclasses import dataclass
from datetime import UTC, datetime

from app.core.config import settings


class BackupError(Exception):
    """El respaldo no se pudo generar (mensaje apto para mostrar al usuario)."""


@dataclass(frozen=True)
class BackupInfo:
    filename: str
    size_bytes: int
    created_at: datetime


def create_backup() -> BackupInfo:
    if settings.DATABASE_URL.startswith("sqlite"):
        raise BackupError("El backup manual requiere PostgreSQL; la base actual es SQLite.")
    os.makedirs(settings.BACKUP_DIR, exist_ok=True)
    created_at = datetime.now(UTC)
    filename = f"isp_backup_{created_at.strftime('%Y%m%d_%H%M%S')}.sql"
    file_path = os.path.join(settings.BACKUP_DIR, filename)
    try:
        result = subprocess.run(
            ["pg_dump", settings.DATABASE_URL, "-f", file_path],
            capture_output=True, text=True, timeout=300,
        )
    except FileNotFoundError:
        raise BackupError("pg_dump no está disponible en el servidor.") from None
    except subprocess.TimeoutExpired:
        raise BackupError("El backup superó el tiempo máximo (5 min).") from None
    if result.returncode != 0:
        if os.path.exists(file_path):
            os.remove(file_path)  # no dejar un volcado parcial que parezca válido
        raise BackupError(f"Error al generar el backup: {result.stderr.strip()}")
    return BackupInfo(filename=filename, size_bytes=os.path.getsize(file_path), created_at=created_at)
