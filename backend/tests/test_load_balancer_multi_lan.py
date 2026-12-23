"""
Varias redes LAN: modelo, compatibilidad con la LAN única, validaciones y guardado.
"""
import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.models.load_balancer import LoadBalancer
from app.schemas.load_balancer import LoadBalancerConfig, normalize_network_config
from app.services.load_balancer.config_checks import check_against_device
from app.services.load_balancer.network_builder import (
    build_network_plan,
    build_rollback_script,
    needs_fasttrack_off,
    vlan_layout,
)
from app.services.load_balancer.script_builder import WanLink
from app.services.load_balancer.script_runner import _set_fasttrack
from app.services.load_balancer.stats import configured_interfaces
from app.services.load_balancer.wizard_script import build_wizard_script
from tests.test_load_balancer_wizard import (  # noqa: F401 — fixtures reutilizadas
    _admin_headers,
    _config,
    _create_load_balancer,
    _fake_device,
    _state,
    client,
    no_redis,
    setup_db,
)


def _lan(index: int, **extra) -> dict:
    lan = {"interfaces": [f"ether{index + 2}"], "bridge_name": f"bridge-lan{index}", "address": f"192.168.{index}.1/24"}
    lan.update(extra)
    return lan


def _multi(*lans) -> dict:
    config = _config(lans=list(lans), dns_servers=["1.1.1.1"])
    del config["lan"]
    return config


def test_single_lan_format_is_still_accepted():
    config = LoadBalancerConfig(**_config())
    assert len(config.lans) == 1
    assert config.dns_servers == ["1.1.1.1", "8.8.8.8"]


def test_accepts_several_lans_with_all_options():
    config = LoadBalancerConfig(**_multi(
        _lan(1, name="Oficina", download_limit_mbps=100, client_download_limit_mbps=10),
        _lan(2, name="Invitados", vlan_id=20, isolated=True, use_bridge=False,
             dhcp={"range_start": "192.168.2.10", "range_end": "192.168.2.50"}, client_dns=["9.9.9.9"]),
        # El mismo puerto puede llevar otra VLAN además de la LAN sin etiqueta.
        _lan(3, vlan_id=30, interfaces=["ether3"]),
    ))
    assert [lan.effective_interface for lan in config.lans] == ["bridge-lan1", "vlan20", "bridge-lan3"]


@pytest.mark.parametrize("lans, message", [
    ((_lan(1), _lan(2, interfaces=["ether3"])), "dos redes LAN sin VLAN"),
    ((_lan(1, vlan_id=10), _lan(2, vlan_id=10)), "ID de VLAN"),
    ((_lan(1), _lan(2, bridge_name="bridge-lan1")), "su propio bridge"),
    ((_lan(1), _lan(2, address="192.168.1.129/25")), "se solapan"),
    ((_lan(1, name="Casa"), _lan(2, name="casa")), "nombre de una red LAN"),
    ((_lan(1), _lan(2, interfaces=["ether2"])), "WAN y LAN"),
    ((_lan(1, bridge_name="ether5"), _lan(2, interfaces=["ether5"])), "coincide"),
    ((_lan(1, download_limit_mbps=5, client_download_limit_mbps=10),), "no puede superar"),
    ((_lan(1, client_dns=["9.9.9.9"]),), "activa el servidor DHCP"),
    ((_lan(1, vlan_id=4095),), "4094"),
    (tuple(_lan(i, interfaces=[f"ether{i + 2}"]) for i in range(1, 10)), "at most 8"),
])
def test_rejects_invalid_combinations(lans, message):
    with pytest.raises(ValidationError, match=message):
        LoadBalancerConfig(**_multi(*lans))


def test_checks_every_lan_against_the_device():
    state = {
        "interfaces": [{"name": f"ether{i}"} for i in range(1, 6)], "addresses": [], "bridges": ["otro"],
        "bridge_items": [], "bridge_ports": [{"bridge": "otro", "interface": "ether4", "managed": False}],
        "dhcp_clients": [], "dhcp_servers": [], "pools": [], "dhcp_networks": [],
        "management_interface": "ether5", "dns": {"servers": []},
    }
    config = LoadBalancerConfig(**_multi(_lan(1), _lan(2), _lan(3), _lan(6)))
    errors, _ = check_against_device(config, state)
    text = " ".join(errors)
    assert "ether4 ya es puerto del bridge otro" in text   # segunda LAN
    assert "ether5 se usa para administrar" in text        # tercera LAN
    assert "ether8 no existe" in text                      # cuarta LAN


