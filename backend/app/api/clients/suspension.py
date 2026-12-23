"""Clientes: suspensión, reactivación y diferimientos."""

import logging
import uuid
from datetime import datetime

from fastapi import APIRouter, HTTPException, status

from app.api.clients._helpers import _is_in_the_past
from app.core.deps import AdminOrTechnician, CurrentUser, DBSession
from app.core.security import decrypt_secret
from app.models.client import Client
from app.models.client_plan import ClientPlan
from app.models.suspension_log import SuspensionLog
from app.schemas.client import (
    SuspensionLogResponse,
)
from app.services import reconnection
from app.services.audit_service import AuditAction, log_event
from app.services.router.address_list import (
    suspend_ip_in_firewall,
    unsuspend_ip_in_firewall,
)
from app.services.router.pppoe import (
    disconnect_pppoe_session,
    sync_pppoe_secret_in_router,
)
from app.services.router.queue import (
    toggle_client_queue,
)

logger = logging.getLogger(__name__)

router = APIRouter()




@router.post("/{client_id}/suspend", response_model=SuspensionLogResponse)
def suspend_client(
    client_id: uuid.UUID,
    reason: str,
    db: DBSession,
    current_user: CurrentUser,
    reactivate_at: datetime | None = None,
) -> SuspensionLog:
    """
    Suspende a un cliente:
    - Cambia estado a inactivo (client.active = False).
    - Cambia estado del plan activo a 'suspendido'.
    - Agrega IP a address-list 'suspendidos' en MikroTik (si es static).
    - Deshabilita la cola simple en MikroTik (si es static).
    - Crea un registro en SuspensionLog.
    - Si se indica reactivate_at, programa la reactivación automática a esa fecha.
    """
    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")
    if client.terminated_at is not None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="El cliente está dado de baja.")
    if not client.active:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="El cliente ya está suspendido o inactivo.")
    if reactivate_at is not None and _is_in_the_past(reactivate_at):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="La fecha de reactivación debe ser futura.")

    # 1. Actualizar estado del cliente y su plan
    client.active = False
    client.scheduled_reactivation = reactivate_at

    active_plan = (
        db.query(ClientPlan)
        .filter(ClientPlan.cliente_id == client.id, ClientPlan.estado == "activo")
        .first()
    )
    if active_plan:
        active_plan.estado = "suspendido"

    # 2. Lógica de MikroTik (si es static y tiene IP, o pppoe con secret)
    if client.access_method == "static" and client.static_ip:
        try:
            suspend_ip_in_firewall(client.router, client.static_ip.ip, client.full_name)
            toggle_client_queue(client.router, client.static_ip.ip, disabled=True)
        except Exception as e:
            db.rollback()
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"Fallo al aplicar suspensión en MikroTik: {str(e)}"
            ) from e
    elif client.access_method == "pppoe" and client.pppoe_secret:
        try:
            password_dec = decrypt_secret(client.pppoe_secret.ppp_password)
            profile_name = client.pppoe_secret.profile.name if client.pppoe_secret.profile else "default"
            sync_pppoe_secret_in_router(
                router=client.router,
                username=client.pppoe_secret.ppp_username,
                password=password_dec,
                profile_name=profile_name,
                client_name=client.full_name,
                disabled=True
            )
            disconnect_pppoe_session(client.router, client.pppoe_secret.ppp_username)
        except Exception as e:
            db.rollback()
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"Fallo al aplicar suspensión en MikroTik para cuenta PPPoE: {str(e)}"
            ) from e

    # 3. Crear registro de log
    log = SuspensionLog(
        client_id=client.id,
        reason=reason,
        suspended_at=datetime.now(),
        user_id=current_user.id
    )
    db.add(log)
    db.commit()
    db.refresh(log)

    log_event(
        db, AuditAction.SUSPEND_CLIENT,
        entity_type="Client", entity_id=str(client.id), entity_name=client.full_name,
        user_id=current_user.id, user_name=current_user.name,
        detail={"reason": reason, "reactivate_at": reactivate_at.isoformat() if reactivate_at else None},
    )

    return log



