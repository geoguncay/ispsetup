"""Modo de registro de tráfico 'api': conexiones del firewall → bytes por cliente."""
import json
import uuid
from datetime import UTC, datetime, timedelta
from unittest.mock import MagicMock

import pytest

from app.models.router import Router
from app.services.router.operation_profiles import check_compatibility
from app.workers.traffic import (
    CONN_BYTES_KEY,
    calculate_connection_deltas,
    read_connection_counters,
    read_device_details,
)


class FakeRedis:
    """Redis en memoria con get/setex, suficiente para el estado de conexiones."""

    def __init__(self):
        self.store: dict[str, str] = {}

    async def get(self, key):
        return self.store.get(key)

    async def setex(self, key, _ttl, value):
        self.store[key] = value
        return True


def _router(traffic_accounting="api") -> Router:
    r = Router()
    r.id = uuid.uuid4()
    r.traffic_accounting = traffic_accounting
    return r


def _api_with_connections(rows):
    api = MagicMock()
    api.path.return_value = rows
    return api


def _at(seconds: float) -> datetime:
    return datetime(2026, 12, 18, 12, 0, 0, tzinfo=UTC) + timedelta(seconds=seconds)


def test_read_counters_only_for_known_clients():
    client_a, client_b = uuid.uuid4(), uuid.uuid4()
    router = _router()
    static_map = {(router.id, "10.0.0.5"): client_a}
    ppp = {"10.20.0.7": client_b}
    rows = [
        {".id": "*1", "src-address": "10.0.0.5:51000", "orig-bytes": "100", "repl-bytes": "900"},
        {".id": "*2", "src-address": "10.20.0.7:443", "orig-bytes": "5", "repl-bytes": "50"},
        {".id": "*3", "src-address": "8.8.8.8:53", "orig-bytes": "1", "repl-bytes": "1"},
        {".id": "*4", "src-address": "[2001:db8::1]:443", "orig-bytes": "1", "repl-bytes": "1"},
    ]

    counters = read_connection_counters(_api_with_connections(rows), router, static_map, ppp)

    assert {(c["id"], c["client_id"]) for c in counters} == {("*1", client_a), ("*2", client_b)}


def test_read_counters_keeps_unassigned_only_when_ip_was_seen_on_lan():
    router = _router()
    rows = [
        {".id": "*1", "src-address": "192.168.1.20:51000", "orig-bytes": "100", "repl-bytes": "900"},
        {".id": "*2", "src-address": "192.168.2.20:51000", "orig-bytes": "100", "repl-bytes": "900"},
    ]

    counters = read_connection_counters(
        _api_with_connections(rows), router, {}, {}, device_macs={"192.168.1.20": "AA:BB:CC:DD:EE:01"}
    )

    assert [counter["ip_address"] for counter in counters] == ["192.168.1.20"]


def test_read_counters_filters_routeros_by_exact_source_ips():
    rows = [
        {".id": "*1", "src-address": "192.168.1.20", "dst-address": "8.8.8.8:443",
         "orig-bytes": "100", "repl-bytes": "900", "protocol": "tcp"},
    ]

    class QueryPath:
        query_words = []

        def select(self, *_keys):
            return self

        def where(self, query):
            self.query_words = list(query)
            return self

        def __iter__(self):
            return iter(rows)

    class Api:
        query_path = QueryPath()

        def path(self, _path):
            return self.query_path

    router = _router()
    counters = read_connection_counters(
        Api(), router, {}, {}, device_macs={
            "192.168.1.20": "AA:00:00:00:00:01",
            "192.168.1.21": "AA:00:00:00:00:02",
        }
    )

    assert len(counters) == 1
    assert sum(word.startswith("?=src-address=") for word in Api.query_path.query_words) == 2
    assert Api.query_path.query_words.count("?#|") == 1


def test_device_details_ignores_wan_and_keeps_vlan_and_lan_neighbors():
    class Api:
        def path(self, path):
            return {
                "/interface/vlan": [{"name": "vlan20", "interface": "ether1"}, {"name": "vlan30", "interface": "ether2"}],
                "/ip/dhcp-server": [
                    {"name": "dhcp-lan", "interface": "vlan30"},
                    {"name": "dhcp-wan", "interface": "ether1"},
                    {"name": "dhcp-ether2", "interface": "ether2"},
                ],
                "/ip/route": [{"dst-address": "0.0.0.0/0", "active": "true", "immediate-gw": "10.0.0.1%vlan20"}],
                "/ip/address": [],
                "/interface/bridge/port": [],
                "/interface/bridge": [],
                "/interface/pppoe-server/server": [],
                "/interface": [{"name": "ether1", "type": "ether"}, {"name": "ether2", "type": "ether"}],
                "/ip/dhcp-server/lease": [
                    {"address": "10.20.0.10", "server": "dhcp-wan", "host-name": "WAN", "mac-address": "AA:00:00:00:00:01"},
                    {"address": "10.30.0.10", "server": "dhcp-lan", "host-name": "LAN", "mac-address": "AA:00:00:00:00:02"},
                    {"address": "10.2.0.10", "server": "dhcp-ether2", "host-name": "LAN port", "mac-address": "AA:00:00:00:00:06"},
                ],
                "/ip/neighbor": [
                    {"address4": "10.20.0.11", "interface": "vlan20", "identity": "WAN neighbor", "mac-address": "AA:00:00:00:00:03"},
                    {"address4": "10.30.0.10", "interface": "vlan30", "identity": "RouterOS identity", "mac-address": "AA:00:00:00:00:08"},
                    {"address4": "10.30.0.11", "interface": "vlan30", "identity": "LAN neighbor", "mac-address": "AA:00:00:00:00:04"},
                    {"address4": "10.30.0.12", "interface": "vlan30", "identity": "", "mac-address": "AA:00:00:00:00:07"},
                    {"address4": "10.2.0.11", "interface": "vlan40,ether2", "identity": "LAN port", "mac-address": "AA:00:00:00:00:05"},
                ],
            }[path]

    names, macs = read_device_details(Api())

    assert "10.20.0.10" not in macs and "10.20.0.11" not in macs
    assert macs["10.30.0.10"] == "AA:00:00:00:00:02"
    assert names["10.30.0.10"] == "RouterOS identity"
    assert macs["10.30.0.11"] == "AA:00:00:00:00:04"
    assert macs["10.2.0.11"] == "AA:00:00:00:00:05"
    assert names["10.30.0.11"] == "LAN neighbor"
    assert names["10.30.0.12"] == "10.30.0.12"


