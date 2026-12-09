from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.database import Base
from app.models.client import Client
from app.models.client_plan import ClientPlan
from app.models.plan import Plan
from app.models.router import Router
from app.models.router_sync_queue import RouterSyncQueue
from app.models.static_ip import StaticIP
from app.services.router.client_backfill import sync_router_clients

engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
Session = sessionmaker(autocommit=False, autoflush=False, bind=engine)


def _setup(db, clients=3):
    router = Router(
        name="RB", ip="10.0.0.1", api_port=8728, api_username="admin", password_enc="x",
        active=True, settings_configured=True, speed_control_type="simple_queues",
    )
    plan = Plan(name="Plan 10M", speed_down_mbps=10, speed_up_mbps=5, price=10, speed_down_kbps=10000, speed_up_kbps=5000)
    db.add_all([router, plan])
    db.flush()
    for i in range(clients):
        c = Client(
            full_name=f"Cliente {i}", cedula=f"17000000{i:02d}", phone="0999999999", address="Quito",
            router_id=router.id, access_method="static", active=True,
        )
        db.add(c)
        db.flush()
        db.add(StaticIP(client_id=c.id, ip=f"192.168.10.{i + 10}", router_id=router.id))
        db.add(ClientPlan(cliente_id=c.id, plan_id=plan.id, estado="activo"))
    db.commit()
    return router


def setup_function():
    Base.metadata.create_all(bind=engine)


def teardown_function():
    Base.metadata.drop_all(bind=engine)


@patch("app.services.router.client_backfill.router_pool.connect_to")
@patch("app.services.router.client_backfill.sync_ip_in_address_list")
@patch("app.services.router.client_backfill.sync_client_queue")
def test_reconcile_recreates_every_queue_over_a_single_connection(mock_queue, mock_list, mock_connect):
    db = Session()
    router = _setup(db, clients=3)

    result = sync_router_clients(db, router, include_pppoe=False)

    assert result == {"total": 3, "synced": 3, "pending": 0}
    assert mock_queue.call_count == 3
    mock_connect.assert_called_once()  # una conexión para los tres clientes
    shared = mock_connect.return_value.__enter__.return_value
    assert all(call.kwargs["api"] is shared for call in mock_queue.call_args_list)
    db.close()


@patch("app.services.router.client_backfill.router_pool.connect_to", side_effect=ConnectionError("sin ruta"))
@patch("app.services.router.client_backfill.sync_ip_in_address_list")
@patch("app.services.router.client_backfill.sync_client_queue")
def test_reconcile_without_connection_enqueues_without_trying_each_client(mock_queue, mock_list, mock_connect):
    db = Session()
    router = _setup(db, clients=3)

    result = sync_router_clients(db, router, include_pppoe=False)

    mock_queue.assert_not_called()
    mock_list.assert_not_called()
    assert result["pending"] == 6  # 3 address-lists + 3 colas
    assert db.query(RouterSyncQueue).filter(RouterSyncQueue.operation == "add_queue").count() == 3
    db.close()


@patch("app.services.router.client_backfill.router_pool.connect_to")
def test_reconcile_does_not_connect_when_the_router_has_no_clients(mock_connect):
    db = Session()
    router = _setup(db, clients=0)

    assert sync_router_clients(db, router, include_pppoe=False)["total"] == 0
    mock_connect.assert_not_called()
    db.close()
