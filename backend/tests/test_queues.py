import uuid
from unittest.mock import ANY, AsyncMock, patch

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
from app.models.client_plan import ClientPlan
from app.models.plan import Plan
from app.models.router import Router
from app.models.static_ip import StaticIP
from app.models.user import User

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
    return mock


@pytest.fixture(autouse=True)
def setup_db(monkeypatch):
    monkeypatch.setattr(db_module, "engine", engine_test)
    monkeypatch.setattr(db_module, "SessionLocal", TestingSessionLocal)
    monkeypatch.setattr("app.api.auth.sessions_client", make_redis_mock())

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
    # Agregar un router
    r = Router(
        name="Router Central",
        ip="10.0.0.1",
        api_port=8728,
        api_username="admin",
        password_enc="enc_pass",
        active=True,
    )
    db.add(r)
    p = Plan(
        name="Plan Fibra 20M",
        speed_down_mbps=20,
        speed_up_mbps=10,
        speed_down_kbps=20000,
        speed_up_kbps=10000,
        price=22.40,
    )
    db.add(p)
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


@patch("app.api.clients.crud.sync_ip_in_address_list")
@patch("app.api.clients.crud.sync_client_queue")
def test_create_client_creates_queue(mock_sync_queue, mock_sync_ip, client: TestClient):
    login = client.post(
        "/api/auth/login",
        json={"email": "admin@test.com", "password": "adminpass123"},
    )
    token = login.json()["access_token"]

    db = TestingSessionLocal()
    router = db.query(Router).first()
    plan = db.query(Plan).first()
    router_id = str(router.id)
    plan_id = str(plan.id)
    db.close()

    response = client.post(
        "/api/clients",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "full_name": "Juan Valdes",
            "cedula": "1724024888",
            "phone": "0999999999",
            "address": "Quito",
            "router_id": router_id,
            "access_method": "static",
            "ip": "192.168.10.15",
            "plan_id": plan_id
        },
    )
    assert response.status_code == 201
    assert mock_sync_queue.call_count == 1
    mock_sync_queue.assert_called_with(
        router=ANY,
        client_name="Juan Valdes",
        ip="192.168.10.15",
        speed_up=10000,
        speed_down=20000,
        plan_name="Plan Fibra 20M",
        burst_threshold_up=None,
        burst_threshold_down=None,
        burst_limit_up=None,
        burst_limit_down=None,
        burst_time=None,
        parent="isp_padre"
    )


@patch("app.services.plan_change.sync_ip_in_address_list")
@patch("app.services.plan_change.sync_client_queue")
def test_assign_plan_updates_queue(mock_sync_queue, mock_sync_ip, client: TestClient):
    login = client.post(
        "/api/auth/login",
        json={"email": "admin@test.com", "password": "adminpass123"},
    )
    token = login.json()["access_token"]

    db = TestingSessionLocal()
    router = db.query(Router).first()
    plan = db.query(Plan).first()

    # Crear cliente manualmente
    c = Client(
        full_name="Pepe Lucho",
        cedula="1724024888",
        phone="0999999999",
        address="Quito",
        router_id=router.id,
        access_method="static",
        active=True
    )
    db.add(c)
    db.flush()
    ip = StaticIP(client_id=c.id, ip="192.168.10.20", router_id=router.id)
    db.add(ip)
    db.commit()
    client_id = str(c.id)
    plan_id = str(plan.id)
    db.close()

    mock_sync_queue.reset_mock()

    response = client.post(
        f"/api/clients/{client_id}/assign-plan",
        headers={"Authorization": f"Bearer {token}"},
        params={"plan_id": plan_id}
    )
    assert response.status_code == 200
    assert mock_sync_queue.call_count == 1


