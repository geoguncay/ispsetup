"""Estadísticas del cliente: periodo, disponibilidad, cortes, radio, uso, pagos, soporte y salud."""
import uuid
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.database import Base
from app.models.client_status_history import ClientOutage, ClientStatusRollup, ClientStatusSample
from app.models.equipment_snmp import EquipmentSnmpSample
from app.models.invoice import Invoice
from app.models.payment import ClientPayment
from app.models.suspension_log import SuspensionLog
from app.models.ticket import ClientTicket
from app.models.traffic_rollup import RES_1D, RES_1H, TrafficClientRollup
from app.models.traffic_sample import TrafficSample
from app.services import client_stats as cs
from app.services.traffic_rollups import set_watermark

NOW = datetime(2026, 12, 20, 12, 0, tzinfo=timezone.utc)
CID = uuid.UUID(int=10)
ROUTER = uuid.UUID(int=1)


@pytest.fixture
def db():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    session = sessionmaker(bind=engine)()
    yield session
    session.close()


def _client(**kw):
    return SimpleNamespace(id=CID, billing_start=None, created_at=NOW - timedelta(days=400), **kw)


def test_resolve_period():
    p = cs.resolve_period("7d", None, None, NOW)
    assert (p.start, p.end, p.resolution) == (NOW - timedelta(days=7), NOW, RES_1H)
    assert cs.resolve_period("30d", None, None, NOW).resolution == RES_1D
    assert cs.resolve_period("30d", None, None, NOW).previous().end == NOW - timedelta(days=30)
    custom = cs.resolve_period("custom", datetime(2026, 12, 1), NOW + timedelta(days=5), NOW)
    assert custom.start.tzinfo is not None and custom.end == NOW  # no se extiende al futuro
    for args in (("1y", None, None), ("custom", None, NOW), ("custom", NOW, NOW - timedelta(hours=1)),
                 ("custom", NOW - timedelta(days=400), NOW)):
        with pytest.raises(ValueError):
            cs.resolve_period(*args, NOW)


def test_weighted_percentile():
    assert cs.weighted_percentile([], 95) is None
    assert cs.weighted_percentile([(10.0, 90), (100.0, 10)], 95) == 100.0
    assert cs.weighted_percentile([(10.0, 99), (100.0, 1)], 95) == 10.0


def test_presence_merges_rollups_with_raw_tail_and_compares_previous(db):
    period = cs.resolve_period("7d", None, None, NOW)
    wm = NOW - timedelta(hours=1)  # 11:00: horas anteriores resumidas, el resto en crudo
    set_watermark(db, "presence_1h", wm)
    db.add(ClientStatusRollup(resolution=RES_1H, bucket=wm - timedelta(hours=1), client_id=CID,
                              rounds_online=54, rounds_offline=6, ping_count=10, latency_sum=100.0,
                              latency_max=30.0, latency_p95=25.0, loss_count=10, loss_sum=20,
                              jitter_count=10, jitter_sum=15.0))
    for minute in range(30):  # 11:00–11:29 en crudo: todo en línea, un ping
        db.add(ClientStatusSample(client_id=CID, timestamp=wm + timedelta(minutes=minute), state="online",
                                  latency_ms=4.0 if minute == 0 else None, packet_loss=0 if minute == 0 else None))
    # Periodo anterior (resumen diario): 50 % de disponibilidad.
    db.add(ClientStatusRollup(resolution=RES_1D, bucket=datetime(2026, 12, 10, tzinfo=timezone.utc), client_id=CID,
                              rounds_online=10, rounds_offline=10))
    set_watermark(db, "presence_1d", datetime(2026, 12, 20, tzinfo=timezone.utc))
    db.commit()

    availability, quality = cs.presence_stats(db, CID, period, NOW)
    assert availability["rounds"] == {"online": 84, "offline": 6, "suspended": 0, "unknown": 0}
    assert availability["availability_pct"] == pytest.approx(93.33)
    assert availability["previous_availability_pct"] == 50.0
    assert len(availability["series"]) == 2
    assert quality["latency_avg_ms"] == pytest.approx(104 / 11, abs=0.01)
    assert quality["latency_p95_ms"] == 25.0 and quality["latency_max_ms"] == 30.0
    assert quality["packet_loss_avg_pct"] == pytest.approx(20 / 11, abs=0.01)


