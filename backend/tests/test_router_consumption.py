"""Consumo por hora / por día de un router: agrupación de los buckets de rollup en slots."""
import uuid
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

from app.services import traffic_rollups
from app.services.router import stats


def _rows(monkeypatch, rows):
    monkeypatch.setattr(traffic_rollups, "router_split_buckets", lambda db, a, b, rid: rows)


def test_hourly_groups_five_minute_buckets(monkeypatch):
    t0 = datetime(2026, 12, 18, 10, 0, tzinfo=timezone.utc)
    rows = [
        (t0.replace(minute=0), 100, 10),
        (t0.replace(minute=5), 200, 20),
        (t0.replace(hour=11), 50, 5),
    ]
    _rows(monkeypatch, rows)
    out = stats.consumption(None, uuid.uuid4(), t0, t0, "hour", ZoneInfo("UTC"))
    assert out["unit"] == "hour"
    assert [b["timestamp"] for b in out["buckets"]] == [t0, t0.replace(hour=11)]
    assert out["buckets"][0]["interfaces"] == {"total": {"download_bytes": 300, "upload_bytes": 30}}
    assert out["buckets"][1]["interfaces"] == {"total": {"download_bytes": 50, "upload_bytes": 5}}


def test_daily_uses_local_midnight(monkeypatch):
    local = ZoneInfo("America/Guayaquil")  # UTC-5, sin horario de verano
    _rows(monkeypatch, [
        (datetime(2026, 12, 18, 3, 0, tzinfo=timezone.utc), 10, 1),   # 17/dic 22:00 local
        (datetime(2026, 12, 18, 6, 0, tzinfo=timezone.utc), 20, 2),   # 18/dic 01:00 local
    ])
    out = stats.consumption(None, uuid.uuid4(), datetime(2026, 12, 17, tzinfo=timezone.utc),
                            datetime(2026, 12, 19, tzinfo=timezone.utc), "day", local)
    days = [b["timestamp"].astimezone(local).date().isoformat() for b in out["buckets"]]
    assert days == ["2026-12-17", "2026-12-18"]


def test_no_rollup_yields_empty_buckets(monkeypatch):
    _rows(monkeypatch, None)
    out = stats.consumption(None, uuid.uuid4(), datetime(2026, 12, 17, tzinfo=timezone.utc),
                            datetime(2026, 12, 18, tzinfo=timezone.utc), "hour", ZoneInfo("UTC"))
    assert out == {"unit": "hour", "buckets": []}
