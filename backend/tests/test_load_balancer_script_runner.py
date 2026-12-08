"""
Tests del ejecutor de scripts de balanceo — en particular la limpieza de una
aplicación anterior antes de volver a aplicar (evita reglas duplicadas).
"""
from contextlib import contextmanager
from unittest.mock import MagicMock

import pytest

from app.services.load_balancer.script_builder import WanLink, build_script
from app.services.load_balancer.script_runner import (
    LoadBalancerScriptError,
    apply_built_script,
    resolve_dhcp_gateways,
)


class _FakeRouterOsApi:
    """Simula /ip/route, /ip/firewall/nat, /ip/firewall/mangle y /routing/table con estado previo."""

    def __init__(self):
        self.routes = [
            {".id": "*1", "comment": "ISPSETUP PCC WAN1 (ether1)"},
            {".id": "*2", "comment": "no tocar — ruta del cliente"},
        ]
        self.nat = [
            {".id": "*30", "comment": "ISPSETUP PCC WAN1 (ether1)"},
            {".id": "*31", "comment": "no tocar — NAT de otro uso"},
        ]
        self.mangle = [
            {".id": "*10", "comment": "ISPSETUP PCC WAN1 (ether1)"},
            {".id": "*11", "comment": "no tocar — mangle de otro uso"},
        ]
        self.tables = [
            {".id": "*20", "name": "ispsetup-wan1"},
            {".id": "*21", "name": "Starlink1Route"},
        ]
        self.lan_members = [
            {".id": "*50", "list": "ispsetup-lan", "comment": "ISPSETUP LAN (bridge-lan)"},
            {".id": "*51", "list": "LAN", "comment": "no tocar — miembro del cliente"},
        ]
        self.lists = [
            {".id": "*60", "name": "ispsetup-lan"},
            {".id": "*61", "name": "LAN"},
        ]
        self.dhcp_clients = [
            {".id": "*40", "interface": "ether1", "gateway": "10.0.0.1", "script": "# ISPSETUP: viejo"},
            {".id": "*41", "interface": "ether9", "gateway": "10.9.0.1", "script": "script del cliente"},
        ]
        self.removed: list[tuple[str, str]] = []
        self.added: list[tuple[str, dict]] = []
        self.dhcp_set: list[dict] = []

    def __call__(self, path, **kwargs):
        if path in ("/tool/netwatch/print", "/ip/firewall/filter/print", "/queue/simple/print", "/queue/type/print"):
            return []
        if path == "/ip/route/print":
            return list(self.routes)
        if path == "/ip/firewall/nat/print":
            return list(self.nat)
        if path == "/ip/firewall/mangle/print":
            return list(self.mangle)
        if path == "/routing/table/print":
            return list(self.tables)
        if path == "/interface/list/member/print":
            return list(self.lan_members)
        if path == "/interface/list/print":
            return list(self.lists)
        if path == "/interface/list/member/remove":
            self.removed.append(("lan_member", kwargs[".id"]))
            return []
        if path == "/interface/list/remove":
            self.removed.append(("lan_list", kwargs[".id"]))
            return []
        if path == "/ip/dhcp-client/print":
            return list(self.dhcp_clients)
        if path == "/ip/dhcp-client/set":
            self.dhcp_set.append(kwargs)
            return []
        if path == "/ip/route/remove":
            self.removed.append(("route", kwargs[".id"]))
            return []
        if path == "/ip/firewall/nat/remove":
            self.removed.append(("nat", kwargs[".id"]))
            return []
        if path == "/ip/firewall/mangle/remove":
            self.removed.append(("mangle", kwargs[".id"]))
            return []
        if path == "/routing/table/remove":
            self.removed.append(("table", kwargs[".id"]))
            return []
        # Cualquier /add de la plantilla nueva.
        self.added.append((path, kwargs))
        return []


@pytest.fixture
def fake_lb():
    lb = MagicMock()
    lb.name = "LB Test"
    return lb


def test_apply_built_script_removes_only_ispsetup_tagged_entries(fake_lb, monkeypatch):
    fake_api = _FakeRouterOsApi()

    @contextmanager
    def _fake_connect(_device):
        yield fake_api

    import app.services.load_balancer.script_runner as script_runner_module
    monkeypatch.setattr(script_runner_module.router_pool, "connect_to", _fake_connect)

    links = [
        WanLink(interface="ether1", gateway="192.168.1.1"),
        WanLink(interface="ether2", gateway="192.168.2.1"),
    ]
    built = build_script("pcc", links, ["bridge-lan"])

    apply_built_script(fake_lb, built)

    assert ("route", "*1") in fake_api.removed
    assert ("nat", "*30") in fake_api.removed
    assert ("mangle", "*10") in fake_api.removed
    assert ("table", "*20") in fake_api.removed
    # Lo que no lleva el tag ISPSETUP (ni el prefijo ispsetup- en tablas) no se toca.
    assert ("route", "*2") not in fake_api.removed
    assert ("nat", "*31") not in fake_api.removed
    assert ("mangle", "*11") not in fake_api.removed
    assert ("table", "*21") not in fake_api.removed
    # La lista de LAN de ISPSETUP y sus miembros se eliminan; la lista y miembros ajenos no.
    assert ("lan_member", "*50") in fake_api.removed
    assert ("lan_list", "*60") in fake_api.removed
    assert ("lan_member", "*51") not in fake_api.removed
    assert ("lan_list", "*61") not in fake_api.removed

    # Y se aplicaron los comandos nuevos de la plantilla.
    assert len(fake_api.added) == len(built.commands)


