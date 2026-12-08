"""
Tests del backend del asistente "Balancear": validación, lectura del equipo,
guardado de la configuración y vista previa sin modificar nada.
"""
from contextlib import contextmanager
from unittest.mock import MagicMock

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.schemas.load_balancer import LoadBalancerConfig, weights_from_speeds
from app.services.load_balancer.network_builder import build_network_plan
from app.services.load_balancer.script_builder import WanLink
from app.services.load_balancer.script_runner import LoadBalancerScriptError, apply_wizard_config
from app.services.load_balancer.wizard_script import build_wizard_script
from app.services.router.router_pool import router_pool
from tests.test_load_balancer_scripts import (  # noqa: F401 — fixtures reutilizadas
    _admin_headers,
    _create_load_balancer,
    _fake_connect_failure,
    client,
    make_redis_mock,
    setup_db,
)


@pytest.fixture(autouse=True)
def no_redis(monkeypatch):
    monkeypatch.setattr("app.services.load_balancer.health.redis_client", make_redis_mock())


def _config(**overrides) -> dict:
    config = {
        "algorithm": "pcc",
        "wan_links": [
            {"interface": "ether1", "mode": "static", "address": "200.1.1.2/30", "gateway": "200.1.1.1", "speed_mbps": 200},
            {"interface": "ether2", "mode": "dhcp", "speed_mbps": 100},
        ],
        "lan": {
            "interfaces": ["ether3", "ether4"],
            "address": "192.168.88.1/24",
            "dhcp": {"range_start": "192.168.88.10", "range_end": "192.168.88.200"},
            "dns_servers": ["1.1.1.1", "8.8.8.8"],
        },
    }
    config.update(overrides)
    return config


def _fake_device(monkeypatch, *, version="7.15 (stable)", extra=None) -> list[str]:
    """Equipo falso; devuelve la lista de rutas de la API que se llamaron."""
    calls: list[str] = []
    data = {
        "/system/resource/print": [{"version": version, "board-name": "RB4011"}],
        "/interface/print": [{"name": f"ether{i}", "type": "ether", "running": "true"} for i in range(1, 6)],
        "/ip/address/print": [{"interface": "ether5", "address": "10.0.0.1/24"}],
        "/ip/dhcp-client/print": [{".id": "*1", "interface": "ether2", "gateway": "100.64.0.1", "status": "bound"}],
        "/user/active/print": [{"name": "api", "via": "api", "address": "10.0.0.50"}],
        **(extra or {}),
    }

    @contextmanager
    def _connect(_device):
        def api(path, **_params):
            calls.append(path)
            return data.get(path, [])
        yield api

    monkeypatch.setattr(router_pool, "connect_to", _connect)
    return calls


@pytest.mark.parametrize("speeds, expected", [([200, 100], [2, 1]), ([100, 100], [1, 1]), ([1000, 35], [31, 1])])
def test_weights_from_speeds(speeds, expected):
    assert weights_from_speeds(speeds) == expected


@pytest.mark.parametrize("overrides", [
    {"wan_links": [{"interface": "ether1", "gateway": "200.1.1.1"}]},
    {"wan_links": [
        {"interface": "ether1", "address": "200.1.1.2/30", "gateway": "200.9.9.9"},
        {"interface": "ether2", "mode": "dhcp"},
    ]},
    {"lan": {"interfaces": ["ether2"], "address": "192.168.88.1/24", "dns_servers": ["1.1.1.1"]}},
    {"lan": {"interfaces": ["ether3"], "address": "192.168.88.1", "dns_servers": ["1.1.1.1"]}},
    {"lan": {"interfaces": ["ether3", "ether4"], "use_bridge": False, "address": "192.168.88.1/24", "dns_servers": ["1.1.1.1"]}},
    {"lan": {"interfaces": ["ether3"], "address": "192.168.88.1/24", "dns_servers": ["1.1.1.1"],
             "dhcp": {"range_start": "192.168.88.1", "range_end": "192.168.88.50"}}},
    {"routes": [{"destination": "0.0.0.0/0", "gateway": "192.168.88.2"}]},
    {"failover_interval": 1},
])
def test_invalid_configs_are_rejected(overrides):
    with pytest.raises(ValidationError):
        LoadBalancerConfig(**_config(**overrides))


