"""
Migración masiva de clientes de un router a otro: simulación (conflictos) y ejecución.

Orden por cliente, para no dejar a nadie sin servicio:
  1. Crear la configuración en el router destino (address-list y cola, o perfil y secreto PPPoE).
     Si falla, el cliente no cambia (y se avisa de que puede haber configuración parcial en el destino).
  2. Mover el cliente en la base de datos (router, IP, secreto/perfil) y confirmar.
  3. Quitar la configuración del router origen. Si falla, la baja va a la cola de sincronización
     (`router_sync_queue`) y el cliente queda migrado igualmente.
Los clientes inactivos se mueven sin activarlos: no se crea su IP en el destino y su secreto PPPoE
se crea deshabilitado, igual que al editarlos individualmente.
"""
import ipaddress
import logging
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field

from sqlalchemy.orm import Session, joinedload

from app.services.router.plan_params import plan_burst_kwargs
from app.core.security import decrypt_secret
from app.models.client import Client
from app.models.pppoe_profile import PPPoEProfile
from app.models.pppoe_secret import PPPoESecret
from app.models.router import Router
from app.models.static_ip import StaticIP
from app.schemas.bulk_migrate_router import MigrationSpec
from app.services.client_export import apply_client_filters
from app.services.plan_assignment import current_plan_of

logger = logging.getLogger(__name__)

MAX_MIGRATION_CLIENTS = 5000
ITEM_KEYS = ("client_id", "name", "cedula", "access_method", "active", "from_ip", "to_ip", "username")


class MigrationSpecError(Exception):
    """La combinación de routers no es válida (400)."""


class SelectionTooLarge(Exception):
    pass


@dataclass
class MigrationBuild:
    from_router: Router
    to_router: Router
    items: list[dict] = field(default_factory=list)
    conflicts: list[dict] = field(default_factory=list)


def _slim(item: dict) -> dict:
    return {k: item.get(k) for k in ITEM_KEYS}


def check_routers(db: Session, from_id: uuid.UUID, to_id: uuid.UUID) -> tuple[Router, Router]:
    if from_id == to_id:
        raise MigrationSpecError("El router origen y el destino deben ser distintos.")
    origin, dest = db.get(Router, from_id), db.get(Router, to_id)
    if origin is None or dest is None:
        raise MigrationSpecError("El router origen o el destino no existe.")
    if not dest.active:
        raise MigrationSpecError("El router destino está inactivo.")
    return origin, dest


def build_migration(db: Session, spec: MigrationSpec) -> MigrationBuild:
    origin, dest = check_routers(db, spec.from_router_id, spec.to_router_id)
    out = MigrationBuild(from_router=origin, to_router=dest)

    sel = spec.selection
    query = apply_client_filters(
        db.query(Client).options(joinedload(Client.static_ip), joinedload(Client.pppoe_secret)),
        router_id=origin.id, plan_id=sel.plan_id, active=sel.active, access_method=sel.access_method, search=sel.search,
    )
    file_ips: dict[str, str] = {}
    if spec.ip_mode == "file":
        file_ips = {str(r.get("cedula", "")).strip(): str(r.get("ip", "")).strip() for r in spec.ip_rows if str(r.get("cedula", "")).strip()}
        query = query.filter(Client.cedula.in_(file_ips.keys()))
    elif sel.cedulas:
        query = query.filter(Client.cedula.in_({c.strip() for c in sel.cedulas if c.strip()}))
    if query.count() > MAX_MIGRATION_CLIENTS:
        raise SelectionTooLarge(f"La selección supera {MAX_MIGRATION_CLIENTS} clientes. Aplica más filtros.")
    clients = query.order_by(Client.last_name, Client.first_name).all()

    dest_ips = {ip for (ip,) in db.query(StaticIP.ip).filter(StaticIP.router_id == dest.id)}
    dest_users = {u for (u,) in db.query(PPPoESecret.ppp_username).filter(PPPoESecret.router_id == dest.id)}
    batch_ips: set[str] = set()

    for c in clients:
        item = {
            "client_id": str(c.id), "name": c.full_name, "cedula": c.cedula,
            "access_method": c.access_method, "active": c.active,
            "from_ip": None, "to_ip": None, "username": None,
        }
        reason = None
        if c.access_method == "static":
            old_ip = c.static_ip.ip if c.static_ip else None
            item["from_ip"] = old_ip
            if not old_ip:
                reason = "Sin IP registrada"
            else:
                new_ip = file_ips.get(c.cedula, "") if spec.ip_mode == "file" else old_ip
                item["to_ip"] = new_ip or None
                try:
                    ipaddress.ip_address(new_ip)
                except ValueError:
                    reason = "Falta la IP nueva en el archivo" if not new_ip else f"IP nueva «{new_ip}» inválida"
                else:
                    if new_ip in dest_ips:
                        reason = f"La IP {new_ip} ya está asignada en el router destino"
                    elif new_ip in batch_ips:
                        reason = f"La IP {new_ip} se repite en esta migración"
                    else:
                        batch_ips.add(new_ip)
        else:
            if not c.pppoe_secret:
                reason = "Sin usuario PPPoE registrado"
            else:
                item["username"] = c.pppoe_secret.ppp_username
                if c.pppoe_secret.ppp_username in dest_users:
                    reason = f"El usuario PPPoE «{c.pppoe_secret.ppp_username}» ya existe en el router destino"
                elif current_plan_of(db, c) is None:
                    reason = "Sin plan activo (necesario para crear el perfil en el destino)"
        if reason:
            out.conflicts.append({**item, "reason": reason})
        else:
            out.items.append(item)
    return out


