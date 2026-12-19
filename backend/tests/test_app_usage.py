"""Uso por app en el worker: destino de la conexión, clasificación y agregado por (cliente, app)."""
import uuid
from datetime import datetime, timedelta, timezone
from unittest.mock import MagicMock

import pytest

from app.models.router import Router
from app.workers.traffic import (
    APP_USAGE_KEY,
    _split_address,
    aggregate_app_usage,
    calculate_connection_deltas,
    read_connection_counters,
    store_app_usage,
)


class FakeRedis:
    def __init__(self):
        self.store: dict[str, str] = {}

    async def get(self, key):
        return self.store.get(key)

    async def setex(self, key, _ttl, value):
        self.store[key] = value
        return True


def _at(seconds: float) -> datetime:
    return datetime(2026, 12, 18, 12, 0, 0, tzinfo=timezone.utc) + timedelta(seconds=seconds)


def _router() -> Router:
    r = Router()
    r.id = uuid.uuid4()
    r.traffic_accounting = "api"
    return r


@pytest.mark.parametrize("value, expected", [
    ("142.250.1.10:443", ("142.250.1.10", 443)),
    ("8.8.8.8", ("8.8.8.8", None)),
    ("[2001:db8::1]:443", ("2001:db8::1", 443)),
    ("2001:db8::1", ("2001:db8::1", None)),
    ("", ("", None)),
])
def test_split_address(value, expected):
    assert _split_address(value) == expected


def test_connections_are_classified_by_dns_name_then_port():
    client = uuid.uuid4()
    router = _router()
    static_map = {(router.id, "10.0.0.5"): client}
    dns_map = {"142.250.1.10": "rr1.googlevideo.com"}
    rows = [
        # Conexión a una IP con nombre en la caché DNS → YouTube
        {".id": "*1", "src-address": "10.0.0.5:51000", "dst-address": "142.250.1.10:443",
         "protocol": "tcp", "orig-bytes": "10", "repl-bytes": "900"},
        # Sin nombre, pero puerto de WireGuard → WireGuard
        {".id": "*2", "src-address": "10.0.0.5:51001", "dst-address": "203.0.113.9:51820",
         "protocol": "udp", "orig-bytes": "5", "repl-bytes": "5"},
        # Sin nombre ni puerto conocido → Desconocido
        {".id": "*3", "src-address": "10.0.0.5:51002", "dst-address": "198.51.100.7:8443",
         "protocol": "tcp", "orig-bytes": "1", "repl-bytes": "1"},
    ]

    counters = read_connection_counters(MagicMock(path=MagicMock(return_value=rows)), router, static_map, None, dns_map)

    by_id = {c["id"]: (c["app"], c["category"]) for c in counters}
    assert by_id == {
        "*1": ("YouTube", "Video"),
        "*2": ("WireGuard", "VPN"),
        "*3": ("Desconocido", "Otros"),
    }


def test_read_counters_without_dns_map_still_classifies_by_port():
    client = uuid.uuid4()
    router = _router()
    rows = [{".id": "*1", "src-address": "10.0.0.5:1", "dst-address": "1.1.1.1:22", "protocol": "tcp",
             "orig-bytes": "1", "repl-bytes": "1"}]
    counters = read_connection_counters(
        MagicMock(path=MagicMock(return_value=rows)), router, {(router.id, "10.0.0.5"): client}, None
    )
    assert counters[0]["app"] == "SSH"


@pytest.mark.asyncio
async def test_aggregate_app_usage_sums_connections_per_client_and_app():
    redis = FakeRedis()
    router_id = uuid.uuid4()
    client = uuid.uuid4()

    def counters(orig1, repl1, orig2, repl2):
        return [
            {"id": "*1", "client_id": client, "orig": orig1, "repl": repl1, "app": "YouTube", "category": "Video"},
            {"id": "*2", "client_id": client, "orig": orig2, "repl": repl2, "app": "YouTube", "category": "Video"},
        ]

    await calculate_connection_deltas(router_id, counters(0, 0, 0, 0), _at(0), redis)
    second = counters(100, 1000, 50, 500)
    await calculate_connection_deltas(router_id, second, _at(5), redis)

    rows = aggregate_app_usage(second)

    assert rows == [{
        "client_id": str(client), "app": "YouTube", "category": "Video",
        "tx_bytes": 150, "rx_bytes": 1500,
    }]


@pytest.mark.asyncio
async def test_first_tick_produces_no_app_usage():
    redis = FakeRedis()
    router_id = uuid.uuid4()
    client = uuid.uuid4()
    counters = [{"id": "*1", "client_id": client, "orig": 999, "repl": 999, "app": "Steam", "category": "Juegos"}]

    await calculate_connection_deltas(router_id, counters, _at(0), redis)

    assert aggregate_app_usage(counters) == [{
        "client_id": str(client), "app": "Steam", "category": "Juegos", "tx_bytes": 0, "rx_bytes": 0,
    }]


@pytest.mark.asyncio
async def test_store_app_usage_writes_last_sample_with_ttl_key():
    redis = FakeRedis()
    router_id = uuid.uuid4()
    rows = [{"client_id": "c", "app": "Netflix", "category": "Video", "tx_bytes": 1, "rx_bytes": 2}]

    await store_app_usage(redis, router_id, rows, _at(0))

    import json
    stored = json.loads(redis.store[APP_USAGE_KEY.format(router_id=router_id)])
    assert stored["apps"] == rows
