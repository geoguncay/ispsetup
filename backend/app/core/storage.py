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
        ) from exc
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


# ── Documentos privados (contratos, cédulas) ──────────────────────────────────
# A diferencia de los logos, NO se sirven por /static: viven bajo DOCUMENTS_DIR y solo se
# entregan por un endpoint autenticado que valida rol y pertenencia al cliente.

def _documents_root() -> Path:
    return Path(settings.DOCUMENTS_DIR)


def save_private_document(
    fileobj: BinaryIO,
    original_name: str | None,
    *,
    owner_id: uuid.UUID,
    allowed_ext: tuple[str, ...],
    max_bytes: int,
) -> tuple[str, int]:
    """Guarda el documento con nombre aleatorio y devuelve (ruta_relativa, tamaño_en_bytes).

    Copia por bloques y corta al pasar `max_bytes`, para no cargar archivos enormes en memoria.
    """
    ext = Path(original_name or "").suffix.lower()
    if ext not in allowed_ext:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Tipo de archivo no permitido. Use: {', '.join(e.lstrip('.') for e in allowed_ext)}.",
        )
    relative = f"{owner_id}/{uuid.uuid4().hex}{ext}"
    target = _documents_root() / relative
    size = 0
    try:
        target.parent.mkdir(parents=True, exist_ok=True)
        with open(target, "wb") as buffer:
            while chunk := fileobj.read(1024 * 1024):
                size += len(chunk)
                if size > max_bytes:
                    raise HTTPException(
                        status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                        detail=f"El archivo supera el máximo de {max_bytes // (1024 * 1024)} MB.",
                    )
                buffer.write(chunk)
    except HTTPException:
        target.unlink(missing_ok=True)
        raise
    except OSError as exc:
        target.unlink(missing_ok=True)
        logger.error("No se pudo guardar el documento: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="No se pudo guardar el documento.",
        ) from exc
    if size == 0:
        target.unlink(missing_ok=True)
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="El archivo está vacío.")
    return relative, size


def private_document_path(relative: str) -> Path | None:
    """Ruta absoluta del documento, o None si no existe o escapa de DOCUMENTS_DIR."""
    root = _documents_root().resolve()
    target = (root / relative).resolve()
    if root not in target.parents or not target.is_file():
        return None
    return target


def delete_private_document(relative: str | None) -> None:
    """Borra un documento. Ignora rutas fuera de DOCUMENTS_DIR."""
    if not relative:
        return
    root = _documents_root().resolve()
    target = (root / relative).resolve()
    if root not in target.parents:
        logger.warning("Se ignoró el borrado de una ruta fuera de DOCUMENTS_DIR: %s", relative)
        return
    target.unlink(missing_ok=True)


def delete_owner_documents(owner_id: uuid.UUID) -> None:
    """Borra la carpeta completa de documentos de un cliente (al eliminar el cliente)."""
    root = _documents_root().resolve()
    folder = (root / str(owner_id)).resolve()
    if root in folder.parents and folder.is_dir():
        shutil.rmtree(folder, ignore_errors=True)