def test_apply_built_script_wraps_errors(fake_lb, monkeypatch):
    @contextmanager
    def _fake_connect(_device):
        raise Exception("timeout")
        yield  # pragma: no cover

    import app.services.load_balancer.script_runner as script_runner_module
    monkeypatch.setattr(script_runner_module.router_pool, "connect_to", _fake_connect)

    links = [
        WanLink(interface="ether1", gateway="192.168.1.1"),
        WanLink(interface="ether2", gateway="192.168.2.1"),
    ]
    built = build_script("pcc", links, ["bridge-lan"])

    with pytest.raises(LoadBalancerScriptError, match="timeout"):
        apply_built_script(fake_lb, built)


def _patch_connect(monkeypatch, fake_api):
    @contextmanager
    def _fake_connect(_device):
        yield fake_api

    import app.services.load_balancer.script_runner as script_runner_module
    monkeypatch.setattr(script_runner_module.router_pool, "connect_to", _fake_connect)


def test_apply_clears_old_ispsetup_dhcp_script_but_not_foreign_ones(fake_lb, monkeypatch):
    fake_api = _FakeRouterOsApi()
    _patch_connect(monkeypatch, fake_api)
    built = build_script("pcc", [
        WanLink(interface="ether1", gateway="192.168.1.1"),
        WanLink(interface="ether2", gateway="192.168.2.1"),
    ], ["bridge-lan"])

    apply_built_script(fake_lb, built)

    assert fake_api.dhcp_set == [{".id": "*40", "script": ""}]


def test_apply_installs_dhcp_script_and_disables_default_route(fake_lb, monkeypatch):
    fake_api = _FakeRouterOsApi()
    _patch_connect(monkeypatch, fake_api)
    built = build_script("pcc", [
        WanLink(interface="ether1", gateway="10.0.0.1", mode="dhcp"),
        WanLink(interface="ether2", gateway="192.168.2.1"),
    ], ["bridge-lan"])

    apply_built_script(fake_lb, built)

    # Limpieza del script viejo y luego instalación del nuevo en ether1.
    assert fake_api.dhcp_set[-1] == {
        ".id": "*40",
        "add-default-route": "no",
        "script": built.dhcp_clients[0][1],
    }


def test_apply_fails_when_dhcp_client_missing(fake_lb, monkeypatch):
    fake_api = _FakeRouterOsApi()
    _patch_connect(monkeypatch, fake_api)
    built = build_script("pcc", [
        WanLink(interface="ether7", gateway="10.7.0.1", mode="dhcp"),
        WanLink(interface="ether2", gateway="192.168.2.1"),
    ], ["bridge-lan"])

    with pytest.raises(LoadBalancerScriptError, match="ether7"):
        apply_built_script(fake_lb, built)


def test_resolve_dhcp_gateways_fills_gateway_from_client(fake_lb, monkeypatch):
    _patch_connect(monkeypatch, _FakeRouterOsApi())
    links = [
        WanLink(interface="ether1", mode="dhcp"),
        WanLink(interface="ether2", gateway="192.168.2.1"),
    ]

    resolved = resolve_dhcp_gateways(fake_lb, links)

    assert resolved[0].gateway == "10.0.0.1"
    assert resolved[1].gateway == "192.168.2.1"


def test_resolve_dhcp_gateways_without_dhcp_links_does_not_connect(fake_lb, monkeypatch):
    def _boom(_device):
        raise AssertionError("no debería conectar")

    import app.services.load_balancer.script_runner as script_runner_module
    monkeypatch.setattr(script_runner_module.router_pool, "connect_to", _boom)
    links = [WanLink(interface="ether1", gateway="1.1.1.1"), WanLink(interface="ether2", gateway="2.2.2.2")]

    assert resolve_dhcp_gateways(fake_lb, links) == links


def test_resolve_dhcp_gateways_fails_without_lease(fake_lb, monkeypatch):
    fake_api = _FakeRouterOsApi()
    fake_api.dhcp_clients[0]["gateway"] = ""
    _patch_connect(monkeypatch, fake_api)

    with pytest.raises(LoadBalancerScriptError, match="ether1"):
        resolve_dhcp_gateways(fake_lb, [WanLink(interface="ether1", mode="dhcp")])


def test_resolve_dhcp_gateways_fails_without_client(fake_lb, monkeypatch):
    _patch_connect(monkeypatch, _FakeRouterOsApi())

    with pytest.raises(LoadBalancerScriptError, match="ether7"):
        resolve_dhcp_gateways(fake_lb, [WanLink(interface="ether7", mode="dhcp")])