@patch("app.api.clients.plans.toggle_client_queue")
def test_toggle_client_queue_endpoint(mock_toggle_queue, client: TestClient):
    login = client.post(
        "/api/auth/login",
        json={"email": "admin@test.com", "password": "adminpass123"},
    )
    token = login.json()["access_token"]

    db = TestingSessionLocal()
    router = db.query(Router).first()
    c = Client(
        full_name="Maria C",
        cedula="1724024888",
        phone="0999999999",
        address="Quito",
        router_id=router.id,
        access_method="static",
        active=True
    )
    db.add(c)
    db.flush()
    ip = StaticIP(client_id=c.id, ip="192.168.10.30", router_id=router.id)
    db.add(ip)
    db.commit()
    client_id = str(c.id)
    db.close()

    response = client.post(
        f"/api/clients/{client_id}/toggle-queue",
        headers={"Authorization": f"Bearer {token}"},
        params={"disabled": True}
    )
    assert response.status_code == 200
    assert response.json()["status"] == "success"
    assert mock_toggle_queue.call_count == 1
    mock_toggle_queue.assert_called_with(ANY, "192.168.10.30", True)


@patch("app.api.routers_api.apply_router_configuration")
def test_update_router_operating_settings(mock_apply, client: TestClient):
    login = client.post(
        "/api/auth/login",
        json={"email": "admin@test.com", "password": "adminpass123"},
    )
    token = login.json()["access_token"]

    db = TestingSessionLocal()
    router_id = str(db.query(Router).first().id)
    db.close()

    response = client.put(
        f"/api/routers/{router_id}/settings",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "security_mode": "ppp_api",
            "traffic_accounting": "none",
            "speed_control_type": "pcq_addresslist",
        },
    )

    assert response.status_code == 200
    assert response.json()["security_mode"] == "ppp_api"
    assert response.json()["traffic_accounting"] == "none"
    assert response.json()["speed_control_type"] == "pcq_addresslist"
    assert response.json()["settings_configured"] is True
    mock_apply.assert_called_once()
    assert mock_apply.call_args.args[1] == {
        "security_mode", "traffic_accounting", "speed_control_type"
    }


@patch("app.api.routers_api.apply_router_configuration")
def test_update_router_settings_rejects_incompatible_combination(mock_apply, client: TestClient):
    login = client.post(
        "/api/auth/login",
        json={"email": "admin@test.com", "password": "adminpass123"},
    )
    token = login.json()["access_token"]
    db = TestingSessionLocal()
    router_id = str(db.query(Router).first().id)
    db.close()

    response = client.put(
        f"/api/routers/{router_id}/settings",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "security_mode": "none_api",
            "traffic_accounting": "queue_accounting",
            "speed_control_type": "pcq_addresslist",
        },
    )

    assert response.status_code == 422
    assert "PCQ" in response.json()["detail"]
    mock_apply.assert_not_called()


@patch("app.api.routers_api.apply_router_configuration")
def test_accounting_v6_is_no_longer_accepted(mock_apply, client: TestClient):
    login = client.post(
        "/api/auth/login",
        json={"email": "admin@test.com", "password": "adminpass123"},
    )
    token = login.json()["access_token"]
    db = TestingSessionLocal()
    router_id = str(db.query(Router).first().id)
    db.close()

    response = client.put(
        f"/api/routers/{router_id}/settings",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "security_mode": "none_api",
            "traffic_accounting": "accounting_v6",
            "speed_control_type": "simple_queues",
        },
    )

    assert response.status_code == 422
    mock_apply.assert_not_called()


def test_operation_profiles_and_compatibility_endpoints(client: TestClient):
    login = client.post(
        "/api/auth/login",
        json={"email": "admin@test.com", "password": "adminpass123"},
    )
    headers = {"Authorization": f"Bearer {login.json()['access_token']}"}

    profiles = client.get("/api/routers/operation-profiles", headers=headers)
    assert profiles.status_code == 200
    assert {p["key"] for p in profiles.json()["profiles"]} == {"static_small", "static_large", "own_speed_control", "pppoe", "mixed"}

    check = client.get(
        "/api/routers/settings-compatibility",
        headers=headers,
        params={
            "security_mode": "none_api",
            "traffic_accounting": "queue_accounting",
            "speed_control_type": "pcq_addresslist",
        },
    )
    assert check.status_code == 200
    assert check.json()["valid"] is False


