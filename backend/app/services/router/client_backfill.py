"""
Sincroniza con MikroTik los clientes estáticos registrados antes de aplicar los ajustes del router.

Mientras `Router.settings_configured` es False, `sync_client_queue` y `sync_ip_in_address_list`
no escriben en el equipo. Al aplicar los ajustes por primera vez se llama a
`sync_router_clients` para crear sus address-lists y colas.
"""
import logging

from sqlalchemy.orm import Session

from app.services.router.plan_params import plan_burst_kwargs
from app.models.client import Client
from app.models.client_plan import ClientPlan
from app.models.router import Router
from app.models.static_ip import StaticIP
from app.services.router.address_list import get_clean_list_name, sync_ip_in_address_list
from app.services.router.queue import get_clean_parent_name, sync_client_queue
from app.services.router.sync_queue import enqueue_sync

logger = logging.getLogger(__name__)


def sync_router_clients(db: Session, router: Router) -> dict:
    """Crea address-list y cola de cada cliente estático activo del router. Falla → se encola."""
    rows = (
        db.query(Client, StaticIP)
        .join(StaticIP, StaticIP.client_id == Client.id)
        .filter(
            Client.router_id == router.id,
            Client.access_method == "static",
            Client.active == True,  # noqa: E712
        )
        .all()
    )

    synced = 0
    pending = 0
    for client, static_ip in rows:
        client_plan = (
            db.query(ClientPlan)
            .filter(ClientPlan.cliente_id == client.id, ClientPlan.estado == "activo")
            .first()
        )
        p = client_plan.plan if client_plan else None
        list_name = get_clean_list_name(router.address_list or (p.address_list if p else None))
        try:
            sync_ip_in_address_list(router, static_ip.ip, client.full_name, list_name=list_name)
        except Exception as exc:
            enqueue_sync(db, router.id, client.id, "add_to_address_list", {
                "ip": static_ip.ip,
                "client_name": client.full_name,
                "list_name": list_name,
            })
            pending += 1
            logger.warning("[Backfill] address_list → encolado (%s): %s", client.full_name, exc)
        if not p:
            synced += 1
            continue
        parent = get_clean_parent_name(router.parent_queue or p.parent)
        try:
            sync_client_queue(
                router=router,
                client_name=client.full_name,
                ip=static_ip.ip,
                speed_up=p.speed_up_kbps,
                speed_down=p.speed_down_kbps,
                plan_name=p.name,
                limit_at_up=p.limit_at_up_kbps,
                limit_at_down=p.limit_at_down_kbps,
                burst_threshold_up=p.burst_threshold_up_kbps,
                burst_threshold_down=p.burst_threshold_down_kbps,
                **plan_burst_kwargs(p),
                priority=p.priority,
                parent=parent,
            )
            synced += 1
        except Exception as exc:
            enqueue_sync(db, router.id, client.id, "add_queue", {
                "client_name": client.full_name,
                "ip": static_ip.ip,
                "speed_up": p.speed_up_kbps,
                "speed_down": p.speed_down_kbps,
                "plan_name": p.name,
                "limit_at_up": p.limit_at_up_kbps,
                "limit_at_down": p.limit_at_down_kbps,
                "burst_threshold_up": p.burst_threshold_up_kbps,
                "burst_threshold_down": p.burst_threshold_down_kbps,
                **plan_burst_kwargs(p),
                "priority": p.priority,
                "parent": parent,
            })
            pending += 1
            logger.warning("[Backfill] queue → encolado (%s): %s", client.full_name, exc)

    pppoe_total, pppoe_synced = _sync_pppoe_clients(db, router)
    pending += pppoe_total - pppoe_synced

    if pending:
        db.commit()
    return {"total": len(rows) + pppoe_total, "synced": synced + pppoe_synced, "pending": pending}


def _sync_pppoe_clients(db: Session, router: Router) -> tuple[int, int]:
    """Crea perfil y secret de cada cliente PPPoE activo del router. Falla → se encola."""
    from app.core.security import decrypt_secret
    from app.models.pppoe_secret import PPPoESecret
    from app.services.router.pppoe import sync_pppoe_profile_in_router, sync_pppoe_secret_in_router

    secrets = (
        db.query(Client, PPPoESecret)
        .join(PPPoESecret, PPPoESecret.client_id == Client.id)
        .filter(
            Client.router_id == router.id,
            Client.access_method == "pppoe",
            Client.active == True,  # noqa: E712
        )
        .all()
    )
    synced = 0
    for client, secret in secrets:
        client_plan = (
            db.query(ClientPlan)
            .filter(ClientPlan.cliente_id == client.id, ClientPlan.estado == "activo")
            .first()
        )
        plan = client_plan.plan if client_plan else None
        profile_name = secret.profile.name if secret.profile else (plan.name if plan else "default")
        try:
            if plan:
                sync_pppoe_profile_in_router(router, plan)
            sync_pppoe_secret_in_router(
                router=router,
                username=secret.ppp_username,
                password=decrypt_secret(secret.ppp_password),
                profile_name=profile_name,
                client_name=client.full_name,
                disabled=False,
            )
            synced += 1
        except Exception as exc:
            enqueue_sync(db, router.id, client.id, "add_pppoe_secret", {
                "pppoe_secret_id": str(secret.id),
                "profile_name": profile_name,
                "client_name": client.full_name,
                "disabled": False,
            })
            logger.warning("[Backfill] secret PPPoE → encolado (%s): %s", client.full_name, exc)
    return len(secrets), synced
