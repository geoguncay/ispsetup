import uuid
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core import database as db_module
from app.core.database import Base
from app.core.deps import get_db
from app.core.security import hash_password
from app.main import app
from app.models.client import Client
from app.models.router import Router
from app.models.router_poll_tick import RouterPollTick
from app.models.static_ip import StaticIP
from app.models.traffic_sample import TrafficSample
from app.models.user import User
from app.workers.traffic import (
    calculate_client_deltas,
    ensure_partition_exists,
    poll_traffic,
)

engine_test = create_engine(
    "sqlite://",
    connect_args={"check_same_thread": False},
    poolclass=StaticPool,
)
TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine_test)


def override_get_db():
    db = TestingSessionLocal()
    try:
        yield db
    finally:
        db.close()


def make_redis_mock() -> AsyncMock:
    mock = AsyncMock()
    mock.setex = AsyncMock(return_value=True)
    mock.get = AsyncMock(return_value=None)
    mock.delete = AsyncMock(return_value=True)
    mock.publish = AsyncMock(return_value=True)

    # Mock pubsub
    pubsub_mock = AsyncMock()
    pubsub_mock.subscribe = AsyncMock(return_value=True)
    from unittest.mock import MagicMock as UMMagicMock
    pubsub_mock.listen = UMMagicMock()
    pubsub_mock.unsubscribe = AsyncMock(return_value=True)
    pubsub_mock.close = AsyncMock(return_value=True)

    # listen returns a generator yielding items
    async def listen_gen():
        yield {"type": "message", "data": '{"test": "data"}'}
    pubsub_mock.listen.side_effect = listen_gen

    mock.pubsub = MagicMock(return_value=pubsub_mock)
    return mock


@pytest.fixture(autouse=True)
def setup_db(monkeypatch):
    monkeypatch.setattr(db_module, "engine", engine_test)
    monkeypatch.setattr(db_module, "SessionLocal", TestingSessionLocal)
    monkeypatch.setattr("app.api.auth.sessions_client", make_redis_mock())
    monkeypatch.setattr("app.api.traffic_api.redis_client", make_redis_mock())
    # poll_traffic crea un cliente Redis ligado a su propio event loop.
    monkeypatch.setattr("redis.asyncio.from_url", lambda *args, **kwargs: make_redis_mock())

    Base.metadata.create_all(bind=engine_test)

    db = TestingSessionLocal()
    # Agregar un administrador
    db.add(User(
        name="Test Admin",
        email="admin@test.com",
        hashed_password=hash_password("adminpass123"),
        role="admin",
        active=True,
    ))
    # Agregar un router. traffic_accounting se fija explícitamente en
    # 'queue_accounting' porque estas pruebas ejercitan la recolección vía
    # Simple Queues; el modo 'traffic_flow' la omite (ver test_netflow_collector.py
    # y test_poll_traffic_skips_simple_queues_for_traffic_flow_router más abajo).
    r = Router(
        name="Router Monitoreado",
        ip="10.0.0.1",
        api_port=8728,
        api_username="admin",
        password_enc="enc_pass",
        active=True,
        traffic_accounting="queue_accounting",
    )
    db.add(r)
    db.commit()
    db.close()

    yield

    Base.metadata.drop_all(bind=engine_test)


@pytest.fixture
def client():
    app.dependency_overrides[get_db] = override_get_db
    with TestClient(app) as c:
        yield c
    app.dependency_overrides.clear()


def test_ensure_partition_exists():
    db = TestingSessionLocal()
    # En SQLite debe retornar "traffic_samples" y no lanzar errores DDL de particionamiento
    res = ensure_partition_exists(db, datetime.now())
    assert res == "traffic_samples"
    db.close()