@patch("app.services.router.router_configuration.migrate_router_resource_names")
@patch("app.api.routers_api.apply_router_configuration")
def test_update_router_accepts_custom_resource_names(mock_apply, mock_migrate, client: TestClient):
    login = client.post(
        "/api/auth/login",
        json={"email": "admin@test.com", "password": "adminpass123"},
    )
    token = login.json()["access_token"]
    db = TestingSessionLocal()
    router_id = str(db.query(Router).first().id)
    db.close()

    resources = {
        "security": {"suspend_list": "bloqueados_norte", "suspend_firewall_rule": False},
        "traffic": {},
        "speed_control": {
            "simple_queue_structure": "parented",
            "parent_queue": "principal_norte",
            "client_address_list": "abonados_norte",
            "client_queue_name_template": "{client_name}",
            "dhcp_comment_template": "{plan_name} | {client_name}",
            "pcq_upload_type": "pcq_up_norte",
            "pcq_download_type": "pcq_down_norte",
            "upload_packet_mark": "mark_up_norte",
            "download_packet_mark": "mark_down_norte",
            "upload_queue_tree": "tree_up_norte",
            "download_queue_tree": "tree_down_norte",
            "upload_mangle_comment": "ISPSETUP subida norte",
            "download_mangle_comment": "ISPSETUP descarga norte",
        },
    }
    response = client.put(
        f"/api/routers/{router_id}/settings",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "security_mode": "none_api",
            "traffic_accounting": "traffic_flow",
            "speed_control_type": "pcq_addresslist",
            "resource_config": resources,
        },
    )

    assert response.status_code == 200
    assert response.json()["resource_config"] == resources
    assert mock_apply.call_args.args[1] == {
        "security_mode", "traffic_accounting", "speed_control_type", "resource_config"
    }
    mock_migrate.assert_called_once()
    db = TestingSessionLocal()
    router = db.query(Router).first()
    assert router.parent_queue == "principal_norte"
    assert router.address_list == "abonados_norte"
    assert router.suspend_list == "bloqueados_norte"
    db.close()


@patch("app.services.router.queue.sync_router_parent_queue")
@patch("app.services.router.queue.apply_simple_queue_structure")
@patch("app.services.router.router_configuration.migrate_router_resource_names")
@patch("app.api.routers_api.apply_router_configuration")
def test_standalone_settings_do_not_sync_parent_queue(
    mock_apply, mock_migrate, mock_apply_structure, mock_sync_parent, client: TestClient
):
    login = client.post(
        "/api/auth/login",
        json={"email": "admin@test.com", "password": "adminpass123"},
    )
    token = login.json()["access_token"]
    db = TestingSessionLocal()
    router_id = str(db.query(Router).first().id)
    db.close()

    response = client.put(
        f"/api/routers/{router_id}/settings",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "security_mode": "none_api",
            "traffic_accounting": "traffic_flow",
            "speed_control_type": "simple_queues",
            "resource_config": {
                "speed_control": {
                    "simple_queue_structure": "standalone",
                }
            },
        },
    )

    assert response.status_code == 200
    assert response.json()["resource_config"]["speed_control"]["simple_queue_structure"] == "standalone"
    mock_sync_parent.assert_not_called()
    mock_apply_structure.assert_called_once()
    mock_migrate.assert_called_once()
    mock_apply.assert_called_once()


@patch("app.api.routers_api.apply_router_configuration")
def test_update_router_operating_settings_accepts_none_accounting(mock_apply, client: TestClient):
    login = client.post(
        "/api/auth/login",
        json={"email": "admin@test.com", "password": "adminpass123"},
    )
    token = login.json()["access_token"]

    db = TestingSessionLocal()
    router_id = str(db.query(Router).first().id)
    db.close()

    response = client.put(
        f"/api/routers/{router_id}/settings",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "security_mode": "none_api",
            "traffic_accounting": "none",
            "speed_control_type": "simple_queues",
        },
    )

    assert response.status_code == 200
    assert response.json()["traffic_accounting"] == "none"
    mock_apply.assert_called_once()


