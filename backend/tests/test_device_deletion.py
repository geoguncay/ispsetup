"""
Eliminación de routers y balanceadores: listado con desactivados, borrado definitivo y
limpieza del balanceo en el equipo.
"""
from contextlib import contextmanager

from fastapi.testclient import TestClient

from app.models.load_balancer import LoadBalancer
from app.models.load_balancer_port_event import LoadBalancerPortEvent
from app.services.load_balancer import cleanup
from tests.test_load_balancers import (  # noqa: F401  (fixtures reutilizados)
    TestingSessionLocal,
    _admin_token,
    client,
    setup_db,
)


def _headers(client):
    return {"Authorization": f"Bearer {_admin_token(client)}"}


def _create(client, headers, name="Viejo"):
    payload = {"name": name, "ip": "10.0.0.5", "api_username": "admin", "password_api": "x"}
    response = client.post("/api/load-balancers", json=payload, headers=headers)
    assert response.status_code == 201, response.text
    return response.json()


def _delete(client, headers, lb, **params):
    return client.delete(f"/api/load-balancers/{lb['id']}", params=params, headers=headers)


def test_inactive_only_listed_on_request(client: TestClient):
    headers = _headers(client)
    lb = _create(client, headers)
    assert _delete(client, headers, lb).status_code == 204

    assert client.get("/api/load-balancers", headers=headers).json() == []
    listed = client.get("/api/load-balancers", params={"include_inactive": True}, headers=headers).json()
    assert [(item["id"], item["active"]) for item in listed] == [(lb["id"], False)]


def test_reactivate_brings_it_back_to_the_list(client: TestClient):
    headers = _headers(client)
    lb = _create(client, headers)
    _delete(client, headers, lb)

    assert client.post(f"/api/load-balancers/{lb['id']}/reactivate", headers=headers).status_code == 204
    assert [item["id"] for item in client.get("/api/load-balancers", headers=headers).json()] == [lb["id"]]


def test_definitive_delete_requires_name_and_removes_history(client: TestClient):
    headers = _headers(client)
    lb = _create(client, headers)
    db = TestingSessionLocal()
    stored = db.query(LoadBalancer).one()
    db.add(LoadBalancerPortEvent(
        load_balancer_id=stored.id, interface_name="ether1", event_type="added", detail="x", actor_name="t",
    ))
    db.commit()
    db.close()

    assert _delete(client, headers, lb, delete_historical_data=True, confirmation="otro").status_code == 400
    assert _delete(client, headers, lb, delete_historical_data=True, confirmation=lb["name"]).status_code == 204

    db = TestingSessionLocal()
    assert db.query(LoadBalancer).count() == 0
    assert db.query(LoadBalancerPortEvent).count() == 0
    db.close()


def test_cleanup_refused_when_active_balancer_shares_the_device(client: TestClient, monkeypatch):
    headers = _headers(client)
    old = _create(client, headers)
    _delete(client, headers, old)
    _create(client, headers, name="Nuevo")
    monkeypatch.setattr("app.api.load_balancers_api.cleanup_load_balancer_configuration", lambda lb: 1 / 0)

    response = _delete(client, headers, old, cleanup_routeros=True)
    assert response.status_code == 409
    assert "Nuevo" in response.json()["detail"]


class FakeApi:
    def __init__(self, tables):
        self.tables, self.calls = tables, []

    def __call__(self, command, **params):
        self.calls.append((command, params))
        return iter(self.tables.get(command, []))

    def removed(self, path):
        return [params[".id"] for command, params in self.calls if command == f"{path}/remove"]


def _run_cleanup(monkeypatch, tables):
    api = FakeApi(tables)

    @contextmanager
    def connect(_):
        yield api

    monkeypatch.setattr(cleanup.router_pool, "connect_to", connect)
    return api, cleanup.cleanup_load_balancer_configuration(type("LB", (), {"name": "x"})())


def _route(item_id, comment, dst="0.0.0.0/0", distance="1", table=None, disabled="false"):
    return {
        ".id": item_id, "comment": comment, "dst-address": dst, "distance": distance,
        "routing-table": table, "disabled": disabled,
    }


def test_cleanup_keeps_internet_lan_and_dns_block(monkeypatch):
    api, summary = _run_cleanup(monkeypatch, {
        "/ip/route/print": [
            _route("*marked", "ISPSETUP PCC WAN1 (ether1)", table="ispsetup-wan1"),
            _route("*down", "ISPSETUP PCC WAN1 fallback (ether1)", disabled="true"),
            _route("*up", "ISPSETUP PCC WAN2 fallback (ether2)", distance="2"),
            _route("*other", "ISPSETUP Ruta a otro MikroTik", dst="10.9.0.0/24"),
            _route("*foreign", "ruta propia"),
        ],
        "/ip/firewall/mangle/print": [{".id": "*m", "comment": "ISPSETUP PCC"}, {".id": "*own", "comment": ""}],
    })

    assert api.removed("/ip/route") == ["*marked", "*down"]
    assert summary["kept_uplink"] == "ether2"
    assert api.removed("/ip/firewall/mangle") == ["*m"]
    touched = {command.rsplit("/", 1)[0] for command, _ in api.calls if not command.endswith("/print")}
    assert not touched & {"/ip/firewall/filter", "/ip/firewall/nat", "/ip/address", "/interface/bridge"}


def test_cleanup_restores_dhcp_default_route(monkeypatch):
    api, _ = _run_cleanup(monkeypatch, {
        "/ip/dhcp-client/print": [{".id": "*c", "interface": "ether1", "script": "# ISPSETUP: x"}],
        "/ip/route/print": [_route("*f", "ISPSETUP Failover principal (ether1)")],
    })

    assert ("/ip/dhcp-client/set", {".id": "*c", "add-default-route": "yes", "script": ""}) in api.calls
    assert api.removed("/ip/route") == ["*f"]
