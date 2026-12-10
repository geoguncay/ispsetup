"""Comparación del cliente con su router y su plan, mes local y exportación."""
import uuid
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.database import Base
from app.models.client_status_history import ClientStatusRollup, ClientStatusSample
from app.models.equipment_snmp import EquipmentSnmpSample
from app.models.traffic_rollup import RES_1H
from app.schemas.client_health import ClientHealthConfig
from app.services import client_compare as cc
from app.services import client_stats as cs
from app.services import client_stats_export as ex
from app.services.traffic_rollups import set_watermark

NOW = datetime(2026, 12, 20, 12, 0, tzinfo=timezone.utc)
A, B, C = (uuid.UUID(int=i) for i in (1, 2, 3))


@pytest.fixture
def db():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    session = sessionmaker(bind=engine)()
    yield session
    session.close()


def test_month_bounds_local():
    start, end = cs.month_bounds("2026-11", ZoneInfo("America/Guayaquil"))
    assert start == datetime(2026, 11, 1, 5, tzinfo=timezone.utc) and end == datetime(2026, 12, 1, 5, tzinfo=timezone.utc)
    assert cs.month_bounds("2026-12", ZoneInfo("UTC"))[1] == datetime(2027, 1, 1, tzinfo=timezone.utc)
    for bad in ("2026-13", "noviembre", ""):
        with pytest.raises(ValueError):
            cs.month_bounds(bad, ZoneInfo("UTC"))


def test_client_metrics_rollups_plus_raw_tail(db):
    wm = NOW - timedelta(hours=1)
    set_watermark(db, "presence_1h", wm)
    # A: 1 h resumida (50 en línea, 10 caído) + 10 min crudos en línea con ping.
    db.add(ClientStatusRollup(resolution=RES_1H, bucket=wm - timedelta(hours=1), client_id=A, rounds_online=50,
                              rounds_offline=10, ping_count=10, latency_sum=100.0, loss_count=10, loss_sum=0))
    for m in range(10):
        db.add(ClientStatusSample(client_id=A, timestamp=wm + timedelta(minutes=m), state="online",
                                  latency_ms=20.0, packet_loss=0))
    # Ping a un cliente caído: no cuenta para la calidad (como en los resúmenes).
    db.add(ClientStatusSample(client_id=A, timestamp=wm + timedelta(minutes=10), state="offline",
                              latency_ms=None, packet_loss=100))
    db.add(EquipmentSnmpSample(client_id=B, ip="10.0.0.2", timestamp=NOW - timedelta(hours=2), signal_dbm=-70.0))
    db.commit()

    m = cc.client_metrics(db, [A, B, C], cs.resolve_period("7d", None, None, NOW))
    assert m[A]["availability_pct"] == pytest.approx(60 * 100 / 71, abs=0.01)
    assert m[A]["latency_avg_ms"] == pytest.approx((100 + 200) / 20)
    assert m[A]["packet_loss_avg_pct"] == 0
    assert m[B] == {"availability_pct": None, "latency_avg_ms": None, "packet_loss_avg_pct": None,
                    "signal_avg_dbm": -70.0, "health_score": None}
    assert C not in m  # sin ningún dato


def test_group_summary_and_findings():
    metrics = {
        A: {"availability_pct": 90.0, "latency_avg_ms": 80.0, "packet_loss_avg_pct": 8.0, "signal_avg_dbm": -80.0,
            "health_score": 50.0},
        B: {"availability_pct": 99.9, "latency_avg_ms": 10.0, "packet_loss_avg_pct": 0.0, "signal_avg_dbm": -62.0,
            "health_score": 95.0},
        C: {"availability_pct": 99.5, "latency_avg_ms": 12.0, "packet_loss_avg_pct": 1.0, "signal_avg_dbm": -66.0,
            "health_score": None},
    }
    summary = cc._group_summary(metrics, [B, C], metrics[A])
    assert summary["availability_pct"] == {"median": 99.7, "clients": 2, "pct_peers_better": 100}
    assert summary["health_score"]["clients"] == 1

    router = {"name": "R1", "metrics": summary}
    found = {f["metric"]: f for f in cc.findings(metrics[A], router, ClientHealthConfig())}
    assert {f["scope"] for f in found.values()} == {"client"}
    assert set(found) == {"availability_pct", "latency_avg_ms", "packet_loss_avg_pct", "signal_avg_dbm"}
    assert "enlace del cliente" in found["availability_pct"]["message"]

    # Todo el router caído: el problema es del nodo.
    bad = {k: {**v, "availability_pct": 80.0} for k, v in metrics.items()}
    router = {"name": "R1", "metrics": cc._group_summary(bad, [B, C], bad[A])}
    found = {f["metric"]: f for f in cc.findings(bad[A], router, ClientHealthConfig())}
    assert found["availability_pct"]["scope"] == "node" and "nodo" in found["availability_pct"]["message"]
    assert cc.findings(metrics[A], None, ClientHealthConfig()) == []


def test_export_helpers():
    assert ex._duration(59) == "0 min" and ex._duration(3 * 3600 + 120) == "3 h 2 min"
    assert ex._duration(3 * 86400) == "3 d"
    assert ex._num(1234.5, 1, "ms") == "1.234,5 ms" and ex._bytes(4_560_000_000) == "4,56 GB"
    assert ex.group_label("plan", {"name": "Plan Hogar"}) == "Plan Hogar"
    assert ex.group_label("plan", {"name": "Hogar"}) == "Plan Hogar"
    assert ex.group_label("router", None) == "Router"
    tz = ZoneInfo("America/Guayaquil")
    stats = {"availability": {"series": [
        {"bucket": datetime(2026, 12, 1, 4, tzinfo=timezone.utc), "online": 60, "offline": 0, "suspended": 0,
         "unknown": 0},  # 30/11 local
        {"bucket": datetime(2026, 12, 1, 6, tzinfo=timezone.utc), "online": 30, "offline": 30, "suspended": 0,
         "unknown": 0},
    ]}}
    unit, rows = ex.availability_table(stats, tz, 7)
    assert unit == "Día" and [r[0] for r in rows] == ["30/11/2026", "01/12/2026"] and rows[1][1] == "50,00 %"
    assert ex.availability_table(stats, tz, 365)[0] == "Mes"