@pytest.mark.asyncio
async def test_first_tick_records_state_without_counting_history():
    redis = FakeRedis()
    router_id = uuid.uuid4()
    client = uuid.uuid4()
    counters = [{"id": "*1", "client_id": client, "orig": 1000, "repl": 9000}]

    samples = await calculate_connection_deltas(router_id, counters, _at(0), redis)

    assert all(s["rx_delta_bytes"] == 0 and s["tx_delta_bytes"] == 0 for s in samples)
    assert CONN_BYTES_KEY.format(router_id=router_id) in redis.store


@pytest.mark.asyncio
async def test_delta_for_known_connection_and_new_connection():
    redis = FakeRedis()
    router_id = uuid.uuid4()
    client = uuid.uuid4()

    await calculate_connection_deltas(
        router_id, [{"id": "*1", "client_id": client, "orig": 1000, "repl": 9000}], _at(0), redis
    )
    samples = await calculate_connection_deltas(
        router_id,
        [
            {"id": "*1", "client_id": client, "orig": 1500, "repl": 9800},  # +500 / +800
            {"id": "*2", "client_id": client, "orig": 200, "repl": 400},  # nueva: entera
        ],
        _at(5),
        redis,
    )

    assert len(samples) == 1
    assert samples[0]["client_id"] == client
    assert samples[0]["tx_delta_bytes"] == 700
    assert samples[0]["rx_delta_bytes"] == 1200
    # 1200 bytes de descarga en 5 s → 1920 bps
    assert samples[0]["rx_rate"] == int(1200 * 8 / 5)


@pytest.mark.asyncio
async def test_tick_after_a_gap_only_sets_the_base_without_catch_up():
    """Tras un hueco de muestreo, los bytes del intervalo perdido no se suman a un solo tick."""
    redis = FakeRedis()
    router_id = uuid.uuid4()
    client = uuid.uuid4()
    await calculate_connection_deltas(
        router_id, [{"id": "*1", "client_id": client, "orig": 1000, "repl": 9000}], _at(0), redis
    )

    # 110 s sin ticks: el contador creció mucho, pero ese volumen no entra en el primer tick tras el hueco.
    gap = await calculate_connection_deltas(
        router_id, [{"id": "*1", "client_id": client, "orig": 900_000, "repl": 9_000_000}], _at(110), redis
    )
    assert all(s["rx_delta_bytes"] == 0 and s["tx_delta_bytes"] == 0 for s in gap)

    # El siguiente tick normal cuenta solo lo nuevo desde la base fijada tras el hueco.
    after = await calculate_connection_deltas(
        router_id, [{"id": "*1", "client_id": client, "orig": 900_500, "repl": 9_000_800}], _at(120), redis
    )
    assert after[0]["tx_delta_bytes"] == 500 and after[0]["rx_delta_bytes"] == 800


@pytest.mark.asyncio
async def test_counter_reset_counts_current_value():
    redis = FakeRedis()
    router_id = uuid.uuid4()
    client = uuid.uuid4()
    await calculate_connection_deltas(
        router_id, [{"id": "*1", "client_id": client, "orig": 5000, "repl": 5000}], _at(0), redis
    )
    samples = await calculate_connection_deltas(
        router_id, [{"id": "*1", "client_id": client, "orig": 300, "repl": 200}], _at(5), redis
    )

    assert samples[0]["tx_delta_bytes"] == 300
    assert samples[0]["rx_delta_bytes"] == 200


@pytest.mark.asyncio
async def test_closed_connection_is_dropped_from_state():
    redis = FakeRedis()
    router_id = uuid.uuid4()
    client = uuid.uuid4()
    await calculate_connection_deltas(
        router_id,
        [
            {"id": "*1", "client_id": client, "orig": 10, "repl": 10},
            {"id": "*2", "client_id": client, "orig": 10, "repl": 10},
        ],
        _at(0),
        redis,
    )
    await calculate_connection_deltas(
        router_id, [{"id": "*2", "client_id": client, "orig": 20, "repl": 20}], _at(5), redis
    )

    state = json.loads(redis.store[CONN_BYTES_KEY.format(router_id=router_id)])
    assert set(state["conns"]) == {"*2"}


def test_api_mode_passes_compatibility_without_ispsetup_ip():
    # Sin IP de ISPSETUP: la combinación de perfil pasa sin error.
    result = check_compatibility("none_api", "api", "simple_queues")
    assert result["errors"] == []