def test_device_state_reports_version_and_management_interface(client: TestClient, monkeypatch):
    headers = _admin_headers(client)
    lb = _create_load_balancer(client, headers)
    calls = _fake_device(monkeypatch, extra={"/ip/address/print": [{"interface": "ether5", "address": f"{lb['ip']}/24"}]})

    state = client.get(f"/api/load-balancers/{lb['id']}/device-state", headers=headers).json()

    assert state["ros_version"] == "7.15 (stable)" and state["supported"] is True
    assert state["management_interface"] == "ether5"
    assert all(path.endswith("/print") for path in calls)


def test_device_state_returns_502_when_unreachable(client: TestClient, monkeypatch):
    headers = _admin_headers(client)
    lb = _create_load_balancer(client, headers)
    monkeypatch.setattr(router_pool, "connect_to", _fake_connect_failure)

    assert client.get(f"/api/load-balancers/{lb['id']}/device-state", headers=headers).status_code == 502


def test_save_config_persists_everything_and_computes_weights(client: TestClient):
    headers = _admin_headers(client)
    lb = _create_load_balancer(client, headers)

    response = client.put(
        f"/api/load-balancers/{lb['id']}/config", headers=headers,
        json=_config(failover_interval=20, routes=[{"destination": "10.20.0.0/24", "gateway": "192.168.88.2"}]),
    )

    assert response.status_code == 200, response.text
    saved = client.get(f"/api/load-balancers/{lb['id']}", headers=headers).json()
    assert [w["weight"] for w in saved["wan_links"]] == [2, 1]
    assert saved["wan_links"][0]["address"] == "200.1.1.2/30"
    assert saved["lan_links"] == [{"interface": "bridge-lan", "name": None}]
    assert saved["network_config"]["failover_interval"] == 20
    assert saved["network_config"]["routes"][0]["destination"] == "10.20.0.0/24"
    events = client.get(f"/api/load-balancers/{lb['id']}/port-events", headers=headers).json()
    assert {e["event_type"] for e in events} == {"link_added", "lan_added"}


def test_preview_builds_script_without_saving_or_writing(client: TestClient, monkeypatch):
    headers = _admin_headers(client)
    lb = _create_load_balancer(client, headers)
    calls = _fake_device(monkeypatch)

    preview = client.post(f"/api/load-balancers/{lb['id']}/preview", headers=headers, json=_config()).json()

    assert preview["errors"] == []
    assert 'gateway="100.64.0.1"' in preview["script"]
    assert 'interface="bridge-lan"' in preview["script"]
    script = preview["script"]
    for fragment in (
        "/interface/bridge/add", "/ip/address/add", "/ip/dhcp-server/add", "/ip/dns/set", "/tool/netwatch/add",
    ):
        assert fragment in script
    assert all(path.endswith("/print") for path in calls)
    assert client.get(f"/api/load-balancers/{lb['id']}", headers=headers).json()["wan_links"] is None


def test_preview_blocks_changes_to_management_interface(client: TestClient, monkeypatch):
    headers = _admin_headers(client)
    lb = _create_load_balancer(client, headers)
    # La API entra por 10.0.0.50, que cae en la red de ether5.
    _fake_device(monkeypatch)
    config = _config()
    config["lan"]["interfaces"] = ["ether4", "ether5"]
    # El nombre de usuario del balanceador de prueba debe coincidir con la sesión activa.
    client.put(f"/api/load-balancers/{lb['id']}", headers=headers, json={"api_username": "api"})

    preview = client.post(f"/api/load-balancers/{lb['id']}/preview", headers=headers, json=config).json()

    assert preview["script"] == ""
    assert any("ether5" in error and "administrar" in error for error in preview["errors"])