@patch("app.workers.traffic.router_pool.connect_to")
def test_poll_traffic_task(mock_connect_to):
    # Setup mocks de API del router
    api_mock = MagicMock()
    # Mocking simple queues
    api_mock.path.return_value.select.return_value.where.return_value = []

    # list(api.path('/queue/simple'))
    # list(api("/interface/print"))
    def api_side_effect(cmd, *args, **kwargs):
        if cmd == "/interface/print":
            return [
                {"name": "ether1", "type": "ether", "running": "true", "disabled": "false", "rx-byte": 1000, "tx-byte": 2000},
                {"name": "wlan1", "type": "wlan", "running": "false", "disabled": "true", "rx-byte": 0, "tx-byte": 0}
            ]
        elif cmd == "/system/resource/print":
            return [{"version": "6.48", "uptime": "1d2h"}]
        return []

    api_mock.side_effect = api_side_effect

    # Para /queue/simple
    def path_side_effect(path):
        path_mock = MagicMock()
        if path == "/queue/simple":
            path_mock.select.return_value = []
            # librouteros path call can be converted to list, so we make it return list of dicts
            return [
                {"name": "Juan Perez", "target": "192.168.10.15/32", "rate": "128000/256000", "bytes": "500000/600000", "disabled": "false"}
            ]
        return path_mock

    api_mock.path.side_effect = path_side_effect

    mock_connect_to.return_value.__enter__.return_value = api_mock

    db = TestingSessionLocal()
    router = db.query(Router).first()

    # Crear cliente activo con IP estática en este router
    c = Client(
        full_name="Juan Perez",
        cedula="1724024888",
        phone="0999999999",
        address="Quito",
        router_id=router.id,
        access_method="static",
        active=True
    )
    db.add(c)
    db.flush()
    db.add(StaticIP(client_id=c.id, ip="192.168.10.15", router_id=router.id))
    db.commit()
    db.close()

    # Ejecutar la tarea de recolección de tráfico
    poll_traffic()

    # Verificar que se insertaron muestras en la BD
    db = TestingSessionLocal()
    samples = db.query(TrafficSample).all()
    assert len(samples) > 0

    # Debe haber una muestra del cliente Juan Perez
    client_sample = db.query(TrafficSample).filter(TrafficSample.client_id != None).first()
    assert client_sample is not None
    assert client_sample.rx_rate == 256000
    assert client_sample.tx_rate == 128000
    assert client_sample.rx_bytes == 600000
    assert client_sample.tx_bytes == 500000
    # La primera lectura establece la línea base y no atribuye todo el contador
    # acumulado del router al período actual.
    assert client_sample.rx_delta_bytes == 0
    assert client_sample.tx_delta_bytes == 0

    # Debe haber una muestra de la interfaz ether1
    iface_sample = db.query(TrafficSample).filter(TrafficSample.interface_name == "ether1").first()
    assert iface_sample is not None
    assert iface_sample.rx_bytes == 1000
    assert iface_sample.tx_bytes == 2000

    db.close()


@patch("app.workers.traffic.router_pool.connect_to")
def test_poll_traffic_skips_simple_queues_for_traffic_flow_router(mock_connect_to):
    """Un Router en modo 'traffic_flow' no debe generar TrafficSample por
    cliente vía Simple Queues (eso ahora lo hace el colector NetFlow), pero
    sí debe seguir reportando el consumo de sus interfaces."""
    api_mock = MagicMock()

    def api_side_effect(cmd, *args, **kwargs):
        if cmd == "/interface/print":
            return [
                {"name": "ether1", "type": "ether", "running": "true", "disabled": "false", "rx-byte": 111, "tx-byte": 222},
            ]
        elif cmd == "/system/resource/print":
            return [{"version": "7.15", "uptime": "1d2h"}]
        return []

    api_mock.side_effect = api_side_effect

    def path_side_effect(path):
        if path == "/queue/simple":
            return [
                {"name": "Cliente NetFlow", "target": "192.168.20.5/32", "rate": "1000/2000", "bytes": "3000/4000", "disabled": "false"}
            ]
        return MagicMock()

    api_mock.path.side_effect = path_side_effect
    mock_connect_to.return_value.__enter__.return_value = api_mock

    db = TestingSessionLocal()
    gw = Router(
        name="Router NetFlow",
        ip="10.0.0.2",
        api_port=8728,
        api_username="admin",
        password_enc="enc_pass",
        active=True,
        traffic_accounting="traffic_flow",
    )
    db.add(gw)
    db.flush()
    c = Client(
        full_name="Cliente NetFlow",
        cedula="1724024890",
        phone="0999999996",
        address="Quito",
        router_id=gw.id,
        access_method="static",
        active=True,
    )
    db.add(c)
    db.flush()
    db.add(StaticIP(client_id=c.id, ip="192.168.20.5", router_id=gw.id))
    router_id = gw.id
    db.commit()
    db.close()

    poll_traffic()

    db = TestingSessionLocal()
    client_samples = db.query(TrafficSample).filter(
        TrafficSample.router_id == router_id, TrafficSample.client_id.isnot(None)
    ).all()
    assert client_samples == []

    iface_samples = db.query(TrafficSample).filter(
        TrafficSample.router_id == router_id, TrafficSample.interface_name == "ether1"
    ).all()
    assert len(iface_samples) == 1
    assert iface_samples[0].rx_bytes == 111
    assert iface_samples[0].tx_bytes == 222
    db.close()


