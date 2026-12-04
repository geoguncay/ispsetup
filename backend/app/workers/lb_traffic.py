"""
Tarea Celery: monitoreo periódico de interfaces de balanceadores de carga.

Mismo patrón que app.workers.traffic.poll_traffic, pero sin el límite de 20
interfaces (aquí se reportan TODAS) y sin filtrar las caídas/deshabilitadas,
para que la UI pueda mostrar el estado up/down real de cada puerto.
"""
import asyncio
import json
import logging
import uuid
from datetime import datetime, timedelta, timezone

from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core import database
from app.core.redis import LB_INTERFACES_PREFIX, LB_INTERFACES_TTL
from app.models.load_balancer import LoadBalancer
from app.models.load_balancer_interface_sample import LoadBalancerInterfaceSample
from app.models.load_balancer_port_event import LoadBalancerPortEvent
from app.services.load_balancer.stats import purge_old_data, rollup_load_balancer
from app.services.router.router_pool import router_pool
from app.workers.celery_app import celery_app
from app.workers.locks import single_instance

logger = logging.getLogger(__name__)

POLL_LB_TIMEOUT_SECONDS = 4.5

# Estado previo de cada puerto (para detectar cambios) y retención del historial de eventos.
PORT_STATE_TTL = 7 * 24 * 3600  # segundos
PORT_EVENT_RETENTION_DAYS = 90


def ensure_partition_exists(db: Session, dt: datetime) -> str:
    """Asegura la partición mensual de lb_interface_samples. No-op en SQLite."""
    if db.bind.dialect.name == "sqlite":
        return "lb_interface_samples"

    partition_name = f"lb_interface_samples_y{dt.year}m{dt.month:02d}"
    start_date = f"{dt.year}-{dt.month:02d}-01"
    next_month = dt.month + 1
    next_year = dt.year
    if next_month > 12:
        next_month = 1
        next_year += 1
    end_date = f"{next_year}-{next_month:02d}-01"

    query = f"""
    CREATE TABLE IF NOT EXISTS {partition_name}
    PARTITION OF lb_interface_samples
    FOR VALUES FROM ('{start_date}') TO ('{end_date}');
    """
    try:
        db.execute(text(query))
        db.commit()
        logger.debug(f"Partición de base de datos verificada: {partition_name}")
    except Exception as e:
        db.rollback()
        logger.error(f"Error al crear partición {partition_name}: {e}")
    return partition_name


def _collect_addressing(api) -> tuple[dict, dict] | None:
    """
    IP asignada (`/ip/address`, incluye las que entrega DHCP) y gateway vigente del
    cliente DHCP por interfaz. Es información accesoria: si falla devuelve None y el
    sondeo de interfaces sigue funcionando sin ella (sin generar falsos cambios de IP).
    """
    addresses: dict[str, str] = {}
    gateways: dict[str, str] = {}
    try:
        for entry in list(api("/ip/address/print")):
            iface, address = entry.get("interface"), entry.get("address")
            if iface and address and iface not in addresses:
                addresses[iface] = address.split("/")[0]
        for client in list(api("/ip/dhcp-client/print")):
            iface, gateway = client.get("interface"), client.get("gateway")
            if iface and gateway:
                gateways[iface] = gateway
    except Exception as e:
        logger.warning(f"No se pudo leer direccionamiento de interfaces: {e}")
        return None
    return addresses, gateways


def sync_poll_load_balancer(lb: LoadBalancer) -> list[dict]:
    """
    Consulta síncrona a un balanceador MikroTik para obtener TODAS sus interfaces.
    Diseñado para ejecutarse concurrentemente en un hilo separado.
    """
    samples: list[dict] = []
    try:
        with router_pool.connect_to(lb) as api:
            iface_list = list(api("/interface/print"))
            addressing = _collect_addressing(api)
            for iface in iface_list:
                running = iface.get("running") == "true" or iface.get("running") is True
                disabled = iface.get("disabled") == "true" or iface.get("disabled") is True
                sample = {
                    "load_balancer_id": lb.id,
                    "interface_name": iface.get("name"),
                    "running": running,
                    "disabled": disabled,
                    "rx_bytes": int(iface.get("rx-byte", 0) or 0),
                    "tx_bytes": int(iface.get("tx-byte", 0) or 0),
                }
                if addressing is not None:  # ausente = no se pudo leer, distinto de "sin IP"
                    sample["address"] = addressing[0].get(iface.get("name"))
                    sample["gateway"] = addressing[1].get(iface.get("name"))
                samples.append(sample)
    except Exception as e:
        logger.error(f"Fallo de conexión al colectar interfaces en balanceador {lb.name}: {e}")
        return []
    return samples


