"""Tests de la comparación de configuración de balanceo -> eventos de historial (pura)."""
from app.services.load_balancer.config_events import diff_balancing_config


def _link(iface, **kw):
    return {"interface": iface, "gateway": "192.168.1.1", "mode": "static", "weight": 1, "priority": 0, **kw}


def test_no_changes_yields_no_events():
    links = [_link("ether1"), _link("ether2")]

    assert diff_balancing_config("pcc", links, "pcc", [dict(l) for l in links]) == []


def test_added_and_removed_links():
    events = diff_balancing_config("pcc", [_link("ether1")], "pcc", [_link("ether2", mode="dhcp", gateway=None)])

    kinds = {(iface, kind) for iface, kind, _ in events}
    assert kinds == {("ether2", "link_added"), ("ether1", "link_removed")}
    added = next(detail for iface, kind, detail in events if kind == "link_added")
    assert "IP dinámica (DHCP)" in added


def test_static_to_dhcp_and_weight_change_listed_in_detail():
    events = diff_balancing_config(
        "pcc", [_link("ether1")], "pcc", [_link("ether1", mode="dhcp", gateway=None, weight=3)]
    )

    assert len(events) == 1
    iface, kind, detail = events[0]
    assert (iface, kind) == ("ether1", "link_updated")
    assert "IP fija → IP dinámica (DHCP)" in detail and "Peso: 1 → 3" in detail


def test_gateway_change_on_static_link():
    events = diff_balancing_config("pcc", [_link("ether1")], "pcc", [_link("ether1", gateway="192.168.1.254")])

    assert events == [("ether1", "link_updated", "Gateway: 192.168.1.1 → 192.168.1.254")]


def test_algorithm_change_is_a_general_event():
    links = [_link("ether1")]

    assert diff_balancing_config("pcc", links, "failover", links) == [("", "algorithm_changed", "PCC → Failover")]


def test_legacy_links_without_mode_are_treated_as_static():
    legacy = {"interface": "ether1", "gateway": "192.168.1.1", "weight": 1, "priority": 0}

    assert diff_balancing_config("pcc", [legacy], "pcc", [_link("ether1")]) == []


def test_renaming_a_link_is_a_link_update():
    events = diff_balancing_config(
        "pcc", [_link("ether1", name="Fibra")], "pcc", [_link("ether1", name="Fibra Claro")]
    )

    assert events == [("ether1", "link_updated", "Nombre: Fibra → Fibra Claro")]


def test_added_link_description_includes_name():
    events = diff_balancing_config("pcc", [], "pcc", [_link("ether1", name="Fibra")])

    assert "nombre Fibra" in events[0][2]


def test_diff_lan_config_added_removed_and_renamed():
    from app.services.load_balancer.config_events import diff_lan_config

    old = [{"interface": "bridge-lan", "name": "Clientes"}, {"interface": "vlan10", "name": None}]
    new = [{"interface": "bridge-lan", "name": "Red clientes"}, {"interface": "vlan20", "name": "Oficina"}]

    events = diff_lan_config(old, new)

    assert ("bridge-lan", "lan_updated", "Nombre: Clientes → Red clientes") in events
    assert ("vlan20", "lan_added", "nombre Oficina") in events
    assert ("vlan10", "lan_removed", "sin nombre") in events
    assert len(events) == 3


def test_diff_lan_config_without_changes_is_empty():
    from app.services.load_balancer.config_events import diff_lan_config

    links = [{"interface": "bridge-lan", "name": None}]

    assert diff_lan_config(links, [dict(links[0])]) == []