def test_old_saved_config_reads_as_one_lan_and_matches_the_new_shape():
    old = {
        "routes": [], "classifier": "both-addresses", "failover_interval": 10,
        "lan": {"address": "192.168.88.1/24", "interfaces": ["ether3"], "use_bridge": True,
                "bridge_name": "bridge-lan", "dns_servers": ["1.1.1.1"],
                "dhcp": {"lease_hours": 24, "range_end": "192.168.88.200", "range_start": "192.168.88.10"}},
    }
    normalized = normalize_network_config(old)
    assert normalized["dns_servers"] == ["1.1.1.1"]
    assert [lan["interfaces"] for lan in normalized["lans"]] == [["ether3"]]
    assert "lan" not in normalized
    # Volver a guardar lo mismo produce exactamente la misma forma (sin "cambios sin aplicar").
    saved = _config(**normalized)
    del saved["lan"]
    resaved = LoadBalancerConfig(**saved).to_network_config()
    assert str(resaved) == str(normalized)


def test_saves_several_lans(client: TestClient, monkeypatch):
    headers = _admin_headers(client)
    lb = _create_load_balancer(client, headers)
    _fake_device(monkeypatch)
    payload = _multi(_lan(1, name="Oficina"), _lan(2, name="Invitados", isolated=True))

    saved = client.put(f"/api/load-balancers/{lb['id']}/config", headers=headers, json=payload)
    assert saved.status_code == 200, saved.text
    body = saved.json()
    assert body["lan_links"] == [
        {"interface": "bridge-lan1", "name": "Oficina"}, {"interface": "bridge-lan2", "name": "Invitados"},
    ]
    assert [lan["name"] for lan in body["network_config"]["lans"]] == ["Oficina", "Invitados"]

    preview = client.post(f"/api/load-balancers/{lb['id']}/preview", headers=headers, json=payload).json()
    assert preview["errors"] == []
    assert 'comment="ISPSETUP Aislar LAN (bridge-lan2 a bridge-lan1)"' in preview["script"]


def _dhcp(index: int) -> dict:
    return {"range_start": f"192.168.{index}.10", "range_end": f"192.168.{index}.50"}


def _two_lans(**second) -> LoadBalancerConfig:
    return LoadBalancerConfig(**_multi(
        _lan(1, dhcp=_dhcp(1)),
        _lan(2, dhcp=_dhcp(2), client_dns=["9.9.9.9", "149.112.112.112"], **second),
    ))


def _applied_state() -> dict:
    """Equipo con la primera LAN ya aplicada por ISPSETUP (nombres de la LAN única)."""
    return _state(
        bridges=["bridge-lan1"],
        bridge_items=[{"id": "*1", "name": "bridge-lan1", "managed": True}],
        bridge_ports=[{"id": "*2", "bridge": "bridge-lan1", "interface": "ether3", "managed": True}],
        addresses=[{"id": "*3", "interface": "bridge-lan1", "address": "192.168.1.1/24", "managed": True}],
        pools=[{"id": "*4", "name": "ispsetup-pool", "ranges": "192.168.1.10-192.168.1.50"}],
        dhcp_servers=[{"id": "*5", "name": "ispsetup-dhcp", "interface": "bridge-lan1", "lease_time": "1d00:00:00"}],
        dhcp_networks=[{"id": "*6", "address": "192.168.1.0/24", "gateway": "192.168.1.1",
                        "dns_server": "192.168.1.1", "managed": True}],
        dhcp_clients=[{"id": "*7", "interface": "ether2", "managed": True}],
    )


def _params(commands, path):
    return [params for command, params in commands if command == path]