def test_new_router_starts_without_operating_settings(client: TestClient):
    login = client.post(
        "/api/auth/login",
        json={"email": "admin@test.com", "password": "adminpass123"},
    )
    token = login.json()["access_token"]

    response = client.post(
        "/api/routers",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "name": "Router Nuevo",
            "ip": "10.0.0.2",
            "api_port": 8728,
            "api_username": "admin",
            "password_api": "test-password",
        },
    )

    assert response.status_code == 201
    assert response.json()["settings_configured"] is False


@patch("app.api.routers_api.apply_router_configuration")
def test_router_settings_are_rolled_back_when_mikrotik_fails(mock_apply, client: TestClient):
    from app.services.router.router_configuration import RouterConfigurationError

    mock_apply.side_effect = RouterConfigurationError("sin conexión")
    login = client.post(
        "/api/auth/login",
        json={"email": "admin@test.com", "password": "adminpass123"},
    )
    token = login.json()["access_token"]

    db = TestingSessionLocal()
    router_id = str(db.query(Router).first().id)
    db.close()

    response = client.put(
        f"/api/routers/{router_id}/settings",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "security_mode": "ppp_api",
            "traffic_accounting": "traffic_flow",
            "speed_control_type": "pcq_addresslist",
        },
    )

    assert response.status_code == 502
    db = TestingSessionLocal()
    router = db.query(Router).first()
    assert router.security_mode == "none_api"
    # Valor por defecto del modelo (modo por API): el rollback debe conservarlo.
    assert router.traffic_accounting == "api"
    assert router.speed_control_type == "simple_queues"
    assert router.settings_configured is False
    db.close()


@patch("app.api.routers_api.apply_router_configuration")
def test_first_router_settings_save_applies_defaults(mock_apply, client: TestClient):
    """Guardar los defaults por primera vez también configura el MikroTik."""
    login = client.post(
        "/api/auth/login",
        json={"email": "admin@test.com", "password": "adminpass123"},
    )
    token = login.json()["access_token"]

    db = TestingSessionLocal()
    router_id = str(db.query(Router).first().id)
    db.close()

    response = client.put(
        f"/api/routers/{router_id}/settings",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "security_mode": "none_api",
            "traffic_accounting": "traffic_flow",
            "speed_control_type": "simple_queues",
        },
    )

    assert response.status_code == 200
    assert response.json()["settings_configured"] is True
    mock_apply.assert_called_once()
    assert mock_apply.call_args.args[1] == {
        "security_mode", "traffic_accounting", "speed_control_type"
    }


@patch("app.api.routers_api.cleanup_router_configuration")
def test_delete_router_can_preserve_routeros_configuration(mock_cleanup, client: TestClient):
    login = client.post(
        "/api/auth/login",
        json={"email": "admin@test.com", "password": "adminpass123"},
    )
    token = login.json()["access_token"]
    db = TestingSessionLocal()
    router_id = str(db.query(Router).first().id)
    db.close()

    response = client.delete(
        f"/api/routers/{router_id}",
        headers={"Authorization": f"Bearer {token}"},
        params={"cleanup_routeros": False},
    )

    assert response.status_code == 204
    mock_cleanup.assert_not_called()
    db = TestingSessionLocal()
    assert db.query(Router).first().active is False
    db.close()


@patch("app.api.routers_api.cleanup_router_configuration")
def test_delete_router_can_remove_routeros_configuration(mock_cleanup, client: TestClient):
    mock_cleanup.return_value = {"simple_queues": 2}
    login = client.post(
        "/api/auth/login",
        json={"email": "admin@test.com", "password": "adminpass123"},
    )
    token = login.json()["access_token"]
    db = TestingSessionLocal()
    router_id = str(db.query(Router).first().id)
    db.close()

    response = client.delete(
        f"/api/routers/{router_id}",
        headers={"Authorization": f"Bearer {token}"},
        params={"cleanup_routeros": True},
    )

    assert response.status_code == 204
    mock_cleanup.assert_called_once()
    db = TestingSessionLocal()
    assert db.query(Router).first().active is False
    db.close()


