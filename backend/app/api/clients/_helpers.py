"""Clientes: funciones auxiliares compartidas."""

import logging
import uuid
from datetime import UTC, datetime, timedelta

from fastapi import HTTPException, status
from sqlalchemy.orm import Session

from app.core.security import decrypt_secret
from app.models.client import Client
from app.models.client_plan import ClientPlan
from app.models.map_topology import MapAccessPoint, MapLink
from app.schemas.client import (
    ClientConnectionStatus,
    ClientResponse,
)

logger = logging.getLogger(__name__)




def _is_in_the_past(dt: datetime) -> bool:
    """
    Compara una fecha con el momento actual de forma segura frente a zonas horarias:
    el navegador del usuario envía la fecha ya convertida a UTC (con offset), mientras
    que el reloj del servidor puede estar en cualquier zona horaria local. Normalizamos
    ambos lados a UTC antes de comparar para evitar falsos "la fecha ya pasó".
    """
    if dt.tzinfo is not None:
        return dt.astimezone(UTC) <= datetime.now(UTC)
    return dt <= datetime.now()



def _enrich_client(client: Client, db: Session) -> dict:
    """Enriquece el modelo Client con información de su plan activo, el router y la IP estática."""
    data = ClientResponse.model_validate(client).model_dump()

    # Buscar plan activo (estado == 'activo')
    active_client_plan = (
        db.query(ClientPlan)
        .filter(ClientPlan.cliente_id == client.id, ClientPlan.estado == "activo")
        .first()
    )

    if active_client_plan and active_client_plan.plan:
        data["plan_activo"] = active_client_plan.plan
    else:
        data["plan_activo"] = None

    if client.router:
        data["router_name"] = client.router.name
        data["site_id"] = client.router.site_id
        data["site_name"] = client.router.site_name
    else:
        data["router_name"] = None
        data["site_id"] = None
        data["site_name"] = None

    data["access_point_name"] = client.access_point_name

    # Static IP
    if client.static_ip:
        data["static_ip"] = client.static_ip
    else:
        data["static_ip"] = None

    # PPPoE Secret
    if client.pppoe_secret:
        try:
            decrypted_password = decrypt_secret(client.pppoe_secret.ppp_password)
        except Exception:
            decrypted_password = "[Error al descifrar]"

        data["pppoe_secret"] = {
            "id": client.pppoe_secret.id,
            "client_id": client.pppoe_secret.client_id,
            "router_id": client.pppoe_secret.router_id,
            "ppp_username": client.pppoe_secret.ppp_username,
            "profile_id": client.pppoe_secret.profile_id,
            "ppp_password": decrypted_password,
            "created_at": client.pppoe_secret.created_at,
            "updated_at": client.pppoe_secret.updated_at,
        }
    else:
        data["pppoe_secret"] = None

    # Equipos de inventario asignados
    inventory_items = []
    for assignment in client.inventory_items:
        item = assignment.inventory_item
        inventory_items.append({
            "id": assignment.id,
            "inventory_item_id": assignment.inventory_item_id,
            "quantity": assignment.quantity,
            "serial_number": assignment.serial_number,
            "mac": assignment.mac,
            # Con "usa la IP del cliente" se muestra siempre la IP vigente de la conexión.
            "ip_address": (
                client.static_ip.ip
                if assignment.uses_client_ip and client.static_ip
                else assignment.ip_address
            ),
            "uses_client_ip": assignment.uses_client_ip,
            "snmp_enabled": assignment.snmp_enabled,
            "notes": assignment.notes,
            "assigned_at": assignment.assigned_at,
            "item_name": item.name if item else None,
            "item_code": item.code if item else None,
            "item_model": item.model if item else None,
            "item_category": item.category if item else None,
        })
    data["inventory_items"] = inventory_items
    data["connection_status"] = _connection_status(client)

    return data



# Más de esto sin una ronda del worker de presencia (cada 60 s) = datos viejos.
CONNECTION_STATUS_STALE_AFTER = timedelta(minutes=5)



def _connection_status(client: Client) -> dict | None:
    status = client.connection_status
    if status is None:
        return None
    data = ClientConnectionStatus.model_validate(status).model_dump()
    checked_at = status.checked_at if status.checked_at.tzinfo else status.checked_at.replace(tzinfo=UTC)
    data["stale"] = datetime.now(UTC) - checked_at > CONNECTION_STATUS_STALE_AFTER
    return data



def _validate_access_point(db: Session, ap_id: uuid.UUID | None) -> uuid.UUID | None:
    if ap_id is None:
        return None
    ap = db.get(MapAccessPoint, ap_id)
    if not ap or not ap.active:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="El punto de acceso (AP) especificado no existe o está inactivo.",
        )
    return ap.id



def _sync_client_ap_link(db: Session, client_id: uuid.UUID, ap_id: uuid.UUID | None) -> None:
    """Mantiene sincronizado el enlace en MapLink (ap -> client) con `Client.access_point_id`."""
    existing_links = (
        db.query(MapLink)
        .filter(
            ((MapLink.source_type == "ap") & (MapLink.target_type == "client") & (MapLink.target_id == client_id))
            | ((MapLink.target_type == "ap") & (MapLink.source_type == "client") & (MapLink.source_id == client_id))
        )
        .all()
    )
    already_linked = False
    for link in existing_links:
        link_ap_id = link.source_id if link.source_type == "ap" else link.target_id
        if ap_id is not None and link_ap_id == ap_id and not already_linked:
            already_linked = True
        else:
            db.delete(link)
    if ap_id is not None and not already_linked:
        db.add(MapLink(
            kind="ap",
            source_type="ap",
            source_id=ap_id,
            target_type="client",
            target_id=client_id,
        ))
