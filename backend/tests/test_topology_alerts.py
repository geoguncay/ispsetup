from app.services.router.topology_alerts import build_alerts


def _port(name, role="free", running=True, disabled=False):
    return {"name": name, "role": role, "running": running, "disabled": disabled}


def _topology(ports, uplinks=None, bridges=None):
    return {"ports": ports, "uplinks": uplinks or [], "bridges": bridges or []}


def _up(interface):
    return {"interface": interface, "state_port": interface}


def _codes(alerts):
    return [a["code"] for a in alerts]


def test_all_uplinks_down_is_critical_and_counts_affected_clients():
    alerts = build_alerts(_topology([_port("ether1", "wan", running=False)], [_up("ether1")]), None, [], 68)

    assert alerts[0]["severity"] == "critical" and alerts[0]["code"] == "uplinks_down"
    assert "68 clientes" in alerts[0]["message"]


def test_one_of_two_uplinks_down_is_only_a_warning():
    topology = _topology(
        [_port("ether1", "wan"), _port("ether2", "wan", running=False)], [_up("ether1"), _up("ether2")]
    )

    alerts = build_alerts(topology, None, [], 10)

    assert _codes(alerts) == ["uplink_down"] and alerts[0]["severity"] == "warning"
    assert "ether2" in alerts[0]["message"]


def test_healthy_router_has_no_alerts():
    topology = _topology([_port("ether1", "wan")], [_up("ether1")])

    assert build_alerts(topology, None, [], 5) == []


def test_no_uplink_detected_is_a_warning():
    assert _codes(build_alerts(_topology([_port("ether1", running=False)]), None, [], 0)) == ["no_uplink"]


def test_upstream_offline_is_critical():
    topology = _topology([_port("ether1", "wan")], [_up("ether1")])

    alerts = build_alerts(topology, {"name": "Balanceador", "status": "tunnel_down"}, [], 12)

    assert _codes(alerts) == ["upstream_down"] and "Balanceador" in alerts[0]["message"]


def test_unknown_upstream_status_does_not_alert():
    topology = _topology([_port("ether1", "wan")], [_up("ether1")])

    assert build_alerts(topology, {"name": "X", "status": None}, [], 1) == []


def test_downstream_router_offline_reports_its_clients():
    topology = _topology([_port("ether1", "wan")], [_up("ether1")])
    children = [{"name": "RB-Hijo", "status": "offline", "clients": 1}, {"name": "RB-Ok", "status": "online", "clients": 9}]

    alerts = build_alerts(topology, None, children, 0)

    assert _codes(alerts) == ["downstream_down"]
    assert "RB-Hijo" in alerts[0]["message"] and "1 cliente sin servicio" in alerts[0]["message"]


def test_client_network_without_any_link_is_flagged():
    topology = _topology(
        [_port("ether1", "wan"), _port("ether2", "clients", running=False), _port("ether3", "clients", running=False)],
        [_up("ether1")],
        [{"name": "bridge1", "ports": ["ether2", "ether3"], "dhcp_server": True, "pppoe_server": False, "is_uplink": False}],
    )

    alerts = build_alerts(topology, None, [], 3)

    assert _codes(alerts) == ["clients_network_down"] and "2 puertos" in alerts[0]["message"]


def test_free_port_with_link_is_informational_and_sorted_last():
    topology = _topology(
        [_port("ether1", "wan", running=False), _port("ether5", "free")], [_up("ether1")]
    )

    alerts = build_alerts(topology, None, [], 1)

    assert _codes(alerts) == ["uplinks_down", "free_port_linked"]
    assert [a["severity"] for a in alerts] == ["critical", "info"]


def test_uplink_through_vlan_uses_the_physical_port_state():
    topology = _topology(
        [_port("ether1", "wan", running=True)], [{"interface": "vlan100", "state_port": "ether1"}]
    )

    assert build_alerts(topology, None, [], 1) == []


def test_vpn_uplink_running_does_not_trigger_false_uplinks_down():
    topology = _topology(
        [_port("ether1", "transit", running=True)],
        [{"interface": "wg-wan", "state_port": None, "running": True, "disabled": False, "is_vpn": True}],
    )

    assert build_alerts(topology, None, [], 20) == []


def test_transit_port_with_link_does_not_trigger_free_port_linked():
    topology = _topology(
        [_port("ether1", "wan", running=True), _port("ether4", "transit", running=True)],
        [_up("ether1")],
    )

    assert build_alerts(topology, None, [], 5) == []