def test_plan_adds_a_second_lan_without_touching_the_first():
    config = _two_lans()
    plan = build_network_plan(config, _applied_state(), "run-1")

    assert plan.removals == []
    assert [p["name"] for p in _params(plan.commands, "/interface/bridge/add")] == ["bridge-lan2"]
    server = _params(plan.commands, "/ip/dhcp-server/add")
    assert [(s["name"], s["address-pool"], s["interface"]) for s in server] == [
        ("ispsetup-dhcp-2", "ispsetup-pool-2", "bridge-lan2"),
    ]
    # Cada LAN entrega su DNS; la segunda usa los suyos y el router los generales.
    network = _params(plan.commands, "/ip/dhcp-server/network/add")
    assert [n["dns-server"] for n in network] == ["9.9.9.9,149.112.112.112"]
    assert _params(plan.commands, "/ip/dns/set")[0]["servers"] == "1.1.1.1"

    links = [WanLink(**w.model_dump()) for w in config.wan_links]
    links[1].gateway = "100.64.0.1"
    built = build_wizard_script(config, links, plan)
    members = [p["interface"] for p in _params(built.commands, "/interface/list/member/add")]
    assert members == ["bridge-lan1", "bridge-lan2"]


def test_order_of_lans_does_not_rename_the_applied_one():
    config = LoadBalancerConfig(**_multi(_lan(2, dhcp=_dhcp(2)), _lan(1, dhcp=_dhcp(1))))
    plan = build_network_plan(config, _applied_state(), "run-1")

    assert plan.removals == []
    assert [s["name"] for s in _params(plan.commands, "/ip/dhcp-server/add")] == ["ispsetup-dhcp-2"]


def test_removing_a_lan_removes_only_what_it_owned():
    state = _applied_state()
    state["bridges"].append("bridge-lan2")
    state["bridge_items"].append({"id": "*8", "name": "bridge-lan2", "managed": True})
    state["bridge_ports"].append({"id": "*9", "bridge": "bridge-lan2", "interface": "ether4", "managed": True})
    state["addresses"].append({"id": "*10", "interface": "bridge-lan2", "address": "192.168.2.1/24", "managed": True})
    state["pools"] += [{"id": "*11", "name": "ispsetup-pool-2", "ranges": "192.168.2.10-192.168.2.50"},
                       {"id": "*12", "name": "ispsetup-pool-ajeno", "ranges": "10.0.0.1-10.0.0.9"}]
    state["dhcp_servers"].append(
        {"id": "*13", "name": "ispsetup-dhcp-2", "interface": "bridge-lan2", "lease_time": "1d00:00:00"})
    state["dhcp_networks"].append({"id": "*14", "address": "192.168.2.0/24", "gateway": "192.168.2.1",
                                   "dns_server": "192.168.2.1", "managed": True})

    plan = build_network_plan(LoadBalancerConfig(**_multi(_lan(1, dhcp=_dhcp(1)))), state, "run-1")

    assert [r.item_id for r in plan.removals] == ["*13", "*14", "*11", "*10", "*9", "*8"]


def test_rollback_covers_every_new_lan():
    config = LoadBalancerConfig(**_multi(_lan(1, dhcp=_dhcp(1)), _lan(2, dhcp=_dhcp(2))))
    script = build_rollback_script(config, _state(), build_network_plan(config, _state(), "run-9"))

    for name in ("ispsetup-dhcp", "ispsetup-dhcp-2", "ispsetup-pool", "ispsetup-pool-2"):
        assert f'name="{name}"]' in script
    assert 'filter enable [find where comment~"ispsetup:fasttrack-off"]' in script


class _FastTrackApi:
    def __init__(self, *rules):
        self.rules, self.sets = list(rules), []

    def __call__(self, path, **params):
        if path == "/ip/firewall/filter/print":
            return self.rules
        self.sets.append(params)
        return []


