"""Persistencia y consulta del uso por app: AppUsageSample, endpoints y escritura del worker."""
import uuid
from datetime import datetime, timedelta, timezone

from fastapi.testclient import TestClient

from app.models.app_usage_sample import AppUsageSample
from app.models.client import Client
from app.models.router import Router
from app.workers.traffic import APP_USAGE_KEY  # noqa: F401  (valida el import del worker)
from tests.test_traffic import TestingSessionLocal, client, setup_db  # noqa: F401  (fixtures)


def _login(client: TestClient) -> str:
    return client.post(
        "/api/auth/login", json={"email": "admin@test.com", "password": "adminpass123"}
    ).json()["access_token"]


def _seed(router_id, client_ids):
    db = TestingSessionLocal()
    now = datetime.now(timezone.utc)
    rows = [
        # Dentro de la última hora: YouTube (descarga 1000) y Desconocido (subida 50)
        AppUsageSample(router_id=router_id, client_id=client_ids[0], app="YouTube", category="Video",
                       rx_bytes=1000, tx_bytes=10, timestamp=now - timedelta(minutes=10)),
        AppUsageSample(router_id=router_id, client_id=client_ids[0], app="Desconocido", category="Otros",
                       rx_bytes=5, tx_bytes=50, timestamp=now - timedelta(minutes=5)),
        # Otro cliente, misma app
        AppUsageSample(router_id=router_id, client_id=client_ids[1], app="YouTube", category="Video",
                       rx_bytes=200, tx_bytes=0, timestamp=now - timedelta(minutes=5)),
        # Fuera de la última hora (solo entra en 24h)
        AppUsageSample(router_id=router_id, client_id=client_ids[0], app="Steam", category="Juegos",
                       rx_bytes=9000, tx_bytes=0, timestamp=now - timedelta(hours=5)),
    ]
    db.add_all(rows)
    db.commit()
    db.close()


def _clients_and_router():
    db = TestingSessionLocal()
    router = db.query(Router).first()
    ids = []
    for name, cedula in (("Ana Uno", "1700000001"), ("Luis Dos", "1700000002")):
        c = Client(full_name=name, cedula=cedula, phone="0999999999", address="Quito",
                   router_id=router.id, access_method="static", active=True)
        db.add(c)
        db.flush()
        ids.append(c.id)
    router_id = router.id
    db.commit()
    db.close()
    return router_id, ids


def test_router_app_usage_groups_by_app_and_respects_period(client: TestClient):
    token = _login(client)
    router_id, client_ids = _clients_and_router()
    _seed(router_id, client_ids)

    headers = {"Authorization": f"Bearer {token}"}
    hour = client.get(f"/api/traffic/router/{router_id}/apps", params={"range": "1h"}, headers=headers).json()
    day = client.get(f"/api/traffic/router/{router_id}/apps", params={"range": "24h"}, headers=headers).json()

    by_app_hour = {row["app"]: row for row in hour}
    assert by_app_hour["YouTube"]["rx_bytes"] == 1200
    assert by_app_hour["YouTube"]["total_bytes"] == 1210
    assert by_app_hour["Desconocido"]["tx_bytes"] == 50
    assert "Steam" not in by_app_hour  # fuera de la última hora

    assert "Steam" in {row["app"] for row in day}  # dentro de las últimas 24 h


def test_client_app_usage_filters_by_client(client: TestClient):
    token = _login(client)
    router_id, client_ids = _clients_and_router()
    _seed(router_id, client_ids)

    headers = {"Authorization": f"Bearer {token}"}
    rows = client.get(
        f"/api/traffic/client/{client_ids[1]}/apps",
        params={"router_id": str(router_id), "range": "24h"},
        headers=headers,
    ).json()

    assert rows == [{
        "app": "YouTube", "category": "Video", "icon": "youtube",
        "rx_bytes": 200, "tx_bytes": 0, "total_bytes": 200,
    }]


def test_app_usage_orders_by_total_consumption(client: TestClient):
    token = _login(client)
    router_id, client_ids = _clients_and_router()
    _seed(router_id, client_ids)

    rows = client.get(
        f"/api/traffic/router/{router_id}/apps", params={"range": "24h"},
        headers={"Authorization": f"Bearer {token}"},
    ).json()

    totals = [row["total_bytes"] for row in rows]
    assert totals == sorted(totals, reverse=True)