@patch("app.api.routers_api.cleanup_router_configuration")
def test_delete_router_stays_active_when_routeros_cleanup_fails(mock_cleanup, client: TestClient):
    from app.services.router.router_configuration import RouterConfigurationError

    mock_cleanup.side_effect = RouterConfigurationError("sin conexión")
    login = client.post(
        "/api/auth/login",
        json={"email": "admin@test.com", "password": "adminpass123"},
    )
    token = login.json()["access_token"]
    db = TestingSessionLocal()
    router_id = str(db.query(Router).first().id)
    db.close()

    response = client.delete(
        f"/api/routers/{router_id}",
        headers={"Authorization": f"Bearer {token}"},
        params={"cleanup_routeros": True},
    )

    assert response.status_code == 502
    db = TestingSessionLocal()
    assert db.query(Router).first().active is True
    db.close()


@patch("app.api.routers_api.cleanup_router_configuration")
def test_hard_delete_preserves_routeros_and_removes_router_data(mock_cleanup, client: TestClient):
    login = client.post(
        "/api/auth/login",
        json={"email": "admin@test.com", "password": "adminpass123"},
    )
    token = login.json()["access_token"]
    db = TestingSessionLocal()
    router = db.query(Router).first()
    customer = Client(
        full_name="Cliente a eliminar",
        cedula="1711111116",
        phone="0991111111",
        address="Quito",
        router_id=router.id,
        access_method="static",
        active=True,
    )
    db.add(customer)
    db.commit()
    router_id = str(router.id)
    db.close()

    response = client.delete(
        f"/api/routers/{router_id}",
        headers={"Authorization": f"Bearer {token}"},
        params={
            "cleanup_routeros": False,
            "delete_historical_data": True,
            "confirmation": "Router Central",
        },
    )

    assert response.status_code == 204
    mock_cleanup.assert_not_called()
    db = TestingSessionLocal()
    assert db.query(Router).count() == 0
    assert db.query(Client).count() == 0
    db.close()


@patch("app.api.routers_api.cleanup_router_configuration")
def test_hard_delete_can_remove_routeros_and_historical_data(mock_cleanup, client: TestClient):
    mock_cleanup.return_value = {"simple_queues": 1}
    login = client.post(
        "/api/auth/login",
        json={"email": "admin@test.com", "password": "adminpass123"},
    )
    token = login.json()["access_token"]
    db = TestingSessionLocal()
    router_id = str(db.query(Router).first().id)
    db.close()

    response = client.delete(
        f"/api/routers/{router_id}",
        headers={"Authorization": f"Bearer {token}"},
        params={
            "cleanup_routeros": True,
            "delete_historical_data": True,
            "confirmation": "Router Central",
        },
    )

    assert response.status_code == 204
    mock_cleanup.assert_called_once()
    db = TestingSessionLocal()
    assert db.query(Router).count() == 0
    db.close()


@patch("app.api.routers_api.cleanup_router_configuration")
def test_hard_delete_requires_exact_router_name(mock_cleanup, client: TestClient):
    login = client.post(
        "/api/auth/login",
        json={"email": "admin@test.com", "password": "adminpass123"},
    )
    token = login.json()["access_token"]
    db = TestingSessionLocal()
    router_id = str(db.query(Router).first().id)
    db.close()

    response = client.delete(
        f"/api/routers/{router_id}",
        headers={"Authorization": f"Bearer {token}"},
        params={
            "delete_historical_data": True,
            "confirmation": "nombre incorrecto",
        },
    )

    assert response.status_code == 400
    mock_cleanup.assert_not_called()
    db = TestingSessionLocal()
    assert db.query(Router).first().active is True
    db.close()