def test_preview_rejects_routeros_6(client: TestClient, monkeypatch):
    headers = _admin_headers(client)
    lb = _create_load_balancer(client, headers)
    _fake_device(monkeypatch, version="6.49.10 (long-term)")

    response = client.post(f"/api/load-balancers/{lb['id']}/preview", headers=headers, json=_config())

    assert response.status_code == 409


def _state(**overrides) -> dict:
    state = {
        "dhcp_servers": [], "pools": [], "dhcp_networks": [], "addresses": [], "bridge_ports": [],
        "bridge_items": [], "bridges": [], "dhcp_clients": [], "dns": {"servers": [], "allow_remote_requests": False},
    }
    state.update(overrides)
    return state


def _paths(commands) -> list[str]:
    return [path for path, _ in commands]


def test_network_plan_creates_everything_on_a_clean_device():
    plan = build_network_plan(LoadBalancerConfig(**_config()), _state(), "run-1")

    assert plan.removals == []
    assert [p["interface"] for _, p in plan.dhcp_client_commands] == ["ether2"]
    paths = _paths(plan.commands)
    assert paths.count("/interface/bridge/port/add") == 2 and paths.count("/ip/address/add") == 2
    network = next(p for path, p in plan.commands if path == "/ip/dhcp-server/network/add")
    assert network["address"] == "192.168.88.0/24" and network["dns-server"] == "192.168.88.1"
    # El bloqueo de DNS desde las WAN va antes de habilitar las consultas remotas.
    assert paths.index("/ip/firewall/filter/add") < paths.index("/ip/dns/set")


def test_network_plan_is_idempotent_and_only_removes_its_own_stale_items():
    state = _state(
        bridges=["bridge-lan"],
        bridge_items=[{"id": "*1", "name": "bridge-lan", "managed": True}],
        bridge_ports=[
            {"id": "*2", "bridge": "bridge-lan", "interface": "ether3", "managed": True},
            {"id": "*3", "bridge": "bridge-lan", "interface": "ether4", "managed": True},
            {"id": "*4", "bridge": "bridge-lan", "interface": "ether5", "managed": True},
        ],
        addresses=[
            {"id": "*5", "interface": "bridge-lan", "address": "192.168.88.1/24", "managed": True},
            {"id": "*6", "interface": "ether1", "address": "200.1.1.2/30", "managed": False},
        ],
        pools=[{"id": "*7", "name": "ispsetup-pool", "ranges": "192.168.88.10-192.168.88.200"}],
        dhcp_servers=[{"id": "*8", "name": "ispsetup-dhcp", "interface": "bridge-lan", "lease_time": "1d00:00:00"}],
        dhcp_networks=[{
            "id": "*9", "address": "192.168.88.0/24", "gateway": "192.168.88.1",
            "dns_server": "192.168.88.1", "managed": True,
        }],
        dhcp_clients=[{"id": "*10", "interface": "ether2", "managed": True}],
    )

    plan = build_network_plan(LoadBalancerConfig(**_config()), state, "run-2")

    assert [(r.path, r.item_id) for r in plan.removals] == [("/interface/bridge/port", "*4")]
    assert plan.dhcp_client_commands == []
    assert set(_paths(plan.commands)) == {"/ip/firewall/filter/add", "/ip/dns/set"}


