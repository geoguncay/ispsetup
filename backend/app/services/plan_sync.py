"""
Propagación a MikroTik de los cambios de un plan del catálogo.

Al editar la velocidad, la ráfaga, el nombre, la address-list o la cola padre de un plan, cada cliente
que lo usa debe quedar igual en el router:

- **IP fija**: address-list y cola simple de cada cliente activo (como hasta ahora).
- **PPPoE**: el perfil PPP del plan en cada router con clientes del plan (activos o suspendidos). Si el
  plan cambió de nombre, se crea el perfil con el nombre nuevo y cada secret pasa a usarlo, conservando
  el estado deshabilitado de los suspendidos. Antes los clientes PPPoE no se actualizaban.

Los errores de un router o de un cliente se registran y no detienen al resto.
"""
from __future__ import annotations

import logging
from dataclasses import dataclass, field

from sqlalchemy.orm import Session

from app.core.security import decrypt_secret
from app.models.client_plan import ClientPlan
from app.models.plan import Plan
from app.models.pppoe_profile import PPPoEProfile

logger = logging.getLogger(__name__)

# Campos del plan que cambian algo en el router.
NETWORK_FIELDS = frozenset({
    "name", "speed_down_kbps", "speed_up_kbps", "burst_threshold_up_kbps", "burst_threshold_down_kbps",
    "burst_limit_up_kbps", "burst_limit_down_kbps", "burst_time_seconds", "address_list", "parent",
})


@dataclass
class PlanSyncResult:
    static_synced: int = 0
    pppoe_routers_synced: int = 0
    pppoe_secrets_synced: int = 0
    errors: list[str] = field(default_factory=list)

    def as_dict(self) -> dict:
        return {
            "static_synced": self.static_synced,
            "pppoe_routers_synced": self.pppoe_routers_synced,
            "pppoe_secrets_synced": self.pppoe_secrets_synced,
            "errors": len(self.errors),
        }


def _sync_static(client, plan: Plan, result: PlanSyncResult) -> None:
    from app.services.router.address_list import get_clean_list_name, sync_ip_in_address_list
    from app.services.router.plan_params import plan_burst_kwargs
    from app.services.router.queue import get_clean_parent_name, sync_client_queue

    try:
        sync_ip_in_address_list(
            client.router, client.static_ip.ip, client.full_name,
            list_name=get_clean_list_name(client.router.address_list or plan.address_list),
        )
        sync_client_queue(
            router=client.router,
            client_name=client.full_name,
            ip=client.static_ip.ip,
            speed_up=plan.speed_up_kbps,
            speed_down=plan.speed_down_kbps,
            plan_name=plan.name,
            burst_threshold_up=plan.burst_threshold_up_kbps,
            burst_threshold_down=plan.burst_threshold_down_kbps,
            **plan_burst_kwargs(plan),
            parent=get_clean_parent_name(client.router.parent_queue or plan.parent),
        )
        result.static_synced += 1
    except Exception as exc:  # noqa: BLE001 — un cliente no debe frenar al resto
        logger.error("Plan %s: fallo al sincronizar la IP fija de %s: %s", plan.name, client.id, exc)
        result.errors.append(f"{client.full_name}: {exc}")


def _profile_for(db: Session, router_id, plan: Plan, old_name: str | None) -> PPPoEProfile:
    """Perfil PPPoE (en la base) del plan en ese router; renombra el del nombre anterior si hace falta."""
    profile = db.query(PPPoEProfile).filter(
        PPPoEProfile.router_id == router_id, PPPoEProfile.name == plan.name,
    ).first()
    if profile is None and old_name and old_name != plan.name:
        profile = db.query(PPPoEProfile).filter(
            PPPoEProfile.router_id == router_id, PPPoEProfile.name == old_name,
        ).first()
        if profile is not None:
            profile.name = plan.name
    if profile is None:
        profile = PPPoEProfile(name=plan.name, router_id=router_id)
        db.add(profile)
    profile.speed_down_mbps = plan.speed_down_mbps
    profile.speed_up_mbps = plan.speed_up_mbps
    db.flush()
    return profile


def _sync_pppoe(db: Session, router, clients: list, plan: Plan, old_name: str | None, result: PlanSyncResult) -> None:
    from app.services.router.pppoe import sync_pppoe_profile_in_router, sync_pppoe_secret_in_router

    try:
        profile = _profile_for(db, router.id, plan, old_name)
        sync_pppoe_profile_in_router(router, plan)
        result.pppoe_routers_synced += 1
    except Exception as exc:  # noqa: BLE001
        logger.error("Plan %s: fallo al sincronizar el perfil PPPoE en el router %s: %s", plan.name, router.name, exc)
        result.errors.append(f"{router.name}: {exc}")
        return

    renamed = bool(old_name and old_name != plan.name)
    for client in clients:
        secret = client.pppoe_secret
        if secret.profile_id == profile.id and not renamed:
            continue
        try:
            secret.profile_id = profile.id
            sync_pppoe_secret_in_router(
                router=router,
                username=secret.ppp_username,
                password=decrypt_secret(secret.ppp_password),
                profile_name=profile.name,
                client_name=client.full_name,
                disabled=not client.active,
            )
            result.pppoe_secrets_synced += 1
        except Exception as exc:  # noqa: BLE001
            logger.error("Plan %s: fallo al mover el secret PPPoE de %s: %s", plan.name, client.id, exc)
            result.errors.append(f"{client.full_name}: {exc}")


def sync_plan_to_routers(db: Session, plan: Plan, old_name: str | None = None) -> PlanSyncResult:
    """Aplica el plan (ya guardado) a los routers de todos sus clientes. Hace commit de los perfiles."""
    result = PlanSyncResult()
    client_plans = (
        db.query(ClientPlan)
        .filter(ClientPlan.plan_id == plan.id, ClientPlan.estado.in_(("activo", "suspendido")))
        .all()
    )
    pppoe_by_router: dict = {}
    for cp in client_plans:
        client = cp.client
        if client is None or client.router is None:
            continue
        if client.access_method == "static" and client.static_ip:
            if client.active and cp.estado == "activo":
                _sync_static(client, plan, result)
        elif client.access_method == "pppoe" and client.pppoe_secret:
            pppoe_by_router.setdefault(client.router.id, (client.router, []))[1].append(client)

    for router, clients in pppoe_by_router.values():
        _sync_pppoe(db, router, clients, plan, old_name, result)

    db.commit()
    return result
