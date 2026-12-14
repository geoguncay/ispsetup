"""Pruebas de detección de salida real a Internet (Netwatch y ping redundante)."""
from app.services.router.internet_check import (
    check_device_internet,
    check_internet_via_ping,
    evaluate_netwatch_rows,
)


def test_netwatch_all_up_is_online():
    rows = [
        {"comment": "ISPSETUP Failover WAN1 (ether1)", "host": "1.1.1.1", "status": "up", "disabled": "false"},
        {"comment": "ISPSETUP Failover WAN2 (ether2)", "host": "8.8.8.8", "status": "up", "disabled": "false"},
    ]
    res = evaluate_netwatch_rows(rows, wan_links=[{"interface": "ether1", "name": "Claro"}])
    assert res is not None
    assert res.checked is True
    assert res.internet_ok is True
    assert res.wans_down == []
    assert res.wans_up == ["ether1 (Claro)", "ether2"]
    assert res.source == "netwatch"


def test_netwatch_partial_down_reports_degraded_wan():
    rows = [
        {"comment": "ISPSETUP Failover WAN1 (ether1)", "host": "1.1.1.1", "status": "down", "disabled": "false"},
        {"comment": "ISPSETUP Failover WAN2 (ether2)", "host": "8.8.8.8", "status": "up", "disabled": "false"},
    ]
    res = evaluate_netwatch_rows(
        rows,
        wan_links=[{"interface": "ether1", "name": "Fibra Claro"}, {"interface": "ether2", "name": "Netlife"}],
    )
    assert res is not None
    assert res.internet_ok is True
    assert res.wans_down == ["ether1 (Fibra Claro)"]
    assert res.wans_up == ["ether2 (Netlife)"]
    assert "Fibra Claro" in (res.detail or "")


def test_netwatch_all_down_reports_no_internet():
    rows = [
        {"comment": "ISPSETUP Failover WAN1 (ether1)", "host": "1.1.1.1", "status": "down", "disabled": "false"},
        {"comment": "ISPSETUP Failover WAN2 (ether2)", "host": "8.8.8.8", "status": "down", "disabled": "false"},
    ]
    res = evaluate_netwatch_rows(rows)
    assert res is not None
    assert res.internet_ok is False
    assert res.wans_down == ["ether1", "ether2"]


def test_netwatch_ignores_disabled_and_unmanaged_rules():
    rows = [
        {"comment": "Otra regla del usuario", "host": "1.1.1.1", "status": "down", "disabled": "false"},
        {"comment": "ISPSETUP Failover WAN1 (ether1)", "host": "1.1.1.1", "status": "down", "disabled": "true"},
    ]
    assert evaluate_netwatch_rows(rows) is None


def test_ping_redundant_targets_avoids_false_positive_when_second_host_replies():
    calls = []

    def fake_api(path, **kwargs):
        assert path == "/tool/ping"
        calls.append(kwargs["address"])
        if kwargs["address"] == "1.1.1.1":
            return [{"host": "1.1.1.1", "status": "timeout"}]
        return [{"host": "8.8.8.8", "time": "12ms", "ttl": 57}]

    res = check_internet_via_ping(fake_api, targets=["1.1.1.1", "8.8.8.8"])
    assert calls == ["1.1.1.1", "8.8.8.8"]
    assert res.checked is True
    assert res.internet_ok is True
    assert res.source == "ping"


def test_ping_fails_both_targets_reports_no_internet():
    def fake_api(path, **kwargs):
        return [{"host": kwargs["address"], "status": "timeout", "received": "0"}]

    res = check_internet_via_ping(fake_api, targets=["1.1.1.1", "8.8.8.8"])
    assert res.checked is True
    assert res.internet_ok is False
    assert "1.1.1.1" in (res.detail or "") and "8.8.8.8" in (res.detail or "")


def test_check_device_internet_falls_back_to_ping_when_no_netwatch():
    def fake_api(path, **kwargs):
        if path == "/tool/netwatch/print":
            return []
        if path == "/tool/ping":
            return [{"host": kwargs["address"], "time": "8ms"}]
        raise AssertionError(path)

    res = check_device_internet(fake_api, targets=["1.1.1.1", "8.8.8.8"])
    assert res.checked is True
    assert res.internet_ok is True
    assert res.source == "ping"
