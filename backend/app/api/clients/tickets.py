"""Clientes: tickets de soporte."""

import logging
import uuid

from fastapi import APIRouter, HTTPException, status

from app.core.deps import AdminOrTechnician, DBSession
from app.models.client import Client
from app.models.ticket import ClientTicket
from app.schemas.ticket import TicketCreate, TicketResponse
from app.services.audit_service import AuditAction, audit_detail, log_event

logger = logging.getLogger(__name__)


router = APIRouter()




@router.get("/{client_id}/tickets", response_model=list[TicketResponse])
def get_client_tickets(client_id: uuid.UUID, db: DBSession, _: AdminOrTechnician) -> list[ClientTicket]:
    """Obtiene los tickets de soporte del cliente, sembrando un mock si está vacío."""
    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")
        
    tickets = db.query(ClientTicket).filter(ClientTicket.client_id == client_id).all()

    if not tickets:
        from datetime import datetime, timedelta
        t = ClientTicket(
            client_id=client_id,
            title="Intermitencia de señal por la tarde",
            description="El cliente reporta que la señal de internet se vuelve lenta e intermitente de 6 PM a 8 PM.",
            priority="medium",
            status="resolved",
            created_at=datetime.now() - timedelta(days=12),
            updated_at=datetime.now() - timedelta(days=10)
        )
        db.add(t)
        db.commit()
        tickets = [t]

    return tickets



@router.post("/{client_id}/tickets", response_model=TicketResponse, status_code=status.HTTP_201_CREATED)
def create_client_ticket(client_id: uuid.UUID, payload: TicketCreate, db: DBSession, current_user: AdminOrTechnician) -> ClientTicket:
    """Crea un nuevo ticket de soporte para el cliente."""
    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")

    ticket = ClientTicket(
        client_id=client_id,
        title=payload.title,
        description=payload.description,
        status="open",
    )
    db.add(ticket)
    db.commit()
    db.refresh(ticket)
    log_event(
        db, AuditAction.CREATE_TICKET,
        entity_type="Ticket", entity_id=ticket.id,
        entity_name=ticket.title,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail(
            "Ticket de soporte creado", client=client.full_name,
            priority=ticket.priority, status=ticket.status,
        ),
    )
    return ticket
