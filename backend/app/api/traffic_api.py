"""
Endpoints API y WebSocket: monitoreo de tráfico en tiempo real e historial.
"""
import logging
import uuid
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, Depends, HTTPException, Query, WebSocket, WebSocketDisconnect, status
from sqlalchemy import Integer, cast, func, or_, text
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.deps import AdminOrTechnician, DBSession, get_db
from app.core.redis import redis_client
from app.core.security import decode_token
from app.models.app_usage_sample import AppUsageSample
from app.models.client import Client
from app.models.router_poll_tick import RouterPollTick
from app.models.system_settings import SystemSettings
from app.models.traffic_rollup import RES_1D, RES_1H, RES_5M
from app.models.traffic_sample import TrafficSample
from app.models.user import User
from app.schemas.traffic import (
    AppUsageRow,
    ClientTrafficHistory,
    InterfaceTrafficPoint,
    TrafficDataPoint,
    TrafficGap,
    TrafficVolumePoint,
    TrafficVolumeTotals,
)
from app.services import traffic_retention
from app.services import traffic_rollups as rollups
from app.services.apps.catalog import icon_for_app

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/traffic", tags=["traffic"])

TRAFFIC_GAP_THRESHOLD = timedelta(seconds=15)
# Por debajo de esta duración se sigue leyendo el crudo (hay pocas filas y da el detalle de 1 min).
ROLLUP_MIN_RANGE = timedelta(hours=6)


def _find_gaps(
    db: Session,
    ts_col,
    filters: tuple,
    start_time: datetime,
    observed_end: datetime,
) -> list[TrafficGap]:
    """Intervalos de más de TRAFFIC_GAP_THRESHOLD sin filas con `filters`, ordenadas por `ts_col`."""
    if observed_end <= start_time:
        return []

    base_filter = (*filters, ts_col >= start_time, ts_col < observed_end)
    first_sample, last_sample = db.query(func.min(ts_col), func.max(ts_col)).filter(*base_filter).one()

    if first_sample is None:
        return [TrafficGap(start=start_time, end=observed_end)]

    if first_sample.tzinfo is None:
        first_sample = first_sample.replace(tzinfo=UTC)
    if last_sample.tzinfo is None:
        last_sample = last_sample.replace(tzinfo=UTC)

    gaps: list[TrafficGap] = []
    if first_sample - start_time > TRAFFIC_GAP_THRESHOLD:
        gaps.append(TrafficGap(start=start_time, end=first_sample))

    if db.bind.dialect.name == "sqlite":
        timestamps = [row[0] for row in db.query(ts_col).filter(*base_filter).order_by(ts_col).all()]
        for previous, current in zip(timestamps, timestamps[1:], strict=False):
            previous = previous if previous.tzinfo else previous.replace(tzinfo=UTC)
            current = current if current.tzinfo else current.replace(tzinfo=UTC)
            if current - previous > TRAFFIC_GAP_THRESHOLD:
                gaps.append(TrafficGap(start=previous, end=current))
    else:
        ordered_samples = (
            db.query(
                ts_col.label("current_timestamp"),
                func.lag(ts_col).over(order_by=ts_col).label("previous_timestamp"),
            )
            .filter(*base_filter)
            .subquery()
        )
        internal_gaps = (
            db.query(ordered_samples.c.previous_timestamp, ordered_samples.c.current_timestamp)
            .filter(
                ordered_samples.c.previous_timestamp.is_not(None),
                ordered_samples.c.current_timestamp - ordered_samples.c.previous_timestamp > TRAFFIC_GAP_THRESHOLD,
            )
            .all()
        )
        gaps.extend(TrafficGap(start=previous, end=current) for previous, current in internal_gaps)

    if observed_end - last_sample > TRAFFIC_GAP_THRESHOLD:
        gaps.append(TrafficGap(start=last_sample, end=observed_end))

    return gaps


def _aware(dt: datetime | None) -> datetime | None:
    return dt if dt is None or dt.tzinfo else dt.replace(tzinfo=UTC)