def test_get_client_traffic_history_api(client: TestClient):
    login = client.post(
        "/api/auth/login",
        json={"email": "admin@test.com", "password": "adminpass123"},
    )
    token = login.json()["access_token"]

    db = TestingSessionLocal()
    router = db.query(Router).first()

    c = Client(
        full_name="Juan Perez",
        cedula="1724024888",
        phone="0999999999",
        address="Quito",
        router_id=router.id,
        access_method="static",
        active=True
    )
    db.add(c)
    db.flush()
    client_id = c.id

    # Sembrar muestras dentro de la hora calendario actual.
    now = datetime.now(UTC)
    db.add(TrafficSample(
        router_id=router.id,
        client_id=client_id,
        rx_bytes=1000,
        tx_bytes=500,
        rx_delta_bytes=1000,
        tx_delta_bytes=500,
        rx_rate=500000,
        tx_rate=200000,
        timestamp=now - timedelta(seconds=10)
    ))
    db.add(TrafficSample(
        router_id=router.id,
        client_id=client_id,
        rx_bytes=2000,
        tx_bytes=1000,
        rx_delta_bytes=1000,
        tx_delta_bytes=500,
        rx_rate=600000,
        tx_rate=300000,
        timestamp=now - timedelta(seconds=5)
    ))
    db.commit()
    db.close()

    # Consultar histórico
    response = client.get(
        f"/api/traffic/client/{client_id}",
        params={"range": "1h"},
        headers={"Authorization": f"Bearer {token}"}
    )
    assert response.status_code == 200
    data = response.json()
    assert data["client_id"] == str(client_id)
    assert data["range"] == "1h"
    assert data["period_mode"] == "calendar"
    assert len(data["samples"]) >= 1
    assert data["totals"] == {
        "download_bytes": 2000,
        "upload_bytes": 1000,
        "total_bytes": 3000,
    }
    assert data["gaps"]
    period_start = datetime.fromisoformat(data["start"])
    period_end = datetime.fromisoformat(data["end"])
    assert period_start.minute == 0
    assert period_start.second == 0
    assert period_end - period_start == timedelta(hours=1)

    rolling_response = client.get(
        f"/api/traffic/client/{client_id}",
        params={"range": "1h", "period_mode": "rolling"},
        headers={"Authorization": f"Bearer {token}"}
    )
    assert rolling_response.status_code == 200
    rolling = rolling_response.json()
    rolling_start = datetime.fromisoformat(rolling["start"])
    rolling_end = datetime.fromisoformat(rolling["end"])
    assert rolling["period_mode"] == "rolling"
    assert rolling_end - rolling_start == timedelta(hours=1)


