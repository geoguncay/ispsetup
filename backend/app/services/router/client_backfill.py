"""
Sincroniza con MikroTik los clientes estáticos registrados antes de aplicar los ajustes del router.

Mientras `Router.settings_configured` es False, `sync_client_queue` y `sync_ip_in_address_list`
no escriben en el equipo. Al aplicar los ajustes por primera vez se llama a
`sync_router_clients` para crear sus address-lists y colas.
"""
import logging
from contextlib import ExitStack

from sqlalchemy.orm import Session

from app.services.router.plan_params import plan_burst_kwargs
from app.models.client import Client
from app.models.client_plan import ClientPlan
from app.models.router import Router
from app.models.static_ip import StaticIP
from app.services.router.address_list import get_clean_list_name, sync_ip_in_address_list
from app.services.router.router_pool import router_pool
from app.services.router.queue import get_clean_parent_name, sync_client_queue
from app.services.router.sync_queue import enqueue_sync

logger = logging.getLogger(__name__)


def count_router_clients(db: Session, router: Router, include_pppoe: bool = True) -> int:
    """Cuántos clientes activos recorrerá `sync_router_clients` (para dimensionar la barra de progreso)."""
    methods = ["static", "pppoe"] if include_pppoe else ["static"]
    return (
        db.query(Client)
        .filter(Client.router_id == router.id, Client.active == True, Client.access_method.in_(methods))  # noqa: E712
        .count()
    )


def sync_router_clients(
    db: Session, router: Router, include_pppoe: bool = True, on_progress=None
) -> dict:
    """Crea address-list y cola de cada cliente estático activo del router. Falla → se encola.

    Es idempotente: recrea lo que falte (por ejemplo colas borradas a mano en el router) y
    actualiza lo existente. Usa una sola conexión para todos los clientes.
    `on_progress(procesados, sincronizados, pendientes)` se llama tras cada cliente.
    """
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
    processed = 0

    def report() -> None:
        if on_progress:
            on_progress(processed, synced, pending)

    with ExitStack() as stack:
        api = None
        offline = False
        if rows:
            try:
                api = stack.enter_context(router_pool.connect_to(router))
            except Exception as exc:
                # Sin conexión no se intenta cliente por cliente (cada intento tardaría el
                # timeout completo): todo queda encolado para reintento.
                offline = True
                logger.warning("[Backfill] sin conexión a %s: %s", router.name, exc)
        for client, static_ip in rows:
            processed += 1
            client_plan = (
                db.query(ClientPlan)
                .filter(ClientPlan.cliente_id == client.id, ClientPlan.estado == "activo")
                .first()
            )
            p = client_plan.plan if client_plan else None
            list_name = get_clean_list_name(router.address_list or (p.address_list if p else None))
            try:
                if offline:
                    raise ConnectionError("sin conexión al router")
                sync_ip_in_address_list(router, static_ip.ip, client.full_name, list_name=list_name, api=api)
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
                report()
                continue
            parent = get_clean_parent_name(router.parent_queue or p.parent)
            try:
                if offline:
                    raise ConnectionError("sin conexión al router")
                sync_client_queue(
                    router=router,
                    client_name=client.full_name,
                    ip=static_ip.ip,
                    speed_up=p.speed_up_kbps,
                    speed_down=p.speed_down_kbps,
                    plan_name=p.name,
                    burst_threshold_up=p.burst_threshold_up_kbps,
                    burst_threshold_down=p.burst_threshold_down_kbps,
                    **plan_burst_kwargs(p),
                    parent=parent,
                    api=api,
                )
                synced += 1
            except Exception as exc:
                enqueue_sync(db, router.id, client.id, "add_queue", {
                    "client_name": client.full_name,
                    "ip": static_ip.ip,
                    "speed_up": p.speed_up_kbps,
                    "speed_down": p.speed_down_kbps,
                    "plan_name": p.name,
                    "burst_threshold_up": p.burst_threshold_up_kbps,
                    "burst_threshold_down": p.burst_threshold_down_kbps,
                    **plan_burst_kwargs(p),
                    "parent": parent,
                })
                pending += 1
                logger.warning("[Backfill] queue → encolado (%s): %s", client.full_name, exc)
            report()

    def pppoe_progress(done: int, ok: int) -> None:
        if on_progress:
            on_progress(len(rows) + done, synced + ok, pending + done - ok)

    pppoe_total, pppoe_synced = (
        _sync_pppoe_clients(db, router, pppoe_progress) if include_pppoe else (0, 0)
    )
    pending += pppoe_total - pppoe_synced

    if pending:
        db.commit()
    return {"total": len(rows) + pppoe_total, "synced": synced + pppoe_synced, "pending": pending}


def _sync_pppoe_clients(db: Session, router: Router, on_progress=None) -> tuple[int, int]:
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
    for index, (client, secret) in enumerate(secrets, start=1):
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
        if on_progress:
            on_progress(index, synced)
    return len(secrets), synced
