"""Clientes: documentos adjuntos."""

import logging
import uuid

from fastapi import APIRouter, File, HTTPException, UploadFile, status
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session

from app.core import storage
from app.core.config import settings
from app.core.deps import AdminOrTechnician, DBSession
from app.models.client import Client
from app.models.client_document import ClientDocument
from app.schemas.client_document import ClientDocumentResponse
from app.services.audit_service import AuditAction, audit_detail, log_event

logger = logging.getLogger(__name__)


router = APIRouter()




# ── Documentos del cliente ────────────────────────────────────────────────────
# Extensión → tipo MIME. El tipo servido sale de aquí, nunca de lo que declare el cliente.
DOCUMENT_TYPES = {
    ".pdf": "application/pdf",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".doc": "application/msword",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".xls": "application/vnd.ms-excel",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".txt": "text/plain",
}



def _get_client_document(db: Session, client_id: uuid.UUID, document_id: uuid.UUID) -> ClientDocument:
    doc = db.get(ClientDocument, document_id)
    if not doc or doc.client_id != client_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Documento no encontrado")
    return doc



@router.get("/{client_id}/documents", response_model=list[ClientDocumentResponse])
def list_client_documents(client_id: uuid.UUID, db: DBSession, _: AdminOrTechnician) -> list[ClientDocument]:
    """Lista los documentos del cliente, el más reciente primero."""
    if not db.get(Client, client_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")
    return (
        db.query(ClientDocument)
        .filter(ClientDocument.client_id == client_id)
        .order_by(ClientDocument.created_at.desc())
        .all()
    )



@router.post("/{client_id}/documents", response_model=ClientDocumentResponse, status_code=status.HTTP_201_CREATED)
def upload_client_document(
    client_id: uuid.UUID, db: DBSession, current_user: AdminOrTechnician, file: UploadFile = File(...),
) -> ClientDocument:
    """Sube un documento del cliente (PDF, imagen, Office o texto; máximo DOCUMENT_MAX_BYTES)."""
    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")

    stored_path, size = storage.save_private_document(
        file.file,
        file.filename,
        owner_id=client_id,
        allowed_ext=tuple(DOCUMENT_TYPES),
        max_bytes=settings.DOCUMENT_MAX_BYTES,
    )
    ext = "." + stored_path.rsplit(".", 1)[-1]
    # Solo el nombre base: se descarta cualquier ruta que venga en el nombre original.
    display_name = (file.filename or f"documento{ext}").replace("\\", "/").rsplit("/", 1)[-1][:255]
    doc = ClientDocument(
        client_id=client_id,
        filename=display_name,
        stored_path=stored_path,
        content_type=DOCUMENT_TYPES[ext],
        size_bytes=size,
        uploaded_by=current_user.id,
    )
    try:
        db.add(doc)
        db.commit()
    except Exception:
        db.rollback()
        storage.delete_private_document(stored_path)
        raise
    db.refresh(doc)
    log_event(
        db, AuditAction.UPLOAD_CLIENT_DOCUMENT,
        entity_type="Client", entity_id=client_id, entity_name=client.full_name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Documento subido", filename=doc.filename, size_bytes=size),
    )
    return doc



@router.get("/{client_id}/documents/{document_id}/download")
def download_client_document(
    client_id: uuid.UUID, document_id: uuid.UUID, db: DBSession, _: AdminOrTechnician,
) -> FileResponse:
    """Descarga el documento. Siempre como adjunto, para que el navegador nunca lo ejecute."""
    doc = _get_client_document(db, client_id, document_id)
    path = storage.private_document_path(doc.stored_path)
    if path is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="El archivo ya no existe en el servidor")
    return FileResponse(
        path,
        media_type=doc.content_type,
        filename=doc.filename,
        content_disposition_type="attachment",
        headers={"X-Content-Type-Options": "nosniff"},
    )



@router.delete("/{client_id}/documents/{document_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_client_document(
    client_id: uuid.UUID, document_id: uuid.UUID, db: DBSession, current_user: AdminOrTechnician,
) -> None:
    """Elimina el documento (registro y archivo)."""
    doc = _get_client_document(db, client_id, document_id)
    client = db.get(Client, client_id)
    filename, stored_path = doc.filename, doc.stored_path
    db.delete(doc)
    db.commit()
    storage.delete_private_document(stored_path)
    log_event(
        db, AuditAction.DELETE_CLIENT_DOCUMENT,
        entity_type="Client", entity_id=client_id, entity_name=client.full_name if client else "",
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Documento eliminado", filename=filename),
    )