@patch("app.api.routers_api.fetch_queues")
def test_get_router_queues_enriched(mock_fetch_queues, client: TestClient):
    login = client.post(
        "/api/auth/login",
        json={"email": "admin@test.com", "password": "adminpass123"},
    )
    token = login.json()["access_token"]

    db = TestingSessionLocal()
    router = db.query(Router).first()
    plan = db.query(Plan).first()
    c = Client(
        full_name="Jose Ortiz",
        cedula="1724024888",
        phone="0999999999",
        address="Quito",
        router_id=router.id,
        access_method="static",
        active=True
    )
    db.add(c)
    db.flush()
    ip = StaticIP(client_id=c.id, ip="192.168.10.40", router_id=router.id)
    db.add(ip)
    cp = ClientPlan(cliente_id=c.id, plan_id=plan.id, estado="activo")
    db.add(cp)
    db.commit()
    router_id = str(router.id)
    client_id = str(c.id)
    db.close()

    # Mock fetch_queues returns queues from MikroTik
    mock_fetch_queues.return_value = [
        {
            "id": "*1",
            "name": "Jose Ortiz",
            "target": "192.168.10.40/32",
            "max_limit": "10M/20M",
            "rate": "12345/67890",
            "parent": "PADRE",
            "comment": "Plan Fibra 20M",
            "disabled": False
        },
        {
            "id": "*2",
            "name": "Orphan Queue",
            "target": "192.168.10.99/32",
            "max_limit": "5M/5M",
            "rate": "0/0",
            "parent": "PADRE",
            "comment": "Unknown Plan",
            "disabled": True
        }
    ]

    response = client.get(
        f"/api/routers/{router_id}/queues",
        headers={"Authorization": f"Bearer {token}"}
    )
    assert response.status_code == 200
    data = response.json()
    assert len(data) == 2

    # First queue should be enriched with db client data
    assert data[0]["client_id"] == client_id
    assert data[0]["client_name"] == "Jose Ortiz"
    assert data[0]["plan_activo"]["name"] == "Plan Fibra 20M"
    assert "↑ 12.3 Kbps / ↓ 67.9 Kbps" in data[0]["rate_human"]

    # Second queue has no db client matching IP
    assert data[1]["client_id"] is None
    assert data[1]["client_name"] is None
    assert data[1]["plan_activo"] is None


@patch("app.api.routers_api.get_parent_queue_limit")
def test_get_parent_queue(mock_get_limit, client: TestClient):
    login = client.post(
        "/api/auth/login",
        json={"email": "admin@test.com", "password": "adminpass123"},
    )
    token = login.json()["access_token"]

    db = TestingSessionLocal()
    router = db.query(Router).first()
    router_id = str(router.id)
    db.close()

    mock_get_limit.return_value = {"name": "PADRE", "limit_up": 50, "limit_down": 100}

    response = client.get(
        f"/api/routers/{router_id}/parent-queue",
        headers={"Authorization": f"Bearer {token}"}
    )
    assert response.status_code == 200
    data = response.json()
    assert data["name"] == "PADRE"
    assert data["limit_up"] == 50
    assert data["limit_down"] == 100
    mock_get_limit.assert_called_once()