def _find_client_traffic_gaps(
    db: Session,
    client_id: uuid.UUID,
    start_time: datetime,
    end_time: datetime,
    now: datetime,
) -> list[TrafficGap]:
    """
    Encuentra intervalos sin datos sin confundirlos con tráfico igual a cero.

    Desde que existe el latido (`router_poll_ticks`), hay cobertura cuando el router del
    cliente tuvo un tick `ok` (y, en modo NetFlow, `flow_ok` no es falso); un cliente sin
    filas con cobertura simplemente no tuvo tráfico. Antes del primer latido del router solo
    se sabe por las filas del propio cliente, que se guardaban en cada tick.
    """
    observed_end = min(end_time, now)
    if observed_end <= start_time:
        return []

    client_filters = (TrafficSample.client_id == client_id,)
    client_row = db.query(Client.router_id, Client.created_at).filter(Client.id == client_id).one_or_none()

    # Tramo anterior al crudo que se conserva (retención): solo quedan agregados.
    horizon = traffic_retention.raw_horizon(now)
    old_gaps: list[TrafficGap] = []
    if horizon is not None and start_time < horizon:
        if client_row is not None:
            old_start = max(start_time, _aware(client_row.created_at) or start_time)
            old_gaps = [
                TrafficGap(start=g_start, end=g_end)
                for g_start, g_end in rollups.router_coverage_gaps(
                    db, client_row.router_id, old_start, min(horizon, observed_end)
                )
            ]
        start_time = horizon
        if start_time >= observed_end:
            return old_gaps
    return old_gaps + _find_recent_client_gaps(db, client_id, client_row, client_filters, start_time, observed_end)


def _find_recent_client_gaps(db, client_id, client_row, client_filters, start_time, observed_end) -> list[TrafficGap]:
    heartbeat_start = None
    if client_row is not None:
        heartbeat_start = _aware(
            db.query(func.min(RouterPollTick.timestamp))
            .filter(RouterPollTick.router_id == client_row.router_id)
            .scalar()
        )

    if heartbeat_start is None or heartbeat_start >= observed_end:
        return _find_gaps(db, TrafficSample.timestamp, client_filters, start_time, observed_end)

    gaps: list[TrafficGap] = []
    if start_time < heartbeat_start:
        gaps.extend(_find_gaps(db, TrafficSample.timestamp, client_filters, start_time, heartbeat_start))

    # No hay hueco antes de que el cliente existiera.
    tick_start = max(start_time, heartbeat_start)
    created_at = _aware(client_row.created_at)
    if created_at is not None:
        tick_start = max(tick_start, created_at)
    covered = (
        RouterPollTick.router_id == client_row.router_id,
        RouterPollTick.ok.is_(True),
        RouterPollTick.flow_ok.is_not(False),
    )
    gaps.extend(_find_gaps(db, RouterPollTick.timestamp, covered, tick_start, observed_end))
    return gaps


@router.websocket("/ws/{router_id}")
async def websocket_traffic_endpoint(
    websocket: WebSocket,
    router_id: uuid.UUID,
    token: str | None = Query(None),
    db: Session = Depends(get_db),
):
    """
    WebSocket que recibe y retransmite datos de tráfico del router en tiempo real.
    Se conecta al canal Redis Pub/Sub para dicho router.
    """
    await websocket.accept()

    # Validar credenciales JWT manualmente (WebSockets no manejan cabeceras HTTP estándares de Auth)
    if not token:
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
        return

    try:
        payload = decode_token(token)
        if payload.get("type") != "access":
            await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
            return
        
        user_id_str = payload.get("sub")
        if not user_id_str:
            await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
            return

        user_id = uuid.UUID(user_id_str)
        user = db.query(User).filter(User.id == user_id, User.active == True).first()
        if not user:
            await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
            return

        if user.role not in ("admin", "technician"):
            await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
            return
    except Exception as auth_err:
        logger.warning(f"Fallo de autenticación en WebSocket para router {router_id}: {auth_err}")
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
        return

    # Suscribir al canal Pub/Sub del router en Redis
    channel_name = f"router_traffic:{router_id}"
    pubsub = redis_client.pubsub()
    await pubsub.subscribe(channel_name)

    try:
        # Loop para escuchar y retransmitir mensajes en tiempo real
        async for message in pubsub.listen():
            if message and message["type"] == "message":
                data = message["data"]
                if isinstance(data, bytes):
                    data = data.decode("utf-8")
                await websocket.send_text(data)
    except WebSocketDisconnect:
        logger.debug(f"Conexión WebSocket cerrada por el cliente para router: {router_id}")
    except Exception as e:
        logger.error(f"Error en WebSocket de tráfico para router {router_id}: {e}")
    finally:
        try:
            await pubsub.unsubscribe(channel_name)
            await pubsub.close()
        except Exception:
            pass


