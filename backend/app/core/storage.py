"""
Almacenamiento de archivos subidos (logos, avatares).

Hoy guarda en disco bajo UPLOAD_DIR y los sirve FastAPI en `/static/uploads/...`.
Todo el acceso pasa por aquí para que los endpoints no conozcan rutas ni el
backend: con varias réplicas de la API, UPLOAD_DIR debe apuntar a un volumen
compartido, y migrar a S3/MinIO es cambiar este módulo sin tocar los endpoints.
Las URLs guardadas en la base (`/static/uploads/...`) no cambian.
"""
import logging
import shutil
import uuid
from pathlib import Path
from typing import BinaryIO

from fastapi import HTTPException, status

from app.core.config import settings

logger = logging.getLogger(__name__)

URL_PREFIX = "/static/uploads"


def _root() -> Path:
    return Path(settings.UPLOAD_DIR)


def save_image(
    fileobj: BinaryIO,
    original_name: str | None,
    *,
    prefix: str,
    allowed_ext: tuple[str, ...],
    folder: str = "",
) -> str:
    """Guarda la imagen con nombre aleatorio y devuelve su URL pública."""
    ext = Path(original_name or "").suffix.lower()
    if ext not in allowed_ext:
        names = [e.lstrip(".").upper() for e in allowed_ext]
        formats = f"{', '.join(names[:-1])} o {names[-1]}" if len(names) > 1 else names[0]
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Formato de imagen no soportado. Use {formats}.",
        )
    directory = _root() / folder if folder else _root()
    filename = f"{prefix}_{uuid.uuid4().hex}{ext}"
    try:
        directory.mkdir(parents=True, exist_ok=True)
        with open(directory / filename, "wb") as buffer:
            shutil.copyfileobj(fileobj, buffer)
    except OSError as exc:
        logger.error("No se pudo guardar el archivo subido: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"No se pudo guardar la imagen: {exc}",
        )
    return "/".join(p for p in (URL_PREFIX, folder, filename) if p)


def delete_by_url(url: str | None) -> None:
    """Borra un archivo previamente guardado. Ignora URLs ajenas y rutas fuera de UPLOAD_DIR."""
    if not url or not url.startswith(URL_PREFIX + "/"):
        return
    root = _root().resolve()
    target = (root / url[len(URL_PREFIX) + 1:]).resolve()
    if root not in target.parents:
        logger.warning("Se ignoró el borrado de una ruta fuera de UPLOAD_DIR: %s", url)
        return
    target.unlink(missing_ok=True)
