"""
Estadísticas de interfaces de balanceadores: resumen por hora, retención y reporte.
"""
import uuid
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.database import Base
from app.models.load_balancer import LoadBalancer
from app.models.load_balancer_interface_hourly import LoadBalancerInterfaceHourly as Hourly
from app.models.load_balancer_interface_sample import LoadBalancerInterfaceSample as Sample
from app.models.load_balancer_port_event import LoadBalancerPortEvent
from app.services.load_balancer.stats import (
    StatsRangeError,
    build_stats,
    purge_old_data,
    rollup_load_balancer,
)

NOW = datetime(2026, 11, 30, 12, 30, tzinfo=timezone.utc)


@pytest.fixture
def db():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    session = sessionmaker(bind=engine)()
    yield session
    session.close()
    Base.metadata.drop_all(engine)


@pytest.fixture
def lb(db):
    device = LoadBalancer(
        name="LB", ip="10.0.0.1", api_username="admin", password_enc="x", algorithm="pcc",
        wan_links=[
            {"interface": "ether1", "name": "Fibra", "weight": 3, "priority": 1},
            {"interface": "ether2", "name": "Radio", "weight": 1, "priority": 2},
        ],
        lan_links=[{"interface": "bridge-lan"}],
        network_config={"lan": {"interfaces": ["ether3"]}},
    )
    db.add(device)
    db.commit()
    return device


def _samples(db, lb, interface, start, count, rx_step=0, tx_step=0, rate=(0, 0), running=True, first=(1000, 1000)):
    rx, tx = first
    for i in range(count):
        db.add(Sample(
            id=uuid.uuid4(), load_balancer_id=lb.id, interface_name=interface, running=running,
            disabled=False, rx_bytes=rx + rx_step * i, tx_bytes=tx + tx_step * i,
            rx_rate=rate[0], tx_rate=rate[1], timestamp=start + timedelta(seconds=5 * i),
        ))
    db.commit()


def _by_name(report):
    return {item["name"]: item for item in report["interfaces"]}


def test_report_covers_only_configured_interfaces_and_orients_lan(db, lb):
    start = NOW - timedelta(minutes=10)
    for name in ("ether1", "ether2", "ether3", "bridge-lan", "ether9"):
        _samples(db, lb, name, start, 10, rx_step=100, tx_step=10, rate=(800, 80))

    report = build_stats(db, lb, "1h", NOW)
    items = _by_name(report)

    assert {n: i["role"] for n, i in items.items()} == {
        "ether1": "wan", "ether2": "wan", "ether3": "lan", "bridge-lan": "bridge",
    }
    assert (items["ether1"]["download_bytes"], items["ether1"]["upload_bytes"]) == (900, 90)
    # En LAN lo que el puerto envía es la descarga de los clientes.
    assert (items["bridge-lan"]["download_bytes"], items["bridge-lan"]["upload_bytes"]) == (90, 900)
    assert items["ether1"]["download_peak_bps"] == 800
    # WAN y LAN por separado; el bridge no se suma con sus puertos.
    assert report["totals"] == {
        "wan": {"download_bytes": 1800, "upload_bytes": 180},
        "lan": {"download_bytes": 90, "upload_bytes": 900},
    }


def test_counter_reset_and_long_gaps_are_not_consumption(db, lb):
    start = NOW - timedelta(minutes=30)
    _samples(db, lb, "ether1", start, 3, rx_step=100)                       # +200
    _samples(db, lb, "ether1", start + timedelta(seconds=15), 2, rx_step=50, first=(0, 0))   # reinicio: +50
    _samples(db, lb, "ether1", start + timedelta(minutes=20), 1, first=(10**9, 0))           # hueco: no cuenta

    assert _by_name(build_stats(db, lb, "1h", NOW))["ether1"]["download_bytes"] == 250