async def calculate_rates(
    load_balancer_id: uuid.UUID, samples: list[dict], now: datetime, redis_conn
) -> list[dict]:
    """Calcula bps de cada interfaz a partir del delta de bytes y tiempo (igual que traffic.py)."""
    now_ts = now.timestamp()

    for sample in samples:
        cache_key = f"lb:iface_bytes:{load_balancer_id}:{sample['interface_name']}"
        prev_raw = await redis_conn.get(cache_key)
        rx_rate = 0
        tx_rate = 0

        if prev_raw:
            try:
                prev = json.loads(prev_raw)
                time_diff = now_ts - prev["ts"]
                if time_diff > 0.1:
                    diff_rx = sample["rx_bytes"] - prev["rx_bytes"]
                    diff_tx = sample["tx_bytes"] - prev["tx_bytes"]
                    if diff_rx >= 0 and diff_tx >= 0:
                        rx_rate = int((diff_rx * 8) / time_diff)
                        tx_rate = int((diff_tx * 8) / time_diff)
            except Exception as e:
                logger.error(f"Error al calcular velocidad de interfaz {sample['interface_name']}: {e}")

        await redis_conn.setex(cache_key, 60, json.dumps({
            "rx_bytes": sample["rx_bytes"],
            "tx_bytes": sample["tx_bytes"],
            "ts": now_ts,
        }))
        sample["rx_rate"] = rx_rate
        sample["tx_rate"] = tx_rate

    return samples


def _port_status(sample: dict) -> str:
    if sample["disabled"]:
        return "disabled"
    return "up" if sample["running"] else "down"


async def detect_port_events(
    load_balancer_id: uuid.UUID, samples: list[dict], now: datetime, redis_conn
) -> list[LoadBalancerPortEvent]:
    """
    Compara el estado de cada puerto con el del sondeo anterior (guardado en Redis) y
    devuelve los eventos de cambio: link_down / link_up (enlace físico) y
    disabled / enabled (puerto deshabilitado por configuración).

    No emite nada en el primer sondeo de un puerto (no hay estado previo), y solo se
    llama con sondeos exitosos: un balanceador inalcanzable no cuenta como puertos caídos.
    """
    now_ts = now.timestamp()
    events: list[LoadBalancerPortEvent] = []

    def _event(iface: str, event_type: str, duration: int | None = None, detail: str | None = None) -> None:
        events.append(LoadBalancerPortEvent(
            id=uuid.uuid4(),
            load_balancer_id=load_balancer_id,
            interface_name=iface,
            event_type=event_type,
            duration_seconds=duration,
            detail=detail,
            created_at=now,
        ))

    for sample in samples:
        iface = sample["interface_name"]
        current = _port_status(sample)
        state_key = f"lb:iface_state:{load_balancer_id}:{iface}"
        since = now_ts

        prev_raw = await redis_conn.get(state_key)
        prev = None
        if prev_raw:
            try:
                prev = json.loads(prev_raw)
            except Exception as e:
                logger.error(f"Estado previo inválido de la interfaz {iface}: {e}")

        if prev and prev.get("status") != current:
            previous_status = prev["status"]
            elapsed = max(0, int(now_ts - prev.get("since", now_ts)))
            if current == "disabled":
                _event(iface, "disabled")
            else:
                if previous_status == "disabled":
                    _event(iface, "enabled", elapsed)
                if current == "down":
                    _event(iface, "link_down")
                elif previous_status == "down":
                    _event(iface, "link_up", elapsed)
        elif prev:
            since = prev.get("since", now_ts)  # sin cambio: se conserva desde cuándo está así

        # IP y gateway: solo se comparan si este sondeo pudo leerlos (la clave existe) y el
        # anterior también; si no, se conserva el último valor conocido.
        address, gateway = (prev or {}).get("address"), (prev or {}).get("gateway")
        if "address" in sample:
            if prev and "known_addressing" in prev:
                if address != sample["address"]:
                    _event(iface, "ip_changed", detail=f"{address or 'sin IP'} → {sample['address'] or 'sin IP'}")
                if gateway != sample["gateway"]:
                    _event(iface, "gateway_changed", detail=f"{gateway or 'sin gateway'} → {sample['gateway'] or 'sin gateway'}")
            address, gateway = sample["address"], sample["gateway"]

        state = {"status": current, "since": since, "address": address, "gateway": gateway}
        if "address" in sample or (prev and "known_addressing" in prev):
            state["known_addressing"] = True
        await redis_conn.setex(state_key, PORT_STATE_TTL, json.dumps(state))

    return events