def test_get_client_traffic_custom_range(client: TestClient):
    login = client.post(
        "/api/auth/login",
        json={"email": "admin@test.com", "password": "adminpass123"},
    )
    token = login.json()["access_token"]

    db = TestingSessionLocal()
    router = db.query(Router).first()
    customer = Client(
        full_name="Cliente Rango",
        cedula="1724024999",
        phone="0999999997",
        address="Quito",
        router_id=router.id,
        access_method="static",
        active=True,
    )
    db.add(customer)
    db.flush()
    timestamp = datetime.now(UTC) - timedelta(days=2)
    db.add(TrafficSample(
        router_id=router.id,
        client_id=customer.id,
        rx_bytes=5000,
        tx_bytes=2000,
        rx_delta_bytes=1500,
        tx_delta_bytes=500,
        rx_rate=1000,
        tx_rate=500,
        timestamp=timestamp,
    ))
    customer_id = customer.id
    db.commit()
    db.close()

    response = client.get(
        f"/api/traffic/client/{customer_id}",
        params={
            "range": "custom",
            "start": (timestamp - timedelta(hours=1)).isoformat(),
            "end": (timestamp + timedelta(hours=1)).isoformat(),
        },
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 200
    data = response.json()
    assert data["range"] == "custom"
    assert data["totals"]["total_bytes"] == 2000
    assert len(data["samples"]) == 1


def test_calculate_client_deltas_handles_counter_reset():
    redis_mock = AsyncMock()
    redis_mock.get = AsyncMock(side_effect=[
        '{"rx_bytes": 1000, "tx_bytes": 800, "ts": 1}',
        '{"rx_bytes": 2000, "tx_bytes": 1500, "ts": 2}',
    ])
    redis_mock.setex = AsyncMock(return_value=True)
    router_id = uuid.uuid4()
    client_id = uuid.uuid4()

    samples = [
        {
            "client_id": client_id,
            "rx_bytes": 1400,
            "tx_bytes": 1000,
        },
        {
            "client_id": uuid.uuid4(),
            "rx_bytes": 250,
            "tx_bytes": 100,
        },
    ]
    enriched = __import__("asyncio").run(
        calculate_client_deltas(
            router_id, samples, datetime.now(UTC), redis_mock
        )
    )

    assert enriched[0]["rx_delta_bytes"] == 400
    assert enriched[0]["tx_delta_bytes"] == 200
    # Al reiniciarse el contador, el valor actual es el volumen desde el reinicio.
    assert enriched[1]["rx_delta_bytes"] == 250
    assert enriched[1]["tx_delta_bytes"] == 100


def test_websocket_traffic_unauthorized(client: TestClient):
    # Sin token
    from starlette.websockets import WebSocketDisconnect
    with pytest.raises(WebSocketDisconnect) as exc_info:
        with client.websocket_connect(f"/api/traffic/ws/{uuid.uuid4()}") as websocket:
            websocket.receive_json()
    assert exc_info.value.code == 1008


def test_websocket_traffic_authorized(client: TestClient):
    login = client.post(
        "/api/auth/login",
        json={"email": "admin@test.com", "password": "adminpass123"},
    )
    token = login.json()["access_token"]

    db = TestingSessionLocal()
    router = db.query(Router).first()
    router_id = router.id
    db.close()

    with client.websocket_connect(f"/api/traffic/ws/{router_id}?token={token}") as websocket:
        data = websocket.receive_json()
        assert data == {"test": "data"}


def test_get_router_traffic_history_api(client: TestClient):
    login = client.post(
        "/api/auth/login",
        json={"email": "admin@test.com", "password": "adminpass123"},
    )
    token = login.json()["access_token"]

    db = TestingSessionLocal()
    router = db.query(Router).first()

    # Crear dos clientes
    c1 = Client(
        full_name="Juan Perez",
        cedula="1724024888",
        phone="0999999999",
        address="Quito",
        router_id=router.id,
        access_method="static",
        active=True
    )
    c2 = Client(
        full_name="Maria Gomez",
        cedula="1724024889",
        phone="0999999998",
        address="Quito",
        router_id=router.id,
        access_method="static",
        active=True
    )
    db.add(c1)
    db.add(c2)
    db.flush()

    # Sembrar muestras de tráfico para ambos clientes en los mismos timestamps del pasado para agregarse
    now = datetime.now(UTC)
    ts1 = now - timedelta(minutes=5)
    ts2 = now - timedelta(minutes=1)

    # En ts1, c1 consume 500k y c2 consume 300k -> Total 800k
    db.add(TrafficSample(
        router_id=router.id,
        client_id=c1.id,
        rx_bytes=1000,
        tx_bytes=500,
        rx_rate=500000,
        rx_delta_bytes=3750000,
        tx_rate=200000,
        timestamp=ts1
    ))
    db.add(TrafficSample(
        router_id=router.id,
        client_id=c2.id,
        rx_bytes=500,
        tx_bytes=300,
        rx_rate=300000,
        rx_delta_bytes=2250000,
        tx_rate=100000,
        timestamp=ts1
    ))

    # En ts2, c1 consume 600k y c2 consume 400k -> Total 1000k
    db.add(TrafficSample(
        router_id=router.id,
        client_id=c1.id,
        rx_bytes=2000,
        tx_bytes=1000,
        rx_rate=600000,
        rx_delta_bytes=4500000,
        tx_rate=300000,
        timestamp=ts2
    ))
    db.add(TrafficSample(
        router_id=router.id,
        client_id=c2.id,
        rx_bytes=1000,
        tx_bytes=600,
        rx_rate=400000,
        rx_delta_bytes=3000000,
        tx_rate=200000,
        timestamp=ts2
    ))

    router_id = router.id
    db.commit()
    db.close()

    # Consultar histórico del router
    response = client.get(
        f"/api/traffic/router/{router_id}",
        params={"range": "1h"},
        headers={"Authorization": f"Bearer {token}"}
    )
    assert response.status_code == 200
    data = response.json()
    assert len(data) == 2
    # El primer timestamp agregado debe ser c1 (500k) + c2 (300k) = 800k rx_rate
    assert data[0]["rx_rate"] == 800000.0
    # El segundo timestamp agregado debe ser c1 (600k) + c2 (400k) = 1M rx_rate
    assert data[1]["rx_rate"] == 1000000.0


# ── Latido del sondeo (router_poll_ticks) ───────────────────────────────────

def _flow_router(db, name="Router HB", ip="10.0.0.9"):
    gw = Router(
        name=name, ip=ip, api_port=8728, api_username="admin",
        password_enc="enc_pass", active=True, traffic_accounting="traffic_flow",
    )
    db.add(gw)
    db.flush()
    return gw


def _quiet_api_mock():
    api_mock = MagicMock()
    api_mock.side_effect = lambda cmd, *a, **k: (
        [{"name": "ether1", "running": "true", "disabled": "false", "rx-byte": 1, "tx-byte": 2}]
        if cmd == "/interface/print" else []
    )
    api_mock.path.side_effect = lambda path: []
    return api_mock


@patch("app.workers.traffic.new_cache_client")
@patch("app.workers.traffic.router_pool.connect_to")
def test_poll_traffic_guarda_latido_ok_y_flow_ok(mock_connect_to, mock_cache):
    from app.models.router_poll_tick import RouterPollTick

    mock_connect_to.return_value.__enter__.return_value = _quiet_api_mock()
    redis_mock = make_redis_mock()
    redis_mock.exists = AsyncMock(return_value=0)  # el colector NO ha visto este router
    mock_cache.return_value = redis_mock

    db = TestingSessionLocal()
    gw = _flow_router(db)
    router_id = gw.id
    db.commit()
    db.close()

    poll_traffic()

    db = TestingSessionLocal()
    tick = db.query(RouterPollTick).filter(RouterPollTick.router_id == router_id).one()
    assert tick.ok is True
    assert tick.flow_ok is False
    assert tick.error is None
    assert tick.duration_ms is not None
    db.close()


@patch("app.workers.traffic.new_cache_client")
@patch("app.workers.traffic.router_pool.connect_to")
def test_poll_traffic_guarda_latido_aunque_falle_la_conexion(mock_connect_to, mock_cache):
    from app.models.router_poll_tick import RouterPollTick

    mock_connect_to.side_effect = ConnectionError("sin ruta")
    redis_mock = make_redis_mock()
    redis_mock.exists = AsyncMock(return_value=1)
    mock_cache.return_value = redis_mock

    db = TestingSessionLocal()
    gw = _flow_router(db, name="Router caido", ip="10.0.0.10")
    router_id = gw.id
    db.commit()
    db.close()

    poll_traffic()

    db = TestingSessionLocal()
    tick = db.query(RouterPollTick).filter(RouterPollTick.router_id == router_id).one()
    assert tick.ok is False
    assert tick.error == "connect"
    assert tick.flow_ok is True
    assert db.query(TrafficSample).filter(TrafficSample.router_id == router_id).count() == 0
    db.close()


def _seed_ticks(db, router_id, start, seconds, *, ok=True, flow_ok=None, step=5):
    from app.models.router_poll_tick import RouterPollTick
    for offset in range(0, seconds, step):
        db.add(RouterPollTick(
            timestamp=start + timedelta(seconds=offset), router_id=router_id,
            ok=ok, flow_ok=flow_ok, duration_ms=10, error=None if ok else "connect",
        ))


def _make_client(db, router_id, cedula="1724024899"):
    c = Client(
        full_name="Cliente HB", cedula=cedula, phone="0999999990", address="Quito",
        router_id=router_id, access_method="static", active=True,
        created_at=datetime.now(UTC) - timedelta(days=30),
    )
    db.add(c)
    db.flush()
    return c


def test_huecos_cliente_inactivo_con_latido_no_es_hueco():
    from app.api.traffic_api import _find_client_traffic_gaps

    db = TestingSessionLocal()
    router = db.query(Router).first()
    c = _make_client(db, router.id)
    start = datetime.now(UTC) - timedelta(minutes=10)
    _seed_ticks(db, router.id, start, 600)  # 10 min de ticks ok, sin ninguna fila del cliente
    db.commit()
    end = start + timedelta(seconds=600)
    gaps = _find_client_traffic_gaps(db, c.id, start, end, end + timedelta(seconds=5))
    assert gaps == []
    db.close()


def test_huecos_corte_del_router_es_hueco_aunque_el_cliente_no_tenga_filas():
    from app.api.traffic_api import _find_client_traffic_gaps

    db = TestingSessionLocal()
    router = db.query(Router).first()
    c = _make_client(db, router.id)
    start = datetime.now(UTC) - timedelta(minutes=10)
    _seed_ticks(db, router.id, start, 200)                                   # 0–200 s ok
    _seed_ticks(db, router.id, start + timedelta(seconds=200), 100, ok=False)  # 200–300 s caído
    _seed_ticks(db, router.id, start + timedelta(seconds=300), 300)          # 300–600 s ok
    db.commit()
    end = start + timedelta(seconds=600)
    gaps = _find_client_traffic_gaps(db, c.id, start, end, end + timedelta(seconds=5))
    assert len(gaps) == 1
    g = gaps[0]
    assert abs((g.start - (start + timedelta(seconds=195))).total_seconds()) < 1
    assert abs((g.end - (start + timedelta(seconds=300))).total_seconds()) < 1
    db.close()


def test_huecos_netflow_caido_cuenta_como_hueco():
    from app.api.traffic_api import _find_client_traffic_gaps

    db = TestingSessionLocal()
    router = db.query(Router).first()
    c = _make_client(db, router.id)
    start = datetime.now(UTC) - timedelta(minutes=5)
    _seed_ticks(db, router.id, start, 100, flow_ok=True)
    _seed_ticks(db, router.id, start + timedelta(seconds=100), 100, flow_ok=False)  # API ok, NetFlow mudo
    _seed_ticks(db, router.id, start + timedelta(seconds=200), 100, flow_ok=True)
    db.commit()
    end = start + timedelta(seconds=300)
    gaps = _find_client_traffic_gaps(db, c.id, start, end, end + timedelta(seconds=5))
    assert len(gaps) == 1
    db.close()


def test_huecos_sin_latido_usa_las_filas_del_cliente():
    from app.api.traffic_api import _find_client_traffic_gaps

    db = TestingSessionLocal()
    router = db.query(Router).first()
    c = _make_client(db, router.id)  # el router no tiene ningún tick: comportamiento anterior
    start = datetime.now(UTC) - timedelta(minutes=2)
    for offset in (0, 5, 10, 60, 65):  # salto de 50 s entre 10 y 60
        db.add(TrafficSample(
            router_id=router.id, client_id=c.id, rx_bytes=1, tx_bytes=1, rx_delta_bytes=0,
            tx_delta_bytes=0, rx_rate=0, tx_rate=0, timestamp=start + timedelta(seconds=offset),
        ))
    db.commit()
    end = start + timedelta(seconds=70)
    gaps = _find_client_traffic_gaps(db, c.id, start, end, end + timedelta(seconds=5))
    assert len(gaps) == 1
    db.close()


# ── Lectura desde agregados (TRAFFIC_ROLLUP_READS) ──────────────────────────

def _login(client: TestClient) -> dict:
    token = client.post("/api/auth/login", json={"email": "admin@test.com", "password": "adminpass123"}).json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


def _seed_12h(db, router_id, client_id):
    now = datetime.now(UTC).replace(microsecond=0)
    for minutes in range(0, 12 * 60, 1):
        ts = now - timedelta(minutes=minutes, seconds=7)
        db.add(TrafficSample(router_id=router_id, client_id=client_id, rx_bytes=0, tx_bytes=0,
                             rx_delta_bytes=100, tx_delta_bytes=50, rx_rate=4000, tx_rate=2000, timestamp=ts))
        db.add(RouterPollTick(timestamp=ts, router_id=router_id, ok=True, flow_ok=None, duration_ms=3))
    db.commit()
    return now


def test_historial_de_cliente_con_rollups_coincide_con_el_crudo(client: TestClient, monkeypatch):
    from app.core.config import settings
    from app.models.router_poll_tick import RouterPollTick  # noqa: F401
    from app.services import traffic_rollups as tr

    headers = _login(client)
    db = TestingSessionLocal()
    router = db.query(Router).first()
    c = _make_client(db, router.id, cedula="1724024877")
    now = _seed_12h(db, router.id, c.id)
    client_id = c.id
    db.commit()

    tr.run_rollup(db, now)               # rollup hasta ~hace 1-6 min; lo posterior sale del crudo
    assert tr.get_watermark(db, tr.KEY_5M) is not None
    db.close()

    params = {"range": "24h", "period_mode": "rolling"}
    raw = client.get(f"/api/traffic/client/{client_id}", params=params, headers=headers).json()
    monkeypatch.setattr(settings, "TRAFFIC_ROLLUP_READS", True)
    rolled = client.get(f"/api/traffic/client/{client_id}", params=params, headers=headers).json()

    assert raw["totals"] == {"download_bytes": 720 * 100, "upload_bytes": 720 * 50, "total_bytes": 720 * 150}
    assert rolled["totals"] == raw["totals"]
    assert sum(p["total_bytes"] for p in rolled["samples"]) == raw["totals"]["total_bytes"]
    assert len(rolled["samples"]) < len(raw["samples"])      # 5 min en vez de 1 min


def test_historial_de_router_con_rollups_da_la_misma_tasa(client: TestClient, monkeypatch):
    from app.core.config import settings
    from app.services import traffic_rollups as tr

    headers = _login(client)
    db = TestingSessionLocal()
    router = db.query(Router).first()
    c = _make_client(db, router.id, cedula="1724024866")
    now = _seed_12h(db, router.id, c.id)
    router_id = router.id
    tr.run_rollup(db, now)
    db.close()

    raw = client.get(f"/api/traffic/router/{router_id}", params={"range": "24h"}, headers=headers).json()
    monkeypatch.setattr(settings, "TRAFFIC_ROLLUP_READS", True)
    rolled = client.get(f"/api/traffic/router/{router_id}", params={"range": "24h"}, headers=headers).json()

    assert raw and rolled
    # Tasa por volumen: 100 bytes por muestra de 1 min = 100 * 8 / 60 bps (igual en crudo y rollup de 5 min).
    assert all(p["rx_rate"] == pytest.approx(100 * 8 / 60) for p in raw)
    # Los bordes del rango no cubren un bucket completo de 5 min: quedan por debajo de la tasa plena.
    assert max(p["rx_rate"] for p in rolled) == pytest.approx(100 * 8 / 60)
    assert all(p["rx_rate"] <= 100 * 8 / 60 + 1e-9 for p in rolled)
    assert max(p["tx_rate"] for p in rolled) == pytest.approx(50 * 8 / 60)


def test_sin_rollups_la_bandera_activa_sigue_leyendo_el_crudo(client: TestClient, monkeypatch):
    from app.core.config import settings

    headers = _login(client)
    db = TestingSessionLocal()
    router = db.query(Router).first()
    c = _make_client(db, router.id, cedula="1724024855")
    _seed_12h(db, router.id, c.id)
    client_id = c.id
    db.close()

    monkeypatch.setattr(settings, "TRAFFIC_ROLLUP_READS", True)   # pero nunca se corrió run_rollup
    data = client.get(f"/api/traffic/client/{client_id}", params={"range": "24h", "period_mode": "rolling"},
                      headers=headers).json()
    assert data["totals"]["total_bytes"] == 720 * 150


def test_huecos_de_tramo_anterior_al_crudo_salen_de_los_agregados(monkeypatch):
    from app.api.traffic_api import _find_client_traffic_gaps
    from app.core.config import settings
    from app.models.traffic_rollup import RES_5M, TrafficRouterRollup

    monkeypatch.setattr(settings, "TRAFFIC_RAW_RETENTION_DAYS", 45)
    monkeypatch.setattr(settings, "TRAFFIC_ROLLUP_READS", True)
    db = TestingSessionLocal()
    router = db.query(Router).first()
    c = _make_client(db, router.id, cedula="1724024844")
    now = datetime.now(UTC).replace(microsecond=0)
    c.created_at = now - timedelta(days=200)   # el cliente ya existía en el tramo antiguo
    start = now - timedelta(days=100)          # anterior al crudo conservado
    start = start.replace(minute=0, second=0)
    for i in range(12 * 5):                    # 5 h de buckets, con 1 h (i=24..35) sin cubrir
        if 24 <= i < 36:
            continue
        db.add(TrafficRouterRollup(resolution=RES_5M, bucket=start + timedelta(minutes=5 * i),
                                   router_id=router.id, ticks_ok=60, ticks_with_data=60))
    db.commit()
    gaps = _find_client_traffic_gaps(db, c.id, start, start + timedelta(hours=5), now)
    assert [(g.start, g.end) for g in gaps] == [(start + timedelta(hours=2), start + timedelta(hours=3))]
    db.close()


# ── Atribución de clientes PPPoE ────────────────────────────────────────────

def _pppoe_router_with_client(db, *, traffic_accounting, security_mode="ppp_static_api", username="ana.perez"):
    from app.models.pppoe_secret import PPPoESecret

    gw = Router(
        name="Router PPP", ip="10.0.0.20", api_port=8728, api_username="admin",
        password_enc="enc_pass", active=True,
        traffic_accounting=traffic_accounting, security_mode=security_mode,
    )
    db.add(gw)
    db.flush()
    c = Client(
        full_name="Ana Perez", cedula="1700000011", phone="0999999911", address="Quito",
        router_id=gw.id, access_method="pppoe", active=True,
    )
    db.add(c)
    db.flush()
    db.add(PPPoESecret(client_id=c.id, ppp_username=username, ppp_password="x", router_id=gw.id))
    return gw, c


def _ppp_api_mock(queues):
    api_mock = MagicMock()
    api_mock.side_effect = lambda cmd, *a, **k: []

    def path_side_effect(path):
        if path == "/queue/simple":
            return queues
        if path == "/ppp/active":
            return [{"name": "ana.perez", "address": "10.50.0.37", "service": "pppoe"},
                    {"name": "desconocido", "address": "10.50.0.99", "service": "pppoe"}]
        return []

    api_mock.path.side_effect = path_side_effect
    return api_mock


@patch("app.workers.traffic.new_cache_client")
@patch("app.workers.traffic.router_pool.connect_to")
def test_poll_traffic_attributes_dynamic_pppoe_queue_by_name(mock_connect_to, mock_cache):
    mock_cache.return_value = make_redis_mock()
    mock_connect_to.return_value.__enter__.return_value = _ppp_api_mock([
        {"name": "<pppoe-ana.perez>", "target": "<pppoe-ana.perez>", "rate": "1000/2000",
         "bytes": "300/400", "disabled": "false"},
        {"name": "<pppoe-desconocido>", "target": "<pppoe-desconocido>", "rate": "1/1",
         "bytes": "1/1", "disabled": "false"},
    ])
    db = TestingSessionLocal()
    gw, c = _pppoe_router_with_client(db, traffic_accounting="queue_accounting")
    router_id, client_id = gw.id, c.id
    db.commit()
    db.close()

    poll_traffic()

    db = TestingSessionLocal()
    rows = db.query(TrafficSample).filter(
        TrafficSample.router_id == router_id, TrafficSample.client_id.isnot(None)
    ).all()
    assert [r.client_id for r in rows] == [client_id]
    assert (rows[0].tx_bytes, rows[0].rx_bytes) == (300, 400)
    db.close()


@patch("app.workers.traffic.new_cache_client")
@patch("app.workers.traffic.router_pool.connect_to")
def test_poll_traffic_attributes_queue_targeting_session_ip(mock_connect_to, mock_cache):
    mock_cache.return_value = make_redis_mock()
    mock_connect_to.return_value.__enter__.return_value = _ppp_api_mock([
        {"name": "plan | Ana", "target": "10.50.0.37/32", "rate": "5/6", "bytes": "7/8", "disabled": "false"},
    ])
    db = TestingSessionLocal()
    gw, c = _pppoe_router_with_client(db, traffic_accounting="queue_accounting")
    client_id = c.id
    db.commit()
    db.close()

    poll_traffic()

    db = TestingSessionLocal()
    rows = db.query(TrafficSample).filter(TrafficSample.client_id.isnot(None)).all()
    assert [r.client_id for r in rows] == [client_id]
    db.close()


@patch("app.workers.traffic.new_cache_client")
@patch("app.workers.traffic.router_pool.connect_to")
def test_poll_traffic_publishes_ppp_sessions_for_netflow(mock_connect_to, mock_cache):
    """En traffic_flow no se leen colas, pero las sesiones PPPoE se publican para el colector."""
    redis_mock = make_redis_mock()
    redis_mock.exists = AsyncMock(return_value=0)
    mock_cache.return_value = redis_mock
    mock_connect_to.return_value.__enter__.return_value = _ppp_api_mock([])
    db = TestingSessionLocal()
    gw, c = _pppoe_router_with_client(db, traffic_accounting="traffic_flow")
    router_id, client_id = gw.id, c.id
    db.commit()
    db.close()

    poll_traffic()

    session_calls = [
        call for call in redis_mock.setex.call_args_list
        if call.args[0] == f"router:ppp_sessions:{router_id}"
    ]
    assert len(session_calls) == 1
    import json as _json
    assert _json.loads(session_calls[0].args[2]) == {"10.50.0.37": str(client_id)}


@patch("app.workers.traffic.new_cache_client")
@patch("app.workers.traffic.router_pool.connect_to")
def test_poll_traffic_does_not_read_ppp_sessions_on_static_only_router(mock_connect_to, mock_cache):
    redis_mock = make_redis_mock()
    redis_mock.exists = AsyncMock(return_value=0)
    mock_cache.return_value = redis_mock
    api_mock = _ppp_api_mock([])
    mock_connect_to.return_value.__enter__.return_value = api_mock
    db = TestingSessionLocal()
    _pppoe_router_with_client(db, traffic_accounting="traffic_flow", security_mode="none_api")
    db.commit()
    db.close()

    poll_traffic()

    assert "/ppp/active" not in [c.args[0] for c in api_mock.path.call_args_list]
    assert not [c for c in redis_mock.setex.call_args_list if str(c.args[0]).startswith("router:ppp_sessions")]


@patch("app.workers.traffic.new_cache_client")
@patch("app.workers.traffic.router_pool.connect_to")
def test_poll_traffic_skips_routers_with_traffic_accounting_none(mock_connect_to, mock_cache):
    mock_cache.return_value = make_redis_mock()
    connected: list[str] = []

    def _record(router):
        connected.append(router.name)
        raise ConnectionError("sin ruta")

    mock_connect_to.side_effect = _record
    db = TestingSessionLocal()
    gw = Router(
        name="Router sin registro", ip="10.0.0.77", api_port=8728, api_username="admin",
        password_enc="enc_pass", active=True, traffic_accounting="none",
    )
    db.add(gw)
    db.flush()
    router_id = gw.id
    db.commit()
    db.close()

    poll_traffic()

    assert "Router sin registro" not in connected
    db = TestingSessionLocal()
    assert db.query(TrafficSample).filter(TrafficSample.router_id == router_id).count() == 0
    assert db.query(RouterPollTick).filter(RouterPollTick.router_id == router_id).count() == 0
    db.close()


def test_get_router_interface_history_api(client: TestClient):
    login = client.post(
        "/api/auth/login",
        json={"email": "admin@test.com", "password": "adminpass123"},
    )
    token = login.json()["access_token"]

    db = TestingSessionLocal()
    router = db.query(Router).first()

    # Ventanas alineadas al minuto para que dos muestras caigan en el mismo intervalo de 1 minuto.
    base = datetime.now(UTC).replace(second=0, microsecond=0) - timedelta(minutes=10)
    samples = [
        ("ether9", base + timedelta(seconds=10), 1_000_000, 200_000),
        ("ether9", base + timedelta(seconds=40), 3_000_000, 400_000),
        ("ether10", base + timedelta(seconds=10), 5_000_000, 600_000),
    ]
    for name, ts, rx, tx in samples:
        db.add(TrafficSample(
            router_id=router.id,
            client_id=None,
            interface_name=name,
            rx_bytes=0,
            tx_bytes=0,
            rx_rate=rx,
            tx_rate=tx,
            timestamp=ts,
        ))
    # Una muestra de cliente no debe aparecer en el histórico por interfaz.
    db.add(TrafficSample(
        router_id=router.id,
        client_id=None,
        interface_name=None,
        rx_bytes=0,
        tx_bytes=0,
        rx_rate=9_999_999,
        tx_rate=9_999_999,
        timestamp=base + timedelta(seconds=10),
    ))
    router_id = router.id
    db.commit()
    db.close()

    response = client.get(
        f"/api/traffic/router/{router_id}/interfaces",
        params={"range": "1h"},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert response.status_code == 200
    body = response.json()
    assert {p["interface_name"] for p in body} == {"ether9", "ether10"}
    assert all(p["rx_rate"] < 9_999_999 for p in body)

    ether9 = [p for p in body if p["interface_name"] == "ether9"]
    assert len(ether9) == 1, "dos muestras en el mismo minuto deben promediarse en un punto"
    # Promedio: rx (1M + 3M) / 2 = 2M, tx (200k + 400k) / 2 = 300k.
    assert ether9[0]["rx_rate"] == pytest.approx(2_000_000)
    assert ether9[0]["tx_rate"] == pytest.approx(300_000)

    ether10 = [p for p in body if p["interface_name"] == "ether10"]
    assert ether10[0]["rx_rate"] == pytest.approx(5_000_000)
