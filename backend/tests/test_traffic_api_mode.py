"""Modo de registro de tráfico 'api': conexiones del firewall → bytes por cliente."""
import json
import uuid
from datetime import datetime, timedelta, timezone
from unittest.mock import MagicMock

import pytest

from app.models.router import Router
from app.services.router.operation_profiles import check_compatibility
from app.workers.traffic import (
    CONN_BYTES_KEY,
    calculate_connection_deltas,
    read_connection_counters,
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
    return datetime(2026, 12, 18, 12, 0, 0, tzinfo=timezone.utc) + timedelta(seconds=seconds)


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