def test_no_presence_data_gives_none_not_zero(db):
    availability, quality = cs.presence_stats(db, CID, cs.resolve_period("30d", None, None, NOW), NOW)
    assert availability["availability_pct"] is None and availability["coverage_pct"] is None
    assert quality["latency_avg_ms"] is None and availability["outages"]["count"] == 0


def test_outages_are_clipped_to_period(db):
    period = cs.Period(NOW - timedelta(days=1), NOW)
    db.add_all([
        # Empezó antes del periodo: cuenta solo la parte dentro.
        ClientOutage(client_id=CID, router_id=ROUTER, started_at=period.start - timedelta(hours=1),
                     ended_at=period.start + timedelta(hours=1), duration_seconds=7200, end_reason="online"),
        ClientOutage(client_id=CID, router_id=ROUTER, started_at=NOW - timedelta(hours=5),
                     ended_at=NOW - timedelta(hours=4, minutes=50), duration_seconds=600, end_reason="online"),
        ClientOutage(client_id=CID, router_id=ROUTER, started_at=NOW - timedelta(minutes=30)),  # en curso
        ClientOutage(client_id=CID, router_id=ROUTER, started_at=period.start - timedelta(days=3),
                     ended_at=period.start - timedelta(days=2)),  # fuera del periodo
    ])
    db.commit()
    out = cs.outages_in(db, CID, period, NOW)
    assert out["count"] == 3
    assert out["downtime_seconds"] == 3600 + 600 + 1800
    assert out["longest_seconds"] == 7200 and out["mttr_seconds"] == 3900
    assert out["ongoing"]["duration_seconds"] == 1800 and out["items"][0]["ongoing"]


def test_radio_stats_per_device(db):
    period = cs.Period(NOW - timedelta(days=1), NOW)
    for i, sig in enumerate([-60.0, -70.0, -80.0, None]):
        db.add(EquipmentSnmpSample(client_id=CID, ip="10.1.1.2", timestamp=NOW - timedelta(minutes=10 * (i + 1)),
                                   signal_dbm=sig, noise_dbm=-95.0, ccq=90.0))
    db.commit()
    dev = cs.radio_stats(db, CID, period)["devices"][0]
    assert dev["samples"] == 4 and dev["signal_avg_dbm"] == -70.0 and dev["signal_min_dbm"] == -80.0
    assert dev["snr_avg_db"] == 25.0 and dev["ccq_avg_pct"] == 90.0
    assert dev["weak_signal_pct"] == pytest.approx(33.33)


def test_usage_from_raw_heatmap_in_local_time_and_saturation(db):
    period = cs.Period(NOW - timedelta(days=1), NOW)
    # Sin rollups: se agrupa el crudo. 10:00 UTC = 05:00 en Guayaquil (domingo 20/12 → weekday 6).
    db.add(TrafficSample(router_id=ROUTER, client_id=CID, timestamp=NOW - timedelta(hours=2),
                         rx_bytes=0, tx_bytes=0, rx_delta_bytes=1000, tx_delta_bytes=100, rx_rate=0, tx_rate=0))
    for h, peak in ((3, 9_500_000), (4, 2_000_000)):
        db.add(TrafficClientRollup(resolution=RES_1H, bucket=NOW - timedelta(hours=h), client_id=CID,
                                   rx_rate_max=peak, rx_rate_sum=peak * 6, samples=12))
    db.commit()
    plan = SimpleNamespace(speed_down_kbps=0, speed_down_mbps=10)
    usage = cs.usage_stats(db, CID, period, plan, ZoneInfo("America/Guayaquil"))
    assert (usage["download_bytes"], usage["upload_bytes"]) == (1000, 100)
    assert usage["heatmap"][6][5] == 1100 and sum(map(sum, usage["heatmap"])) == 1100
    assert usage["plan_download_bps"] == 10_000_000
    assert usage["saturated_hours"] == 1 and usage["peak_download_bps"] == 9_500_000
    assert cs.usage_stats(db, CID, period, None, ZoneInfo("UTC"))["saturated_hours"] is None


