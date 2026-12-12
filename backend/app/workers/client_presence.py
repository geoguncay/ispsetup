"""Tarea Celery: estado de conexión de cada cliente visto desde su router (cada minuto)."""
import asyncio
import logging
from collections import defaultdict
from datetime import datetime, timezone

from sqlalchemy.orm import selectinload

from app.core import database
from app.models.client import Client
from app.models.client_status import ClientStatus
from app.models.router import Router
from app.services import client_history
from app.services.router import client_presence
from app.workers.celery_app import celery_app
from app.workers.locks import single_instance

logger = logging.getLogger(__name__)

TASK_NAME = "app.workers.client_presence.check_client_presence"
# Por router: lecturas + presupuesto de ping, por debajo del soft_time_limit (50 s).
ROUTER_TIMEOUT_SECONDS = client_presence.PING_BUDGET_SECONDS + 12


def build_targets(clients: list[Client], statuses: dict) -> dict:
    """{router_id: [Target]} de los clientes con algo que observar (IP estática o usuario PPPoE)."""
    targets = defaultdict(list)
    for client in clients:
        status = statuses.get(client.id)
        target = client_presence.Target(
            client_id=client.id,
            last_ping_at=status.last_ping_at if status else None,
            suspended=not client.active,
        )
        if client.access_method == "pppoe" and client.pppoe_secret:
            target.ppp_username = client.pppoe_secret.ppp_username
        elif client.static_ip:
            target.ip = client.static_ip.ip
            target.expected_mac = client.static_ip.mac
        else:
            continue
        targets[client.router_id].append(target)
    return targets


@celery_app.task(name=TASK_NAME)
@single_instance(TASK_NAME)
def check_client_presence():
    db = database.SessionLocal()
    now = datetime.now(timezone.utc)
    try:
        routers = {r.id: r for r in db.query(Router).filter(Router.active == True).all()}  # noqa: E712
        if not routers:
            return
        clients = (
            db.query(Client)
            .filter(Client.router_id.in_(list(routers)))
            .options(selectinload(Client.static_ip), selectinload(Client.pppoe_secret))
            .all()
        )
        statuses = {s.client_id: s for s in db.query(ClientStatus).filter(
            ClientStatus.client_id.in_([c.id for c in clients])).all()} if clients else {}
        targets = build_targets(clients, statuses)
        if not targets:
            return
        router_ids = list(targets)
        open_outages = client_history.load_open_outages(
            db, [t.client_id for ts in targets.values() for t in ts])

        async def gather():
            loop = asyncio.get_running_loop()
            return await asyncio.gather(
                *[asyncio.wait_for(
                    loop.run_in_executor(None, client_presence.collect, routers[rid], targets[rid]),
                    ROUTER_TIMEOUT_SECONDS,
                ) for rid in router_ids],
                return_exceptions=True,
            )

        observed = online = 0
        samples = []
        for rid, result in zip(router_ids, asyncio.run(gather()), strict=True):
            if isinstance(result, Exception) or result is None:
                # Router sin respuesta: se conserva el último estado conocido y el historial
                # registra "sin dato" (no es un corte del cliente).
                samples += client_history.record_round(db, rid, targets[rid], None, statuses, open_outages, now)
                continue
            client_presence.apply(db, rid, targets[rid], result, statuses, now)
            samples += client_history.record_round(db, rid, targets[rid], result, statuses, open_outages, now)
            observed += len(result)
            online += sum(1 for obs in result.values() if obs.online)
        client_history.insert_samples(db, samples)
        db.commit()
        logger.info("Presencia: %s clientes observados en %s routers, vistos en línea en esta ronda: %s", observed, len(router_ids), online)
    except Exception as exc:
        logger.error("Error en check_client_presence: %s", exc, exc_info=True)
        db.rollback()
    finally:
        db.close()