@celery_app.task(name="app.workers.lb_traffic.poll_lb_interfaces")
@single_instance("app.workers.lb_traffic.poll_lb_interfaces")
def poll_lb_interfaces():
    """
    Tarea Celery periódica ejecutada cada 5 segundos.
    1. Asegura la partición de lb_interface_samples del mes actual.
    2. Sondea TODAS las interfaces de cada balanceador activo, en paralelo.
    3. Calcula tasas bps, guarda las muestras, cachea el snapshot actual en
       Redis (para GET .../interfaces) y lo publica por Pub/Sub (para el
       WebSocket de tráfico en vivo).
    """
    db = database.SessionLocal()
    now = datetime.now(timezone.utc)

    try:
        ensure_partition_exists(db, now)

        load_balancers = db.query(LoadBalancer).filter(LoadBalancer.active == True).all()
        if not load_balancers:
            logger.debug("No hay balanceadores activos para monitorear.")
            return

        async def _run_async_gathering():
            import redis.asyncio as aioredis
            from app.core.config import settings

            local_redis = aioredis.from_url(
                settings.REDIS_URL, encoding="utf-8", decode_responses=True,
            )
            try:
                loop = asyncio.get_running_loop()
                tasks = [
                    asyncio.wait_for(
                        loop.run_in_executor(None, sync_poll_load_balancer, lb),
                        timeout=POLL_LB_TIMEOUT_SECONDS,
                    )
                    for lb in load_balancers
                ]
                results = await asyncio.gather(*tasks, return_exceptions=True)

                db_records = []
                for lb, result in zip(load_balancers, results):
                    if isinstance(result, Exception):
                        if isinstance(result, asyncio.TimeoutError):
                            logger.warning(
                                f"Timeout colectando interfaces en balanceador {lb.name} "
                                f"tras {POLL_LB_TIMEOUT_SECONDS}s"
                            )
                        else:
                            logger.error(f"Error colectando interfaces en balanceador {lb.name}: {result}")
                        continue
                    if not result:
                        continue

                    enriched = await calculate_rates(lb.id, result, now, local_redis)
                    db_records.extend(await detect_port_events(lb.id, enriched, now, local_redis))

                    for sample in enriched:
                        db_records.append(LoadBalancerInterfaceSample(
                            id=uuid.uuid4(),
                            load_balancer_id=sample["load_balancer_id"],
                            interface_name=sample["interface_name"],
                            running=sample["running"],
                            disabled=sample["disabled"],
                            rx_bytes=sample["rx_bytes"],
                            tx_bytes=sample["tx_bytes"],
                            rx_rate=sample["rx_rate"],
                            tx_rate=sample["tx_rate"],
                            timestamp=now,
                        ))

                    snapshot = [
                        {
                            "name": s["interface_name"],
                            "running": s["running"],
                            "disabled": s["disabled"],
                            "rx_bytes": s["rx_bytes"],
                            "tx_bytes": s["tx_bytes"],
                            "rx_rate": s["rx_rate"],
                            "tx_rate": s["tx_rate"],
                            "address": s.get("address"),
                            "gateway": s.get("gateway"),
                        }
                        for s in enriched
                    ]

                    try:
                        await local_redis.setex(
                            f"{LB_INTERFACES_PREFIX}{lb.id}", LB_INTERFACES_TTL, json.dumps(snapshot)
                        )
                        await local_redis.publish(
                            f"lb_traffic:{lb.id}",
                            json.dumps({
                                "load_balancer_id": str(lb.id),
                                "timestamp": now.isoformat(),
                                "interfaces": snapshot,
                            }),
                        )
                    except Exception as publish_err:
                        logger.error(f"Error publicando tráfico en Redis para {lb.name}: {publish_err}")

                if db_records:
                    db.bulk_save_objects(db_records)
                    db.commit()
                    logger.info(f"Muestras de interfaces de balanceadores guardadas: {len(db_records)} registros.")

                # Purga del historial de eventos (una vez cada ~10 min, no en cada sondeo).
                if now.minute % 10 == 0 and now.second < 5:
                    cutoff = now - timedelta(days=PORT_EVENT_RETENTION_DAYS)
                    db.query(LoadBalancerPortEvent).filter(LoadBalancerPortEvent.created_at < cutoff).delete()
                    db.commit()
            finally:
                await local_redis.aclose()

        asyncio.run(_run_async_gathering())

    except Exception as e:
        logger.error(f"Error general en poll_lb_interfaces: {e}", exc_info=True)
    finally:
        db.close()


@celery_app.task(name="app.workers.lb_traffic.rollup_lb_samples")
@single_instance("app.workers.lb_traffic.rollup_lb_samples")
def rollup_lb_samples():
    """
    Resume por hora las muestras de cada balanceador (activos o no) y después borra el
    detalle vencido. Si el resumen de uno falla, su detalle no se borra.
    """
    db = database.SessionLocal()
    now = datetime.now(timezone.utc)
    try:
        for (load_balancer_id,) in db.query(LoadBalancer.id).all():
            try:
                written = rollup_load_balancer(db, load_balancer_id, now)
                purge_old_data(db, load_balancer_id, now)
                logger.info(f"Resumen de interfaces del balanceador {load_balancer_id}: {written} filas.")
            except Exception as e:
                db.rollback()
                logger.error(f"Error resumiendo muestras del balanceador {load_balancer_id}: {e}", exc_info=True)
    finally:
        db.close()