@router.get("/client/{client_id}", response_model=ClientTrafficHistory)
def get_client_traffic_history(
    client_id: uuid.UUID,
    db: DBSession,
    _: AdminOrTechnician,
    range: str = Query("1h", pattern="^(1h|24h|7d|30d|custom)$"),
    period_mode: str = Query("calendar", pattern="^(calendar|rolling)$"),
    start: datetime | None = Query(None),
    end: datetime | None = Query(None),
):
    """
    Obtiene el volumen transferido por un cliente durante el período.
    Aplica downsampling para evitar enviar demasiados puntos al frontend.
    """
    client = db.query(Client).filter(Client.id == client_id).first()
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")

    now = datetime.now(UTC)
    if range == "custom":
        if start is None or end is None:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="Los parámetros start y end son obligatorios para el rango personalizado",
            )
        start_time = start if start.tzinfo else start.replace(tzinfo=UTC)
        end_time = end if end.tzinfo else end.replace(tzinfo=UTC)
        if start_time >= end_time:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="La fecha inicial debe ser anterior a la fecha final",
            )
        if end_time - start_time > timedelta(days=366):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="El rango personalizado no puede superar 366 días",
            )
    elif period_mode == "rolling":
        if range == "1h":
            start_time = now - timedelta(hours=1)
        elif range == "24h":
            start_time = now - timedelta(hours=24)
        elif range == "7d":
            start_time = now - timedelta(days=7)
        else:  # 30d
            start_time = now - timedelta(days=30)
        end_time = now
    else:
        localization = db.query(SystemSettings.loc_timezone).first()
        timezone_name = localization[0] if localization and localization[0] else "UTC"
        try:
            local_timezone = ZoneInfo(timezone_name)
        except ZoneInfoNotFoundError:
            logger.warning("Zona horaria inválida %s; se usará UTC", timezone_name)
            local_timezone = UTC
        local_now = now.astimezone(local_timezone)
        if range == "1h":
            local_start = local_now.replace(minute=0, second=0, microsecond=0)
            local_end = local_start + timedelta(hours=1)
        elif range == "24h":
            local_start = local_now.replace(hour=0, minute=0, second=0, microsecond=0)
            local_end = local_start + timedelta(days=1)
        elif range == "7d":
            local_today = local_now.replace(hour=0, minute=0, second=0, microsecond=0)
            local_start = local_today - timedelta(days=local_today.weekday())
            local_end = local_start + timedelta(days=7)
        else:  # Mes calendario actual
            local_start = local_now.replace(
                day=1, hour=0, minute=0, second=0, microsecond=0
            )
            if local_start.month == 12:
                local_end = local_start.replace(year=local_start.year + 1, month=1)
            else:
                local_end = local_start.replace(month=local_start.month + 1)
        start_time = local_start.astimezone(UTC)
        end_time = local_end.astimezone(UTC)

    duration = end_time - start_time

    # Construir expresión de agrupación según el motor de base de datos
    if db.bind.dialect.name == "sqlite":
        # Dialecto SQLite para pruebas unitarias
        if duration <= timedelta(days=2):
            # Agrupar por minuto
            group_expr = func.strftime("%Y-%m-%d %H:%M:00", TrafficSample.timestamp)
        else:
            # Agrupar por hora
            group_expr = func.strftime("%Y-%m-%d %H:00:00", TrafficSample.timestamp)
    else:
        # Dialecto PostgreSQL para desarrollo y producción
        if duration <= timedelta(hours=6):
            group_expr = func.date_trunc("minute", TrafficSample.timestamp)
        elif duration <= timedelta(days=2):
            group_expr = func.date_bin(
                text("interval '5 minutes'"), 
                TrafficSample.timestamp, 
                text("timestamp '2000-01-01'")
            )
        elif duration <= timedelta(days=14):
            group_expr = func.date_trunc("hour", TrafficSample.timestamp)
        else:
            group_expr = func.date_bin(
                text("interval '4 hours'"), 
                TrafficSample.timestamp, 
                text("timestamp '2000-01-01'")
            )

    # Consulta agregada
    query = (
        db.query(
            group_expr.label("interval_time"),
            func.sum(TrafficSample.rx_delta_bytes).label("download_bytes"),
            func.sum(TrafficSample.tx_delta_bytes).label("upload_bytes"),
        )
        .filter(
            TrafficSample.client_id == client_id,
            TrafficSample.timestamp >= start_time,
            TrafficSample.timestamp < end_time,
        )
        .group_by(text("interval_time"))
        .order_by(text("interval_time"))
    )

    results = None
    if settings.TRAFFIC_ROLLUP_READS and duration > ROLLUP_MIN_RANGE:
        # Rangos largos: agregados de 5 min (hasta 2 d) o 1 h, con el crudo posterior a su marca.
        # Más de 90 d: agregados diarios (el día sigue TRAFFIC_ROLLUP_DAY_OFFSET_MINUTES).
        long_range = duration > timedelta(days=90)
        resolution = RES_1D if long_range else RES_5M if duration <= timedelta(days=2) else RES_1H
        series = rollups.read_client_series(db, client_id, start_time, end_time, resolution)
        if series is not None:
            bin_seconds = (RES_1D if long_range else 300 if duration <= timedelta(days=2)
                           else 3600 if duration <= timedelta(days=14) else 14400)
            results = [
                SimpleNamespace(interval_time=b, download_bytes=rx, upload_bytes=tx)
                for b, rx, tx in rollups.client_volume_points(series, bin_seconds)
            ]
    if results is None:
        results = query.all()
    samples = []
    
    for row in results:
        ts = row.interval_time
        if isinstance(ts, str):
            try:
                if len(ts) == 16:
                    ts_dt = datetime.strptime(ts, "%Y-%m-%d %H:%M").replace(tzinfo=UTC)
                else:
                    ts_dt = datetime.strptime(ts, "%Y-%m-%d %H:%M:%S").replace(tzinfo=UTC)
            except Exception:
                ts_dt = now
        elif isinstance(ts, datetime):
            ts_dt = ts if ts.tzinfo else ts.replace(tzinfo=UTC)
        else:
            ts_dt = now

        download_bytes = int(row.download_bytes or 0)
        upload_bytes = int(row.upload_bytes or 0)
        samples.append(TrafficVolumePoint(
            timestamp=ts_dt,
            download_bytes=download_bytes,
            upload_bytes=upload_bytes,
            total_bytes=download_bytes + upload_bytes,
        ))

    total_download = sum(sample.download_bytes for sample in samples)
    total_upload = sum(sample.upload_bytes for sample in samples)
    gaps = _find_client_traffic_gaps(
        db, client_id, start_time, end_time, now
    )
    return ClientTrafficHistory(
        client_id=client_id,
        range=range,
        period_mode="custom" if range == "custom" else period_mode,
        start=start_time,
        end=end_time,
        totals=TrafficVolumeTotals(
            download_bytes=total_download,
            upload_bytes=total_upload,
            total_bytes=total_download + total_upload,
        ),
        samples=samples,
        gaps=gaps,
    )