def summarize(build: MigrationBuild, sample: int = 200) -> dict:
    kinds = {"static": 0, "pppoe": 0}
    for i in build.items:
        kinds[i["access_method"]] = kinds.get(i["access_method"], 0) + 1
    reasons: dict[str, int] = {}
    for c in build.conflicts:
        reasons[c["reason"]] = reasons.get(c["reason"], 0) + 1
    return {
        "from_router": build.from_router.name,
        "to_router": build.to_router.name,
        "to_migrate": len(build.items),
        "conflicts": len(build.conflicts),
        "static": kinds["static"],
        "pppoe": kinds["pppoe"],
        "inactive": sum(1 for i in build.items if not i["active"]),
        "items": build.items[:sample],
        "conflict_items": build.conflicts[:sample],
        "conflict_reasons": [{"reason": r, "count": n} for r, n in sorted(reasons.items(), key=lambda kv: -kv[1])[:10]],
    }


def _create_in_destination(db: Session, client: Client, item: dict, dest: Router) -> None:
    """Paso 1 (red). Lanza si falla."""
    from app.services.router.address_list import get_clean_list_name, sync_ip_in_address_list
    from app.services.router.pppoe import sync_pppoe_profile_in_router, sync_pppoe_secret_in_router
    from app.services.router.queue import get_clean_parent_name, sync_client_queue

    plan = current_plan_of(db, client)
    if client.access_method == "static":
        if not client.active:
            return  # un cliente inactivo no se publica en el destino
        sync_ip_in_address_list(dest, item["to_ip"], client.full_name,
                                list_name=get_clean_list_name(dest.address_list or (plan.address_list if plan else None)))
        if plan:
            sync_client_queue(
                router=dest, client_name=client.full_name, ip=item["to_ip"],
                speed_up=plan.speed_up_kbps, speed_down=plan.speed_down_kbps, plan_name=plan.name,
                limit_at_up=plan.limit_at_up_kbps, limit_at_down=plan.limit_at_down_kbps,
                burst_threshold_up=plan.burst_threshold_up_kbps, burst_threshold_down=plan.burst_threshold_down_kbps,
                **plan_burst_kwargs(plan),
                priority=plan.priority, parent=get_clean_parent_name(dest.parent_queue or plan.parent),
            )
    else:
        sync_pppoe_profile_in_router(dest, plan)
        sync_pppoe_secret_in_router(
            router=dest, username=client.pppoe_secret.ppp_username,
            password=decrypt_secret(client.pppoe_secret.ppp_password),
            profile_name=plan.name, client_name=client.full_name, disabled=not client.active,
        )


