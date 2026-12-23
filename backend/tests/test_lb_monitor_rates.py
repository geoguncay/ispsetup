"""Tasas del balanceador tomadas de /interface/monitor-traffic (como MikroDash), con respaldo a contadores."""
from datetime import UTC

from app.services.router.traffic_rates import collect_monitor_rates as _collect_monitor_rates
from app.services.router.traffic_rates import is_active as _is_active
from app.workers.lb_traffic import calculate_rates


def test_monitor_rates_parsed_from_router_reply():
    calls = []

    def api(cmd, **kwargs):
        calls.append((cmd, kwargs))
        return iter([
            {"name": "ether1", "rx-bits-per-second": "1500000", "tx-bits-per-second": "250000"},
            {"name": "ether2", "rx-bits-per-second": "0", "tx-bits-per-second": "12"},
        ])

    rates = _collect_monitor_rates(api, ["ether1", "ether2"])
    assert rates == {"ether1": (1500000, 250000), "ether2": (0, 12)}
    assert calls == [("/interface/monitor-traffic", {"interface": "ether1,ether2", "once": ""})]


def test_monitor_rates_fall_back_to_none_when_router_fails():
    def api(cmd, **kwargs):
        raise RuntimeError("no such command")

    assert _collect_monitor_rates(api, ["ether1"]) is None


def test_no_active_interfaces_means_no_query():
    def api(cmd, **kwargs):
        raise AssertionError("no debe consultarse sin interfaces activas")

    assert _collect_monitor_rates(api, []) == {}


def test_is_active_ignores_down_and_disabled():
    assert _is_active({"running": "true", "disabled": "false"})
    assert not _is_active({"running": "false", "disabled": "false"})
    assert not _is_active({"running": "true", "disabled": "true"})


class _FakeRedis:
    def __init__(self):
        self.store = {}

    async def get(self, key):
        return self.store.get(key)

    async def setex(self, key, ttl, value):
        self.store[key] = value


def test_calculate_rates_prefers_router_rates_and_keeps_counters():
    import asyncio
    import uuid
    from datetime import datetime

    lb_id = uuid.uuid4()
    now = datetime(2026, 12, 21, 12, 0, 5, tzinfo=UTC)
    redis = _FakeRedis()
    sample = {"interface_name": "ether1", "rx_bytes": 1000, "tx_bytes": 2000,
              "rx_rate_live": 1500000, "tx_rate_live": 250000}
    out = asyncio.run(calculate_rates(lb_id, [sample], now, redis))
    assert out[0]["rx_rate"] == 1500000
    assert out[0]["tx_rate"] == 250000
    assert "1000" in redis.store[f"lb:iface_bytes:{lb_id}:ether1"]


def test_router_interface_rates_use_router_rates_too():
    import asyncio
    import uuid
    from datetime import datetime

    from app.workers.traffic import calculate_interface_rates

    router_id = uuid.uuid4()
    now = datetime(2026, 12, 21, 12, 0, 5, tzinfo=UTC)
    sample = {"router_id": router_id, "interface_name": "ether1", "rx_bytes": 9, "tx_bytes": 9,
              "timestamp": now, "rx_rate_live": 42000, "tx_rate_live": 7000}
    out = asyncio.run(calculate_interface_rates(router_id, [sample], now, _FakeRedis()))
    assert out[0]["rx_rate"] == 42000
    assert out[0]["tx_rate"] == 7000