def _app_usage(db: Session, start_time: datetime, router_id: uuid.UUID, client_id: uuid.UUID | None) -> list[dict]:
    """Bytes por app desde `start_time`, de mayor a menor consumo (máx. 30 apps)."""
    filters = [AppUsageSample.router_id == router_id, AppUsageSample.timestamp >= start_time]
    if client_id is not None:
        filters.append(AppUsageSample.client_id == client_id)
    rx = func.sum(AppUsageSample.rx_bytes).label("rx_bytes")
    tx = func.sum(AppUsageSample.tx_bytes).label("tx_bytes")
    rows = (
        db.query(AppUsageSample.app, AppUsageSample.category, rx, tx)
        .filter(*filters)
        .group_by(AppUsageSample.app, AppUsageSample.category)
        .order_by((rx + tx).desc())
        .limit(30)
        .all()
    )
    return [
        {
            "app": app, "category": category, "icon": icon_for_app(app),
            "rx_bytes": int(rx_b or 0), "tx_bytes": int(tx_b or 0),
            "total_bytes": int((rx_b or 0) + (tx_b or 0)),
        }
        for app, category, rx_b, tx_b in rows
    ]


def _period_start(range: str) -> datetime:
    now = datetime.now(UTC)
    delta = {"1h": timedelta(hours=1), "24h": timedelta(hours=24), "7d": timedelta(days=7)}.get(range, timedelta(days=30))
    return now - delta


@router.get("/router/{router_id}/apps", response_model=list[AppUsageRow])
def get_router_app_usage(
    router_id: uuid.UUID,
    db: DBSession,
    _: AdminOrTechnician,
    range: str = Query("24h", pattern="^(1h|24h|7d|30d)$"),
):
    """Uso por aplicación de todos los clientes de un router en el periodo."""
    return _app_usage(db, _period_start(range), router_id, None)