@router.post("/{client_id}/reactivate", response_model=SuspensionLogResponse)
def reactivate_client(
    client_id: uuid.UUID,
    db: DBSession,
    current_user: CurrentUser,
    waive_reconnection: bool = False,
    waive_reason: str | None = None,
) -> SuspensionLog:
    """
    Reactiva a un cliente suspendido:
    - Cambia estado a activo (client.active = True).
    - Cambia estado del plan suspendido de vuelta a 'activo'.
    - Remueve IP de address-list 'suspendidos' en MikroTik.
    - Habilita la cola simple en MikroTik.
    - Cierra el registro en SuspensionLog.
    - Si estaba suspendido por mora y el cargo por reconexión está activo, lo deja para la próxima
      factura mensual. Un administrador puede exonerarlo (`waive_reconnection`, con motivo).
    """
    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")
    if client.terminated_at is not None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="El cliente está dado de baja.")
    if client.active:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="El cliente ya está activo.")
    waive_reason = (waive_reason or "").strip() or None
    if waive_reconnection:
        if current_user.role != "admin":
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN, detail="Solo un administrador puede exonerar el cargo por reconexión."
            )
        if not waive_reason:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST, detail="Indica el motivo para exonerar el cargo por reconexión."
            )
    reconnection_charge = reconnection.charge_on_reactivation(
        db, client, reconnection.open_suspension(db, client), user=current_user,
        waive_reason=waive_reason if waive_reconnection else None,
    )

    # 1. Actualizar estado
    client.active = True
    client.scheduled_reactivation = None

    suspended_plan = (
        db.query(ClientPlan)
        .filter(ClientPlan.cliente_id == client.id, ClientPlan.estado == "suspendido")
        .first()
    )
    if suspended_plan:
        suspended_plan.estado = "activo"

    # 2. Lógica de MikroTik (si es static y tiene IP, o pppoe con secret)
    if client.access_method == "static" and client.static_ip:
        try:
            unsuspend_ip_in_firewall(client.router, client.static_ip.ip)
            toggle_client_queue(client.router, client.static_ip.ip, disabled=False)
        except Exception as e:
            db.rollback()
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"Fallo al revertir suspensión en MikroTik: {str(e)}"
            ) from e
    elif client.access_method == "pppoe" and client.pppoe_secret:
        try:
            password_dec = decrypt_secret(client.pppoe_secret.ppp_password)
            profile_name = client.pppoe_secret.profile.name if client.pppoe_secret.profile else "default"
            sync_pppoe_secret_in_router(
                router=client.router,
                username=client.pppoe_secret.ppp_username,
                password=password_dec,
                profile_name=profile_name,
                client_name=client.full_name,
                disabled=False
            )
        except Exception as e:
            db.rollback()
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"Fallo al reactivar cuenta PPPoE en MikroTik: {str(e)}"
            ) from e

    # 3. Actualizar registro de log activo (el último con reactivated_at nula)
    log = (
        db.query(SuspensionLog)
        .filter(SuspensionLog.client_id == client.id, SuspensionLog.reactivated_at == None)
        .order_by(SuspensionLog.suspended_at.desc())
        .first()
    )
    if not log:
        # Si no había un log de suspensión activo por algún motivo, crear uno vacío para retornar
        log = SuspensionLog(
            client_id=client.id,
            reason="Reactivación sin log de suspensión previo",
            suspended_at=datetime.now(),
        )
        db.add(log)

    log.reactivated_at = datetime.now()
    log.user_id = current_user.id  # Usuario que reactiva
    db.commit()
    db.refresh(log)

    detail = None
    if reconnection_charge is not None:
        detail = {
            "reconnection_fee": float(reconnection_charge.amount),
            "reconnection_waived": reconnection_charge.status == "waived",
            "waive_reason": reconnection_charge.waive_reason,
        }
    log_event(
        db, AuditAction.ACTIVATE_CLIENT,
        entity_type="Client", entity_id=str(client.id), entity_name=client.full_name,
        user_id=current_user.id, user_name=current_user.name, detail=detail,
    )

    return log



@router.get("/{client_id}/reconnection-fee")
def get_reconnection_fee(client_id: uuid.UUID, db: DBSession, _: CurrentUser) -> dict:
    """Si reactivar ahora al cliente genera cargo por reconexión y de cuánto (para el diálogo de reactivar)."""
    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")
    return reconnection.preview(db, client)