def test_fasttrack_is_disabled_and_only_its_own_rules_are_enabled_again():
    default = {".id": "*1", "action": "fasttrack-connection", "comment": "defconf: fasttrack", "disabled": "false"}
    by_admin = {".id": "*2", "action": "fasttrack-connection", "comment": "apagada a mano", "disabled": "true"}
    other = {".id": "*3", "action": "accept", "disabled": "false"}

    api = _FastTrackApi(default, by_admin, other)
    _set_fasttrack(api, enabled=False)
    assert api.sets == [{".id": "*1", "disabled": "yes", "comment": "defconf: fasttrack ispsetup:fasttrack-off"}]
    assert "ISPSETUP" not in api.sets[0]["comment"]  # la limpieza no debe borrar la regla

    off = {**default, "disabled": "true", "comment": api.sets[0]["comment"]}
    api = _FastTrackApi(off, by_admin)
    _set_fasttrack(api, enabled=True)
    assert api.sets == [{".id": "*1", "disabled": "no", "comment": "defconf: fasttrack"}]


def test_preview_with_two_lans_generates_the_script_and_warns_about_fasttrack(client: TestClient, monkeypatch):
    headers = _admin_headers(client)
    lb = _create_load_balancer(client, headers)
    _fake_device(monkeypatch, extra={
        "/ip/firewall/filter/print": [{".id": "*1", "action": "fasttrack-connection", "disabled": "false"}],
    })
    payload = _multi(_lan(1, dhcp=_dhcp(1)), _lan(2, dhcp=_dhcp(2)))

    preview = client.post(f"/api/load-balancers/{lb['id']}/preview", headers=headers, json=payload).json()

    assert preview["errors"] == []
    assert "ispsetup-dhcp-2" in preview["script"]
    assert any("FastTrack" in warning for warning in preview["warnings"])


def test_vlan_interfaces_go_on_the_port_or_on_the_bridge_that_owns_it():
    config = LoadBalancerConfig(**_multi(
        _lan(1, interfaces=["ether3"]),
        _lan(2, interfaces=["ether3"], vlan_id=20, use_bridge=False),      # sobre el bridge de la LAN 1
        _lan(3, interfaces=["ether4", "ether5"], vlan_id=30),              # una VLAN por puerto, en su bridge
    ))
    assert [(v["name"], v["parent"], v["bridge"]) for v in vlan_layout(config)] == [
        ("vlan20", "bridge-lan1", None),
        ("vlan30-ether4", "ether4", "bridge-lan3"),
        ("vlan30-ether5", "ether5", "bridge-lan3"),
    ]
    plan = build_network_plan(config, _state(), "run-1")
    order = [path for path, _ in plan.commands]
    assert order.index("/interface/bridge/add") < order.index("/interface/vlan/add")
    ports = [(p["bridge"], p["interface"]) for p in _params(plan.commands, "/interface/bridge/port/add")]
    # ether4 y ether5 no entran directamente al bridge: entran sus interfaces VLAN.
    assert ports == [
        ("bridge-lan1", "ether3"), ("bridge-lan3", "vlan30-ether4"), ("bridge-lan3", "vlan30-ether5"),
    ]
    assert "/interface vlan remove [find where comment~\"run-1\"]" in build_rollback_script(config, _state(), plan)


def test_changing_the_vlan_port_recreates_what_depended_on_it():
    config = LoadBalancerConfig(**_multi(
        _lan(2, interfaces=["ether4"], vlan_id=20, use_bridge=False, dhcp=_dhcp(2)),
    ))
    state = _state(
        vlans=[{"id": "*V", "name": "vlan20", "vlan_id": 20, "interface": "ether3", "managed": True}],
        addresses=[{"id": "*A", "interface": "vlan20", "address": "192.168.2.1/24", "managed": True}],
        pools=[{"id": "*P", "name": "ispsetup-pool", "ranges": "192.168.2.10-192.168.2.50"}],
        dhcp_servers=[{"id": "*S", "name": "ispsetup-dhcp", "interface": "vlan20", "lease_time": "1d00:00:00"}],
    )
    plan = build_network_plan(config, state, "run-1")

    assert [r.item_id for r in plan.removals] == ["*S", "*A", "*V"]
    paths = [path for path, _ in plan.commands]
    assert {"/interface/vlan/add", "/ip/address/add", "/ip/dhcp-server/add"} <= set(paths)