@router.get("/client/{client_id}/apps", response_model=list[AppUsageRow])
def get_client_app_usage(
    client_id: uuid.UUID,
    db: DBSession,
    _: AdminOrTechnician,
    router_id: uuid.UUID = Query(...),
    range: str = Query("24h", pattern="^(1h|24h|7d|30d)$"),
):
    """Uso por aplicación de un cliente en un router, en el periodo."""
    return _app_usage(db, _period_start(range), router_id, client_id)


def _volume_bin_seconds(dialect: str, range_: str) -> int:
    """Segundos de cada grupo del histórico del router (según cómo agrupa cada motor de BD)."""
    if dialect == "sqlite":
        return {"1h": 60, "24h": 60}.get(range_, 3600)
    return {"1h": 60, "24h": 300, "7d": 3600}.get(range_, 14400)


@router.get("/router/{router_id}", response_model=list[TrafficDataPoint])
def get_router_traffic_history(
    router_id: uuid.UUID,
    db: DBSession,
    _: AdminOrTechnician,
    range: str = Query("1h", pattern="^(1h|24h|7d|30d)$"),
):
    """
    Obtiene el histórico de tráfico agregado de todos los clientes de un router.
    Aplica downsampling para evitar enviar demasiados puntos al frontend.
    """
    now = datetime.now(UTC)
    if range == "1h":
        start_time = now - timedelta(hours=1)
    elif range == "24h":
        start_time = now - timedelta(hours=24)
    elif range == "7d":
        start_time = now - timedelta(days=7)
    else:  # 30d
        start_time = now - timedelta(days=30)

    # Subconsulta para obtener la suma de rx_rate y tx_rate por cada timestamp
    subquery = (
        db.query(
            TrafficSample.timestamp.label("sample_ts"),
            # Volumen del tick (bytes transferidos desde el tick anterior), no su tasa: así un hueco
            # de muestreo no concentra el tráfico acumulado en un solo tick con tasa inflada.
            func.sum(TrafficSample.rx_delta_bytes).label("sum_rx_bytes"),
            func.sum(TrafficSample.tx_delta_bytes).label("sum_tx_bytes"),
        )
        .filter(
            TrafficSample.router_id == router_id,
            or_(TrafficSample.client_id.isnot(None), TrafficSample.ip_address.isnot(None)),
            TrafficSample.timestamp >= start_time
        )
        .group_by(TrafficSample.timestamp)
        .subquery()
    )

    # Construir expresión de agrupación según el motor de base de datos
    if db.bind.dialect.name == "sqlite":
        if range == "1h":
            group_expr = func.strftime("%Y-%m-%d %H:%M:00", subquery.c.sample_ts)
        elif range == "24h":
            group_expr = func.strftime("%Y-%m-%d %H:%M:00", subquery.c.sample_ts)
        elif range == "7d":
            group_expr = func.strftime("%Y-%m-%d %H:00:00", subquery.c.sample_ts)
        else:
            group_expr = func.strftime("%Y-%m-%d %H:00:00", subquery.c.sample_ts)
    else:
        # Dialecto PostgreSQL
        if range == "1h":
            group_expr = func.date_trunc("minute", subquery.c.sample_ts)
        elif range == "24h":
            group_expr = func.date_bin(
                text("interval '5 minutes'"), 
                subquery.c.sample_ts, 
                text("timestamp '2000-01-01'")
            )
        elif range == "7d":
            group_expr = func.date_trunc("hour", subquery.c.sample_ts)
        else:  # 30d
            group_expr = func.date_bin(
                text("interval '4 hours'"), 
                subquery.c.sample_ts, 
                text("timestamp '2000-01-01'")
            )

    # Tasa media del intervalo = bytes del intervalo * 8 / segundos del intervalo.
    volume_bin = _volume_bin_seconds(db.bind.dialect.name, range)
    query = (
        db.query(
            group_expr.label("interval_time"),
            (func.sum(subquery.c.sum_rx_bytes) * 8.0 / volume_bin).label("rx_rate"),
            (func.sum(subquery.c.sum_tx_bytes) * 8.0 / volume_bin).label("tx_rate"),
        )
        .group_by(text("interval_time"))
        .order_by(text("interval_time"))
    )

    results = None
    # Los rollups anteriores a esta dimensión pueden no contener el tráfico IP que luego
    # se atribuyó a un cliente. Si hay muestras con IP, el crudo es la fuente exacta.
    has_ip_samples = db.query(TrafficSample.timestamp).filter(
        TrafficSample.router_id == router_id,
        TrafficSample.ip_address.isnot(None),
        TrafficSample.interface_name.is_(None),
        TrafficSample.timestamp >= start_time,
    ).first() is not None
    if settings.TRAFFIC_ROLLUP_READS and range != "1h" and not has_ip_samples:
        resolution = RES_5M if range == "24h" else RES_1H
        series = rollups.read_router_series(db, router_id, start_time, now, resolution)
        if series is not None:
            bin_seconds = {"24h": 300, "7d": 3600}.get(range, 14400)
            results = [
                SimpleNamespace(interval_time=b, rx_rate=rx, tx_rate=tx)
                for b, rx, tx in rollups.router_volume_points(series, bin_seconds)
            ]
    if results is None:
        results = query.all()
    samples = []
    
    for row in results:
        ts = row.interval_time
        if isinstance(ts, str):
            try:
                if len(ts) == 16:
                    ts_dt = datetime.strptime(ts, "%Y-%m-%d %H:%M").replace(tzinfo=UTC)
                else:
                    ts_dt = datetime.strptime(ts, "%Y-%m-%d %H:%M:%S").replace(tzinfo=UTC)
            except Exception:
                ts_dt = now
        elif isinstance(ts, datetime):
            ts_dt = ts if ts.tzinfo else ts.replace(tzinfo=UTC)
        else:
            ts_dt = now

        samples.append(TrafficDataPoint(
            timestamp=ts_dt,
            rx_rate=float(row.rx_rate or 0),
            tx_rate=float(row.tx_rate or 0),
            rx_bytes=0,
            tx_bytes=0,
        ))

    return samples