@router.post("/{client_id}/defer-suspension")
def defer_client_suspension(
    client_id: uuid.UUID,
    defer_until: datetime,
    reason: str,
    db: DBSession,
    current_user: CurrentUser,
) -> dict:
    """
    Programa una suspensión futura para el cliente:
    - El cliente permanece activo.
    - Se guarda la fecha programada en scheduled_suspension.
    - El scheduler ejecutará la suspensión cuando llegue esa fecha.
    """
    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")
    if not client.active:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="El cliente ya está suspendido.")
    if _is_in_the_past(defer_until):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="La fecha de aplazamiento debe ser futura.")

    client.scheduled_suspension = defer_until
    client.scheduled_suspension_reason = reason
    db.commit()

    log_event(
        db, AuditAction.SUSPEND_CLIENT,
        entity_type="Client", entity_id=str(client.id), entity_name=client.full_name,
        user_id=current_user.id, user_name=current_user.name,
        detail={"reason": reason, "deferred_until": defer_until.isoformat(), "type": "deferral"},
    )

    return {"detail": "Suspensión programada correctamente.", "defer_until": defer_until.isoformat()}



@router.delete("/{client_id}/defer-suspension")
def cancel_deferred_suspension(
    client_id: uuid.UUID,
    db: DBSession,
    current_user: CurrentUser,
) -> dict:
    """Cancela una suspensión programada, dejando al cliente activo sin fecha de corte."""
    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")
    if not client.scheduled_suspension:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="El cliente no tiene ninguna suspensión programada.")

    client.scheduled_suspension = None
    client.scheduled_suspension_reason = None
    db.commit()

    log_event(
        db, AuditAction.ACTIVATE_CLIENT,
        entity_type="Client", entity_id=str(client.id), entity_name=client.full_name,
        user_id=current_user.id, user_name=current_user.name,
        detail={"type": "cancel_deferral"},
    )

    return {"detail": "Suspensión programada cancelada correctamente."}



@router.post("/{client_id}/scheduled-reactivation")
def schedule_reactivation(
    client_id: uuid.UUID,
    reactivate_at: datetime,
    db: DBSession,
    current_user: CurrentUser,
) -> dict:
    """
    Programa (o reprograma) la reactivación automática de un cliente que ya está suspendido:
    - El cliente permanece suspendido.
    - Se guarda la fecha en scheduled_reactivation.
    - La tarea process_scheduled_reactivations lo reactivará automáticamente al llegar esa fecha.
    """
    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")
    if client.active:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="El cliente no está suspendido.")
    if _is_in_the_past(reactivate_at):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="La fecha de reactivación debe ser futura.")

    client.scheduled_reactivation = reactivate_at
    db.commit()

    log_event(
        db, AuditAction.ACTIVATE_CLIENT,
        entity_type="Client", entity_id=str(client.id), entity_name=client.full_name,
        user_id=current_user.id, user_name=current_user.name,
        detail={"type": "schedule_reactivation", "reactivate_at": reactivate_at.isoformat()},
    )

    return {"detail": "Reactivación programada correctamente.", "reactivate_at": reactivate_at.isoformat()}



@router.delete("/{client_id}/scheduled-reactivation")
def cancel_scheduled_reactivation(
    client_id: uuid.UUID,
    db: DBSession,
    current_user: CurrentUser,
) -> dict:
    """Cancela la reactivación automática programada de un cliente suspendido, dejándolo suspendido indefinidamente."""
    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")
    if not client.scheduled_reactivation:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="El cliente no tiene ninguna reactivación programada.")

    client.scheduled_reactivation = None
    db.commit()

    log_event(
        db, AuditAction.SUSPEND_CLIENT,
        entity_type="Client", entity_id=str(client.id), entity_name=client.full_name,
        user_id=current_user.id, user_name=current_user.name,
        detail={"type": "cancel_scheduled_reactivation"},
    )

    return {"detail": "Reactivación programada cancelada correctamente."}



@router.get("/{client_id}/suspensions", response_model=list[SuspensionLogResponse])
def get_client_suspension_history(
    client_id: uuid.UUID,
    db: DBSession,
    _: AdminOrTechnician
) -> list[SuspensionLog]:
    """Obtiene el historial de suspensiones de un cliente."""
    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")

    return (
        db.query(SuspensionLog)
        .filter(SuspensionLog.client_id == client_id)
        .order_by(SuspensionLog.suspended_at.desc())
        .all()
    )