def test_isolation_blocks_both_directions_only_for_isolated_lans():
    config = LoadBalancerConfig(**_multi(_lan(1), _lan(2), _lan(3, isolated=True)))
    rules = [p for p in _params(build_network_plan(config, _state(), "r").commands, "/ip/firewall/filter/add")
             if p["chain"] == "forward"]
    assert {(r["in-interface"], r["out-interface"]) for r in rules} == {
        ("bridge-lan3", "bridge-lan1"), ("bridge-lan1", "bridge-lan3"),
        ("bridge-lan3", "bridge-lan2"), ("bridge-lan2", "bridge-lan3"),
    }
    assert all(r["action"] == "drop" for r in rules)


def test_limits_create_queues_and_require_fasttrack_off_even_in_failover():
    config = LoadBalancerConfig(**{**_multi(
        _lan(1, download_limit_mbps=100, upload_limit_mbps=20, client_download_limit_mbps=10),
        _lan(2),
    ), "algorithm": "failover"})
    commands = build_network_plan(config, _state(), "r").commands

    assert needs_fasttrack_off(config)
    assert _params(commands, "/queue/type/add") == [{
        "name": "ispsetup-pcq-down-bridge-lan1", "kind": "pcq", "pcq-rate": "10M", "pcq-classifier": "dst-address",
    }]
    queue, = _params(commands, "/queue/simple/add")
    assert queue["target"] == "192.168.1.0/24"
    assert queue["max-limit"] == "20M/100M"  # subida/descarga
    assert queue["queue"] == "default-small/ispsetup-pcq-down-bridge-lan1"
    assert not needs_fasttrack_off(LoadBalancerConfig(**{**_multi(_lan(1)), "algorithm": "failover"}))


def test_checks_vlan_conflicts_on_the_device():
    state = _state(
        interfaces=[{"name": f"ether{i}"} for i in range(1, 6)] + [{"name": "vlan20"}], management_interface="ether5",
        bridges=["otro"], bridge_ports=[{"bridge": "otro", "interface": "ether4", "managed": False}],
        vlans=[{"id": "*1", "name": "vlan20", "vlan_id": 99, "interface": "ether2", "managed": False}],
    )
    config = LoadBalancerConfig(**_multi(_lan(1, interfaces=["ether4"], vlan_id=20, use_bridge=False)))
    errors = " ".join(check_against_device(config, state)[0])
    assert "es puerto del bridge otro" in errors
    assert "vlan20 ya existe en el equipo con otra configuración" in errors


def test_statistics_totals_do_not_count_the_same_traffic_twice():
    config = LoadBalancerConfig(**_multi(
        _lan(1, name="Oficina", interfaces=["ether3"]),
        _lan(2, interfaces=["ether4"], use_bridge=False),
        _lan(3, interfaces=["ether3"], vlan_id=20, use_bridge=False),   # montada sobre bridge-lan1
        _lan(4, interfaces=["ether5"], vlan_id=30),                     # puerto propio
    ))
    lb = LoadBalancer(wan_links=[{"interface": "ether1"}], lan_links=[], network_config=config.to_network_config())

    interfaces = {i["name"]: (i["role"], i["counted_in_total"]) for i in configured_interfaces(lb)}

    assert interfaces == {
        "ether1": ("wan", True), "bridge-lan1": ("bridge", True), "ether4": ("lan", True),
        "vlan20": ("lan", False), "bridge-lan4": ("bridge", True),
        "ether3": ("lan", False), "ether5": ("lan", False),
    }


@pytest.mark.parametrize("server, blocks", [
    ({"name": "dhcp1", "interface": "ether3", "disabled": False}, True),
    ({"name": "dhcp1", "interface": "ether3", "disabled": True}, False),
    ({"name": "ispsetup-dhcp", "interface": "ether3", "disabled": False}, False),  # se recrea en el bridge
])
def test_own_dhcp_server_on_a_port_blocks_moving_it_to_a_bridge(server, blocks):
    state = _state(
        interfaces=[{"name": f"ether{i}"} for i in range(1, 6)], management_interface="ether5",
        dhcp_servers=[{"id": "*1", **server}],
    )
    errors, _ = check_against_device(LoadBalancerConfig(**_multi(_lan(1, interfaces=["ether3"]))), state)
    assert any("entrar en el bridge" in error for error in errors) is blocks