@patch("app.api.routers_api.get_parent_queue_limit")
def test_standalone_router_rejects_parent_queue_endpoint(mock_get_limit, client: TestClient):
    login = client.post(
        "/api/auth/login",
        json={"email": "admin@test.com", "password": "adminpass123"},
    )
    token = login.json()["access_token"]
    db = TestingSessionLocal()
    router = db.query(Router).first()
    router.resource_config = {
        "speed_control": {"simple_queue_structure": "standalone"}
    }
    router_id = str(router.id)
    db.commit()
    db.close()

    response = client.get(
        f"/api/routers/{router_id}/parent-queue",
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 409
    assert "no tiene cola padre" in response.json()["detail"]
    mock_get_limit.assert_not_called()


@patch("app.api.routers_api.update_parent_queue_limit")
def test_set_parent_queue_limit(mock_update_limit, client: TestClient):
    login = client.post(
        "/api/auth/login",
        json={"email": "admin@test.com", "password": "adminpass123"},
    )
    token = login.json()["access_token"]

    db = TestingSessionLocal()
    router = db.query(Router).first()
    router_id = str(router.id)
    db.close()

    response = client.post(
        f"/api/routers/{router_id}/parent-queue",
        headers={"Authorization": f"Bearer {token}"},
        params={"limit_up_mbps": 50, "limit_down_mbps": 100}
    )
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "success"
    mock_update_limit.assert_called_once_with(ANY, 50, 100)


def test_queue_and_address_list_skipped_until_router_settings_applied():
    """Sin ajustes aplicados no se escribe nada en el MikroTik."""
    from types import SimpleNamespace

    from app.services.router.address_list import sync_ip_in_address_list
    from app.services.router.queue import sync_client_queue

    router = SimpleNamespace(name="Sin ajustes", settings_configured=False, speed_control_type="simple_queues")
    with patch("app.services.router.queue.router_pool.connect_to") as q_connect, \
            patch("app.services.router.address_list.router_pool.connect_to") as a_connect:
        sync_client_queue(
            router=router, client_name="Cliente", ip="192.0.2.10",
            speed_up=10000, speed_down=20000, plan_name="Plan",
        )
        sync_ip_in_address_list(router, "192.0.2.10", "Cliente")

    q_connect.assert_not_called()
    a_connect.assert_not_called()


@patch("app.services.router.client_backfill.router_pool.connect_to")
@patch("app.services.router.client_backfill.sync_ip_in_address_list")
@patch("app.services.router.client_backfill.sync_client_queue")
@patch("app.api.routers_api.apply_router_configuration")
def test_first_settings_save_syncs_clients_created_before(
    mock_apply, mock_sync_queue, mock_sync_ip, mock_connect, client: TestClient
):
    login = client.post(
        "/api/auth/login",
        json={"email": "admin@test.com", "password": "adminpass123"},
    )
    token = login.json()["access_token"]

    db = TestingSessionLocal()
    router = db.query(Router).first()
    plan = db.query(Plan).first()
    c = Client(
        full_name="Cliente Importado", cedula="1724024888", phone="0999999999",
        address="Quito", router_id=router.id, access_method="static", active=True,
    )
    db.add(c)
    db.flush()
    db.add(StaticIP(client_id=c.id, ip="192.168.10.15", router_id=router.id))
    db.add(ClientPlan(cliente_id=c.id, plan_id=plan.id, estado="activo"))
    db.commit()
    router_id = str(router.id)
    db.close()

    settings = {
        "security_mode": "none_api",
        "traffic_accounting": "traffic_flow",
        "speed_control_type": "simple_queues",
    }
    headers = {"Authorization": f"Bearer {token}"}

    # Guardar solo aplica los ajustes: los clientes se sincronizan en un trabajo aparte (con progreso).
    response = client.put(f"/api/routers/{router_id}/settings", headers=headers, json=settings)
    assert response.status_code == 200
    mock_sync_queue.assert_not_called()

    def run_sync_job() -> dict:
        from app.workers.client_import import process_import_job

        with patch("app.workers.client_import.run_client_import.apply_async"):
            started = client.post(f"/api/routers/{router_id}/sync-clients", headers=headers)
        assert started.status_code == 202
        job_id = started.json()["id"]
        session = TestingSessionLocal()
        try:
            process_import_job(session, uuid.UUID(job_id))
        finally:
            session.close()
        return client.get(f"/api/clients/import/jobs/{job_id}", headers=headers).json()

    job = run_sync_job()
    assert job["kind"] == "router_sync"
    assert job["status"] == "done"
    assert (job["total"], job["processed"], job["imported_count"], job["sync_pending_count"]) == (1, 1, 1, 0)
    mock_sync_queue.assert_called_once()
    assert mock_sync_queue.call_args.kwargs["ip"] == "192.168.10.15"
    assert mock_sync_queue.call_args.kwargs["speed_up"] == 10000
    mock_sync_ip.assert_called_once()
    # Todas las operaciones del lote comparten la misma conexión.
    assert mock_sync_queue.call_args.kwargs["api"] is mock_connect.return_value.__enter__.return_value

    # Repetirlo reconcilia de nuevo: recrea colas que falten (p. ej. borradas a mano en el router).
    mock_sync_queue.reset_mock()
    assert run_sync_job()["status"] == "done"
    mock_sync_queue.assert_called_once()


def test_router_sync_requires_configured_settings(client: TestClient):
    token = client.post("/api/auth/login", json={"email": "admin@test.com", "password": "adminpass123"}).json()["access_token"]
    db = TestingSessionLocal()
    router = db.query(Router).first()
    router.settings_configured = False
    db.commit()
    router_id = str(router.id)
    db.close()

    response = client.post(f"/api/routers/{router_id}/sync-clients", headers={"Authorization": f"Bearer {token}"})
    assert response.status_code == 409
