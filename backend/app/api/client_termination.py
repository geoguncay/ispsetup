"""
Baja del servicio desde el perfil (Fase 6 de docs/PLAN_INSTALACION_SERVICIOS.md). Distinta de «Eliminar»,
que queda solo para registros erróneos: el cliente retirado conserva su historial, su deuda y sus reportes.

Dar de baja lo puede hacer un administrador o un técnico; exonerar o cambiar el cargo por cancelación es solo
de administradores (decisión 5). Todo queda en la auditoría.
"""
import uuid
from datetime import date

from fastapi import APIRouter, HTTPException, status

from app.core.deps import AdminOrTechnician, CurrentUser, DBSession
from app.models.client import Client
from app.models.client_termination import ClientTermination
from app.schemas.client_contract import TerminationInput, TerminationResponse
from app.services import termination as svc
from app.services.audit_service import AuditAction, audit_detail, log_event

router = APIRouter(prefix="/clients", tags=["client-termination"])


def _client(db, client_id: uuid.UUID) -> Client:
    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")
    return client


@router.get("/{client_id}/terminate/preview")
def termination_preview(
    client_id: uuid.UUID, db: DBSession, _: AdminOrTechnician, at: date | None = None,
) -> dict:
    """Deuda, permanencia y cargo por cancelación, factura de cierre y equipos por retirar. No guarda nada."""
    client = _client(db, client_id)
    try:
        return svc.preview(db, client, at or date.today())
    except svc.TerminationError as e:
        raise HTTPException(status_code=e.status_code, detail=e.detail) from e


@router.post("/{client_id}/terminate", response_model=TerminationResponse)
def terminate_client(
    client_id: uuid.UUID, payload: TerminationInput, db: DBSession, current_user: AdminOrTechnician,
) -> ClientTermination:
    client = _client(db, client_id)
    if payload.fee is not None and current_user.role != "admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Solo un administrador puede exonerar o cambiar el cargo por cancelación.",
        )
    needs_cut = client.active
    try:
        termination = svc.terminate(
            db, client, at=payload.terminated_at, reason=payload.reason, notes=payload.notes, fee=payload.fee,
            fee_reason=payload.fee_reason, user=current_user,
        )
    except svc.TerminationError as e:
        db.rollback()
        raise HTTPException(status_code=e.status_code, detail=e.detail) from e

    if needs_cut:
        try:
            svc.cut_in_router(client)
        except Exception as e:  # el router falló: no se guarda nada, como en la suspensión
            db.rollback()
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY, detail=f"No se pudo cortar el servicio en MikroTik: {e}",
            ) from e
    db.commit()
    db.refresh(termination)

    log_event(
        db, AuditAction.TERMINATE_CLIENT,
        entity_type="Client", entity_id=str(client.id), entity_name=client.full_name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail(
            f"Baja del servicio: {svc.REASON_LABELS[termination.reason]}",
            terminated_at=termination.terminated_at.isoformat(), notes=termination.notes,
            fee_calculated=float(termination.fee_calculated), fee_charged=float(termination.fee_charged),
            fee_reason=termination.fee_reason, open_balance=float(termination.open_balance),
            penalty_invoice=str(termination.penalty_invoice_id) if termination.penalty_invoice_id else None,
            final_invoice=str(termination.final_invoice_id) if termination.final_invoice_id else None,
        ),
    )
    return termination


@router.get("/{client_id}/termination", response_model=TerminationResponse | None)
def get_termination(client_id: uuid.UUID, db: DBSession, _: CurrentUser) -> ClientTermination | None:
    """La baja más reciente del cliente (None si nunca se dio de baja)."""
    _client(db, client_id)
    return (
        db.query(ClientTermination)
        .filter(ClientTermination.client_id == client_id)
        .order_by(ClientTermination.created_at.desc())
        .first()
    )