def _move_in_database(db: Session, client: Client, item: dict, dest: Router) -> None:
    """Paso 2 (base de datos). Quien llama confirma con commit."""
    if client.access_method == "static":
        client.static_ip.router_id = dest.id
        client.static_ip.ip = item["to_ip"]
    else:
        plan = current_plan_of(db, client)
        profile = db.query(PPPoEProfile).filter(PPPoEProfile.router_id == dest.id, PPPoEProfile.name == plan.name).first()
        if not profile:
            profile = PPPoEProfile(
                name=plan.name, speed_down_mbps=plan.speed_down_mbps, speed_up_mbps=plan.speed_up_mbps, router_id=dest.id,
            )
            db.add(profile)
            db.flush()
        client.pppoe_secret.router_id = dest.id
        client.pppoe_secret.profile_id = profile.id
    client.router_id = dest.id


def _remove_from_origin(db: Session, client: Client, item: dict, origin: Router) -> bool:
    """Paso 3. Devuelve True si alguna baja quedó pendiente en la cola de sincronización."""
    from app.services.router.address_list import remove_ip_from_address_list
    from app.services.router.pppoe import remove_pppoe_secret_from_router
    from app.services.router.queue import remove_client_queue
    from app.services.router.sync_queue import enqueue_sync

    pending = False
    steps: list[tuple[str, dict, Callable[[], None]]] = []
    if client.access_method == "static":
        if client.active and item["from_ip"]:
            ip = item["from_ip"]
            steps = [
                ("remove_from_address_list", {"ip": ip}, lambda: remove_ip_from_address_list(origin, ip)),
                ("remove_queue", {"ip": ip}, lambda: remove_client_queue(origin, ip)),
            ]
    else:
        user = item["username"]
        steps = [("remove_pppoe_secret", {"username": user}, lambda: remove_pppoe_secret_from_router(origin, user))]
    for op, payload, run in steps:
        try:
            run()
        except Exception as exc:
            logger.warning("[Migración] baja %s en %s encolada (%s): %s", op, origin.name, item["cedula"], exc)
            enqueue_sync(db, origin.id, client.id, op, payload)
            pending = True
    if pending:
        db.commit()
    return pending


def execute_migration(
    db: Session,
    items: list[dict],
    from_router_id: uuid.UUID,
    to_router_id: uuid.UUID,
    on_progress: Callable[[int, int, int], None] | None = None,
) -> tuple[list[dict], list[dict], int]:
    """Devuelve (migrados, fallidos, bajas_pendientes). Cada migrado conserva origen/destino de IP para poder revertir."""
    origin, dest = db.get(Router, from_router_id), db.get(Router, to_router_id)
    migrated: list[dict] = []
    failures: list[dict] = []
    pending_removals = 0

    for idx, item in enumerate(items):
        try:
            client = db.get(Client, uuid.UUID(item["client_id"]))
            if client is None:
                raise ValueError("El cliente ya no existe.")
            if client.router_id != origin.id:
                raise ValueError("El cliente ya no está en el router origen.")
            if item["access_method"] != client.access_method:
                raise ValueError("El tipo de conexión del cliente cambió desde la simulación.")
            # Revalidación contra el estado actual (puede haber cambiado desde la simulación)
            if client.access_method == "static":
                if db.query(StaticIP).filter(StaticIP.router_id == dest.id, StaticIP.ip == item["to_ip"]).first():
                    raise ValueError(f"La IP {item['to_ip']} ya está asignada en el router destino.")
            elif db.query(PPPoESecret).filter(PPPoESecret.router_id == dest.id, PPPoESecret.ppp_username == item["username"]).first():
                raise ValueError(f"El usuario PPPoE «{item['username']}» ya existe en el router destino.")

            try:
                _create_in_destination(db, client, item, dest)
            except Exception as exc:
                raise ValueError(f"No se pudo configurar el router destino: {exc}. Puede haber quedado configuración parcial en el destino; el cliente sigue en el origen.")

            with db.begin_nested():
                _move_in_database(db, client, item, dest)
            db.commit()
            cleanup_pending = _remove_from_origin(db, client, item, origin)
            pending_removals += 1 if cleanup_pending else 0
            migrated.append({**_slim(item), "cleanup_pending": cleanup_pending})
        except Exception as exc:
            db.rollback()
            failures.append({**_slim(item), "error": str(exc)[:400]})
        if on_progress:
            on_progress(idx + 1, len(migrated), len(failures))
    return migrated, failures, pending_removals