_INTERFACE_SPANS = {
    "1h": timedelta(hours=1),
    "24h": timedelta(hours=24),
    "7d": timedelta(days=7),
    "30d": timedelta(days=30),
}
_INTERFACE_BUCKET_SECONDS = {"1h": 60, "24h": 300, "7d": 3600, "30d": 14400}


@router.get("/router/{router_id}/interfaces", response_model=list[InterfaceTrafficPoint])
def get_router_interface_history(
    router_id: uuid.UUID,
    db: DBSession,
    _: AdminOrTechnician,
    range: str = Query("1h", pattern="^(1h|24h|7d|30d)$"),
):
    """
    Histórico de tráfico por interfaz del router (muestras sin cliente con interface_name),
    promediado por intervalo. Las tasas ya están en bps en la tabla.
    """
    start_time = datetime.now(UTC) - _INTERFACE_SPANS[range]
    seconds = _INTERFACE_BUCKET_SECONDS[range]

    if db.bind.dialect.name == "sqlite":
        # Epoch redondeado al intervalo: entero en segundos desde 1970.
        epoch = cast(func.strftime("%s", TrafficSample.timestamp), Integer)
        # CAST antes de multiplicar: fuerza división entera (sin CAST el resultado sale como NUMERIC).
        bucket = (cast(epoch / seconds, Integer) * seconds).label("bucket")
    else:
        bucket = func.date_bin(
            text(f"interval '{seconds} seconds'"),
            TrafficSample.timestamp,
            text("timestamp '2000-01-01'"),
        ).label("bucket")

    rows = (
        db.query(
            TrafficSample.interface_name,
            bucket,
            func.avg(TrafficSample.rx_rate).label("rx_rate"),
            func.avg(TrafficSample.tx_rate).label("tx_rate"),
        )
        .filter(
            TrafficSample.router_id == router_id,
            TrafficSample.client_id.is_(None),
            TrafficSample.interface_name.isnot(None),
            TrafficSample.timestamp >= start_time,
        )
        .group_by(TrafficSample.interface_name, text("bucket"))
        .order_by(TrafficSample.interface_name, text("bucket"))
        .all()
    )

    points: list[InterfaceTrafficPoint] = []
    for row in rows:
        ts = row.bucket
        if isinstance(ts, (int, float)):
            ts_dt = datetime.fromtimestamp(int(ts), UTC)
        elif isinstance(ts, datetime):
            ts_dt = ts if ts.tzinfo else ts.replace(tzinfo=UTC)
        else:
            continue
        points.append(InterfaceTrafficPoint(
            interface_name=row.interface_name,
            timestamp=ts_dt,
            rx_rate=float(row.rx_rate or 0),
            tx_rate=float(row.tx_rate or 0),
        ))
    return points