def test_availability_outages_wan_share_and_missing_data(db, lb):
    start = NOW - timedelta(minutes=10)
    _samples(db, lb, "ether1", start, 6, rx_step=300)
    _samples(db, lb, "ether1", start + timedelta(seconds=30), 2, first=(2500, 1000), running=False)
    _samples(db, lb, "ether2", start, 6, rx_step=100)
    db.add(LoadBalancerPortEvent(
        id=uuid.uuid4(), load_balancer_id=lb.id, interface_name="ether1",
        event_type="link_down", created_at=NOW - timedelta(minutes=9),
    ))
    db.commit()

    report = build_stats(db, lb, "1h", NOW)
    items = _by_name(report)
    assert items["ether1"]["availability_pct"] == 75.0
    assert (items["ether1"]["down_seconds"], items["ether1"]["outages"]) == (10, 1)
    # Sin muestras no es "caído" ni cero tráfico: no hay dato.
    assert items["ether3"]["availability_pct"] is None
    assert items["ether3"]["series"] == []
    share = {s["interface"]: s for s in report["wan_share"]}
    assert (share["ether1"]["configured_pct"], share["ether1"]["actual_pct"]) == (75.0, 75.0)
    assert share["ether2"]["actual_pct"] == 25.0


def test_rollup_is_repeatable_and_survives_the_purge(db, lb):
    old = NOW - timedelta(days=10)
    _samples(db, lb, "ether1", old.replace(minute=0), 100, rx_step=10, rate=(500, 0))
    recent = NOW - timedelta(minutes=20)
    _samples(db, lb, "ether1", recent, 50, rx_step=20, rate=(900, 0))

    rollup_load_balancer(db, lb.id, NOW)
    purge_old_data(db, lb.id, NOW)
    rollup_load_balancer(db, lb.id, NOW)
    rollup_load_balancer(db, lb.id, NOW + timedelta(minutes=5))

    rows = db.query(Hourly).order_by(Hourly.hour).all()
    assert [(r.samples, r.rx_bytes, r.rx_rate_max) for r in rows] == [(100, 990, 500), (50, 980, 900)]
    assert db.query(Sample).count() == 50  # el detalle de hace 10 días ya no está

    report = build_stats(db, lb, "30d", NOW)
    assert report["source"] == "hourly"
    assert _by_name(report)["ether1"]["download_bytes"] == 1970
    assert report["consumption"]["unit"] == "day"
    buckets = report["consumption"]["buckets"]
    # Un tramo por día del periodo; solo los días con muestras traen datos.
    assert len(buckets) in (31, 32)
    assert sum(1 for b in buckets if b["interfaces"]) == 2


def test_device_back_after_long_absence_keeps_old_summaries(db, lb):
    old = (NOW - timedelta(days=20)).replace(minute=0)
    _samples(db, lb, "ether1", old, 10, rx_step=10)
    rollup_load_balancer(db, lb.id, NOW - timedelta(days=19))
    purge_old_data(db, lb.id, NOW - timedelta(days=1))

    _samples(db, lb, "ether1", NOW - timedelta(minutes=5), 10, rx_step=10)
    rollup_load_balancer(db, lb.id, NOW)

    assert [r.samples for r in db.query(Hourly).order_by(Hourly.hour).all()] == [10, 10]


def test_outage_list_pairs_down_and_recovery(db, lb):
    def event(kind, minutes_ago, duration=None, interface="ether1"):
        db.add(LoadBalancerPortEvent(
            id=uuid.uuid4(), load_balancer_id=lb.id, interface_name=interface, event_type=kind,
            duration_seconds=duration, created_at=NOW - timedelta(minutes=minutes_ago),
        ))

    event("link_up", 50, duration=900, interface="ether2")  # empezó antes del periodo
    event("link_down", 40)
    event("link_up", 35, duration=300)
    event("link_down", 5)                                    # sin recuperación registrada
    event("link_down", 5, interface="ether9")                # no configurada
    db.commit()

    outages = build_stats(db, lb, "1h", NOW)["outages"]

    assert [(o["interface"], o["duration_seconds"], o["ended_at"] is None) for o in outages] == [
        ("ether1", None, True), ("ether1", 300, False), ("ether2", 900, False),
    ]
    assert outages[2]["started_at"] == NOW - timedelta(minutes=65)


@pytest.mark.parametrize("start,end", [(None, None), (NOW, NOW - timedelta(hours=1)), (NOW - timedelta(days=400), NOW)])
def test_invalid_custom_ranges(db, lb, start, end):
    with pytest.raises(StatsRangeError):
        build_stats(db, lb, "custom", NOW, start, end)
