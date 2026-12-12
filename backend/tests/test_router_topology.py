from app.services.router.topology import build_topology


def _raw(**overrides):
    base = {
        "interfaces": [
            {"name": "ether1", "type": "ether", "running": True, "disabled": False},
            {"name": "ether2", "type": "ether", "running": True, "disabled": False},
            {"name": "ether3", "type": "ether", "running": False, "disabled": False},
            {"name": "ether10", "type": "ether", "running": False, "disabled": True},
            {"name": "sfp-sfpplus1", "type": "ether", "running": True, "disabled": False},
            {"name": "bridge1", "type": "bridge", "running": True, "disabled": False},
        ],
        "bridge_ports": [{"interface": "ether2", "bridge": "bridge1"}, {"interface": "ether3", "bridge": "bridge1"}],
        "addresses": [{"address": "192.168.10.1/24", "interface": "bridge1"}],
        "routes": [{"dst-address": "0.0.0.0/0", "gateway": "10.0.0.1", "immediate-gw": "10.0.0.1%ether1", "active": True}],
        "dhcp_clients": [], "dhcp_servers": [{"interface": "bridge1"}],
        "pppoe_servers": [], "pppoe_clients": [], "vlans": [],
    }
    base.update(overrides)
    return base


def _roles(topology):
    return {p["name"]: p["role"] for p in topology["ports"]}


def test_ports_are_classified_by_function():
    roles = _roles(build_topology(_raw()))

    assert roles["ether1"] == "wan"        # salida de la ruta por defecto
    assert roles["ether2"] == "clients"    # miembro de un bridge con DHCP
    assert roles["ether3"] == "clients"
    assert roles["ether10"] == "free"
    assert roles["sfp-sfpplus1"] == "free"
    assert "bridge1" not in roles          # los bridges no son puertos físicos


def test_ports_use_natural_order():
    names = [p["name"] for p in build_topology(_raw())["ports"]]

    assert names.index("ether2") < names.index("ether10")


def test_bridge_without_services_is_just_a_bridge():
    topology = build_topology(_raw(addresses=[], dhcp_servers=[]))

    assert _roles(topology)["ether2"] == "bridge"


def test_dhcp_client_interface_is_an_uplink_even_without_default_route():
    topology = build_topology(_raw(
        routes=[], dhcp_clients=[{"interface": "sfp-sfpplus1", "gateway": "100.64.0.1"}],
    ))

    assert _roles(topology)["sfp-sfpplus1"] == "wan"
    assert topology["uplinks"][0]["via"] == "dhcp"


def test_vlan_and_pppoe_uplinks_resolve_to_the_physical_port():
    topology = build_topology(_raw(
        routes=[{"dst-address": "0.0.0.0/0", "immediate-gw": "10.1.1.1%pppoe-out1", "active": True}],
        pppoe_clients=[{"name": "pppoe-out1", "interface": "vlan100"}],
        vlans=[{"name": "vlan100", "vlan-id": 100, "interface": "ether1"}],
    ))

    assert _roles(topology)["ether1"] == "wan"
    assert topology["uplinks"][0]["via"] == "pppoe"
    assert topology["uplinks"][0]["state_port"] == "ether1"


def test_ports_of_a_bridge_that_is_the_uplink_are_wan():
    topology = build_topology(_raw(
        routes=[{"dst-address": "0.0.0.0/0", "immediate-gw": "10.0.0.1%bridge1", "active": True}],
    ))

    assert _roles(topology)["ether2"] == "wan"


def test_pppoe_server_interface_is_marked_pppoe():
    topology = build_topology(_raw(
        bridge_ports=[], dhcp_servers=[], pppoe_servers=[{"interface": "ether2", "service-name": "isp"}],
    ))

    assert _roles(topology)["ether2"] == "pppoe"
    assert topology["pppoe_servers"] == [{"interface": "ether2", "service_name": "isp"}]


def test_disabled_and_inactive_default_routes_are_ignored():
    topology = build_topology(_raw(routes=[
        {"dst-address": "0.0.0.0/0", "immediate-gw": "10.0.0.1%ether1", "disabled": True},
        {"dst-address": "0.0.0.0/0", "immediate-gw": "10.0.0.2%ether3", "active": False},
    ]))

    assert topology["uplinks"] == []
    assert _roles(topology)["ether1"] == "free"


def test_empty_router_does_not_crash():
    topology = build_topology({"interfaces": []})

    assert topology["ports"] == [] and topology["uplinks"] == [] and topology["bridges"] == []


def _neighbor(**kw):
    base = {"interface": "ether1", "address": "10.0.0.2", "address4": "10.0.0.2", "mac-address": "AA:BB:CC:00:00:01",
            "identity": "Equipo", "platform": "MikroTik", "version": "7.15"}
    base.update(kw)
    return base


def test_neighbors_are_deduplicated_and_split_by_interface():
    topology = build_topology(_raw(neighbors=[
        _neighbor(interface="ether2,bridge1"),
        _neighbor(interface="ether2,bridge1"),                       # repetido
        _neighbor(address=None, address4=None, identity=""),         # sin IP ni nombre: se descarta
        _neighbor(address="10.0.0.9", address4="10.0.0.9", identity="CPE", platform="LiteBeam M5", **{"mac-address": "AA:BB:CC:00:00:09"}),
    ]))

    neighbors = topology["neighbors"]
    assert len(neighbors) == 2
    assert neighbors[0]["interfaces"] == ["ether2", "bridge1"]
    assert [n["kind"] for n in neighbors] == ["mikrotik", "other"]


def test_vpn_interfaces_go_to_tunnels_and_routed_physical_ports_are_transit():
    raw = _raw(
        interfaces=[
            {"name": "ether1", "type": "ether", "running": True, "disabled": False},
            {"name": "ether2", "type": "ether", "running": True, "disabled": False},
            {"name": "ether4", "type": "ether", "running": True, "disabled": False},
            {"name": "bridge1", "type": "bridge", "running": True, "disabled": False},
            {"name": "zerotier1", "type": "zerotier", "running": True, "disabled": False},
        ],
        addresses=[
            {"address": "192.168.10.1/24", "interface": "bridge1"},
            {"address": "10.255.0.1/30", "interface": "ether4"},
            {"address": "10.147.17.5/24", "interface": "zerotier1"},
        ],
    )
    topology = build_topology(raw, device_ip="10.147.17.5", api_username="admin")

    roles = _roles(topology)
    assert roles["ether4"] == "transit"
    assert "zerotier1" not in roles
    assert len(topology["tunnels"]) == 1
    assert topology["tunnels"][0]["name"] == "zerotier1"
    assert topology["tunnels"][0]["is_management"] is True
    assert topology["management"]["is_vpn"] is True
    assert topology["management"]["interface"] == "zerotier1"
