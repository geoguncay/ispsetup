"""Equipos del cliente: IP propia del equipo o la de la conexión del cliente."""
# ruff: noqa: F811 -- las fixtures importadas se usan como argumentos de las pruebas.
import pytest

from app.models.inventory import InventoryItem
from tests.test_client_documents import (  # noqa: F401  (fixtures reutilizadas)
    TestingSessionLocal,
    api,
    auth,
    client_id,
    setup_db,
)
from tests.test_clients import mock_router_services  # noqa: F401


@pytest.fixture
def item_id():
    db = TestingSessionLocal()
    item = InventoryItem(name="ONU Huawei", code="ONU-001", category="ONU", quantity=5)
    db.add(item)
    db.commit()
    value = str(item.id)
    db.close()
    return value


def _put_items(api, auth, cid, items):
    return api.put(f"/api/clients/{cid}", headers=auth, json={"inventory_items": items})


def test_equipment_with_own_ip(api, auth, client_id, item_id):
    r = _put_items(api, auth, client_id, [{"inventory_item_id": item_id, "ip_address": "10.10.0.5"}])
    assert r.status_code == 200, r.text
    [eq] = r.json()["inventory_items"]
    assert eq["ip_address"] == "10.10.0.5"
    assert eq["uses_client_ip"] is False


def test_equipment_uses_client_ip_follows_connection(api, auth, client_id, item_id):
    r = _put_items(api, auth, client_id, [
        {"inventory_item_id": item_id, "uses_client_ip": True, "ip_address": "9.9.9.9"},
    ])
    assert r.status_code == 200, r.text
    [eq] = r.json()["inventory_items"]
    # La IP propia se descarta y se devuelve la de la conexión (192.168.10.10 al crear el cliente).
    assert eq["uses_client_ip"] is True
    assert eq["ip_address"] == "192.168.10.10"

    # Si cambia la IP del cliente, el equipo la sigue.
    r = api.put(f"/api/clients/{client_id}", headers=auth, json={"ip": "192.168.10.77"})
    assert r.status_code == 200, r.text
    assert r.json()["inventory_items"][0]["ip_address"] == "192.168.10.77"


def test_equipment_rejects_invalid_ip(api, auth, client_id, item_id):
    r = _put_items(api, auth, client_id, [{"inventory_item_id": item_id, "ip_address": "no-es-ip"}])
    assert r.status_code == 422


def test_equipment_blank_ip_is_none(api, auth, client_id, item_id):
    r = _put_items(api, auth, client_id, [{"inventory_item_id": item_id, "ip_address": "  "}])
    assert r.status_code == 200, r.text
    assert r.json()["inventory_items"][0]["ip_address"] is None