def test_billing_punctuality_debt_and_lifetime(db):
    period = cs.Period(NOW - timedelta(days=90), NOW)
    due1, due2 = NOW - timedelta(days=60), NOW - timedelta(days=30)
    on_time = Invoice(client_id=CID, period="10/2026", amount=20, issue_date=due1 - timedelta(days=5),
                      due_date=due1, status="paid")
    late = Invoice(client_id=CID, period="11/2026", amount=20, issue_date=due2 - timedelta(days=5),
                   due_date=due2, status="paid")
    overdue = Invoice(client_id=CID, period="12/2026", amount=25, issue_date=NOW - timedelta(days=10),
                      due_date=NOW - timedelta(days=2), status="overdue")
    old = Invoice(client_id=CID, period="01/2026", amount=99, issue_date=NOW - timedelta(days=300),
                  due_date=NOW - timedelta(days=295), status="paid")
    db.add_all([on_time, late, overdue, old])
    db.flush()
    db.add_all([
        ClientPayment(client_id=CID, invoice_id=on_time.id, amount=20, payment_date=due1 + timedelta(hours=10),
                      method="cash", status="completed"),
        ClientPayment(client_id=CID, invoice_id=late.id, amount=20, payment_date=due2 + timedelta(days=5),
                      method="transfer", status="completed"),
        ClientPayment(client_id=CID, invoice_id=old.id, amount=99, payment_date=NOW - timedelta(days=296),
                      method="cash", status="completed"),
        ClientPayment(client_id=CID, amount=5, payment_date=NOW - timedelta(days=1), method="cash", status="failed"),
    ])
    db.commit()
    b = cs.billing_stats(db, _client(), period, NOW)
    assert b["invoices_issued"] == 3 and b["invoiced_amount"] == 65.0
    assert b["on_time_pct"] == 50.0 and b["invoices_measured"] == 2 and b["avg_days_late"] == 4.0
    assert b["overdue_debt"] == 25.0 and b["overdue_invoices"] == 1
    assert b["paid_amount"] == 40.0 and b["lifetime_paid"] == 139.0
    assert b["preferred_method"] == "cash" and b["months_as_client"] == 13


def test_support_tickets_and_suspensions(db):
    period = cs.Period(NOW - timedelta(days=30), NOW)
    db.add_all([
        ClientTicket(client_id=CID, title="Lento", description="x", priority="high", status="resolved",
                     created_at=NOW - timedelta(days=5), updated_at=NOW - timedelta(days=4)),
        ClientTicket(client_id=CID, title="Sin señal", description="x", priority="medium", status="open",
                     created_at=NOW - timedelta(days=1), updated_at=NOW - timedelta(days=1)),
        ClientTicket(client_id=CID, title="Viejo", description="x", priority="low", status="closed",
                     created_at=NOW - timedelta(days=90), updated_at=NOW - timedelta(days=89)),
        SuspensionLog(client_id=CID, reason="Mora", suspended_at=NOW - timedelta(days=10),
                      reactivated_at=NOW - timedelta(days=8)),
    ])
    db.commit()
    s = cs.support_stats(db, CID, period, NOW)
    assert s["tickets"] == 2 and s["open_tickets"] == 1 and s["avg_resolution_hours"] == 24.0
    assert s["tickets_by_priority"] == {"high": 1, "medium": 1}
    assert s["suspensions"] == 1 and s["suspended_seconds"] == 2 * 86400


def test_health_score_renormalizes_missing_components():
    availability = {"availability_pct": 99.5}
    quality = {"latency_p95_ms": 20.0, "packet_loss_avg_pct": 0.0}
    radio = {"devices": []}
    billing = {"on_time_pct": None, "overdue_debt": 0}
    support = {"tickets": 0}
    h = cs.health_score(availability, quality, radio, billing, support)
    assert h["score"] == 100.0 and h["level"] == "good" and set(h["missing"]) == {"radio", "billing"}

    # Solo soporte (sin datos de red): el nivel es "unknown" aunque el puntaje sea 100.
    h = cs.health_score({"availability_pct": None}, {"latency_p95_ms": None}, radio, billing, support)
    assert h["score"] == 100.0 and h["level"] == "unknown"

    h = cs.health_score({"availability_pct": 90.0}, {"latency_p95_ms": None}, radio,
                        {"on_time_pct": 50.0, "overdue_debt": 10.0}, {"tickets": 1})
    # disponibilidad 0 (×30), pagos 20 (×20), soporte 80 (×10) → 1200 / 60
    assert h["score"] == 20.0 and h["level"] == "poor"
    assert h["components"]["billing"]["score"] == 20.0


def test_client_stats_assembles_all_blocks(db):
    out = cs.client_stats(db, _client(), cs.resolve_period("30d", None, None, NOW), NOW)
    assert set(out) >= {"availability", "quality", "radio", "usage", "billing", "support", "health", "period"}
    assert out["plan"] is None and out["period"]["resolution_seconds"] == RES_1D
    assert out["health"]["components"]["support"]["score"] == 100.0