def test_wizard_script_includes_classifier_routes_and_netwatch():
    config = LoadBalancerConfig(**_config(
        classifier="both-addresses", failover_interval=30,
        routes=[{"destination": "203.0.113.0/24", "gateway": "192.168.88.2"}],
    ))
    links = [WanLink(**w.model_dump()) for w in config.wan_links]
    links[1].gateway = "100.64.0.1"

    built = build_wizard_script(config, links, build_network_plan(config, _state(), "run-3"))

    assert any(p.get("per-connection-classifier", "").startswith("both-addresses:") for _, p in built.commands)
    assert any(p.get("dst-address") == "203.0.113.0/24" and p.get("action") == "accept" for _, p in built.commands)
    watches = [p for path, p in built.commands if path == "/tool/netwatch/add"]
    assert [w["interval"] for w in watches] == ["30s", "30s"]
    # Los destinos de chequeo no coinciden con los DNS configurados.
    assert not {w["host"] for w in watches} & set(config.dns_servers)
    assert 'ether1' in watches[0]["down-script"] and "disable" in watches[0]["down-script"]


class _WizardApi:
    """Equipo falso que guarda los comandos de escritura y las tareas programadas."""

    def __init__(self, fail_on: str | None = None):
        self.fail_on = fail_on
        self.writes: list[tuple[str, dict]] = []
        self.scheduler: list[dict] = []

    def __call__(self, path, **params):
        if path == self.fail_on:
            raise RuntimeError("fallo simulado")
        if path == "/system/scheduler/print":
            return list(self.scheduler)
        if path == "/ip/dhcp-client/print":
            return [{".id": "*1", "interface": "ether2", "gateway": "100.64.0.1"}]
        if path == "/ip/firewall/filter/print":
            return [{".id": "*F1", "comment": "regla del cliente"}]
        if path.endswith("/print"):
            return []
        if path == "/system/scheduler/add":
            self.scheduler.append({".id": "*S", **params})
        if path == "/system/scheduler/remove":
            self.scheduler.clear()
        self.writes.append((path, params))
        return []


def _connect_with(monkeypatch, api):
    @contextmanager
    def _connect(_device):
        yield api

    monkeypatch.setattr(router_pool, "connect_to", _connect)


def _apply(monkeypatch, api):
    _connect_with(monkeypatch, api)
    state = _state(dhcp_clients=[{
        "id": "*1", "interface": "ether2", "managed": False,
        "add_default_route": "yes", "use_peer_dns": True, "script": "",
    }], dns={"servers": ["9.9.9.9"], "allow_remote_requests": False})
    device = MagicMock()
    device.name = "LB"
    return apply_wizard_config(device, LoadBalancerConfig(**_config()), state)


def test_apply_schedules_rollback_first_and_cancels_it_on_success(monkeypatch):
    api = _WizardApi()

    _apply(monkeypatch, api)

    assert api.writes[0][0] == "/system/scheduler/add"
    rollback = api.writes[0][1]["on-event"]
    assert "add-default-route=yes" in rollback and 'servers="9.9.9.9"' in rollback
    assert api.writes[-1][0] == "/system/scheduler/remove" and api.scheduler == []
    blocks = [p for path, p in api.writes if path == "/ip/firewall/filter/add"]
    assert all(p["place-before"] == "*F1" for p in blocks)


def test_apply_failure_leaves_rollback_scheduled(monkeypatch):
    api = _WizardApi(fail_on="/ip/dns/set")

    with pytest.raises(LoadBalancerScriptError, match="revertir"):
        _apply(monkeypatch, api)

    assert len(api.scheduler) == 1


def test_apply_template_uses_wizard_config(client: TestClient, monkeypatch):
    headers = _admin_headers(client)
    lb = _create_load_balancer(client, headers)
    client.put(f"/api/load-balancers/{lb['id']}/config", headers=headers, json=_config())
    _fake_device(monkeypatch)

    response = client.post(f"/api/load-balancers/{lb['id']}/apply-template", headers=headers)

    assert response.status_code == 200, response.text
    assert response.json()["success"] is True, response.json()
    assert "/ip/dhcp-server/add" in response.json()["source"]
    saved = client.get(f"/api/load-balancers/{lb['id']}", headers=headers).json()
    assert saved["last_applied_config"]["network_config"]["failover_interval"] == 10
