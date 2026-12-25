import uuid
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.database import Base
from app.models.router_resource_sample import RETENTION_DAYS, RouterResourceSample
from app.services.router import resources

NOW = datetime(2026, 12, 10, 12, 0, tzinfo=UTC)
ROUTER_ID = uuid.UUID(int=1)


@pytest.fixture
def db():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    session = sessionmaker(bind=engine)()
    yield session
    session.close()


class FakeApi:
    """Responde a cada ruta con lo que se le indique; una ruta con Exception falla como en RouterOS."""

    def __init__(self, answers):
        self.answers = answers

    def __call__(self, path):
        answer = self.answers[path]
        if isinstance(answer, Exception):
            raise answer
        return iter(answer)


RESOURCE = [{"cpu-load": "7", "free-memory": "250", "total-memory": "1000", "free-hdd-space": "400", "total-hdd-space": "1000"}]


def test_read_sample_collects_resources_temperature_and_client_load():
    api = FakeApi({
        "/system/resource/print": RESOURCE,
        "/system/health/print": [{"name": "voltage", "value": "12.1"}, {"name": "cpu-temperature", "value": "44"}],
        "/ppp/active/print": [{}, {}, {}],
        "/ip/dhcp-server/lease/print": [{"status": "bound"}, {"status": "waiting"}, {"status": "bound"}],
    })

    sample = resources.read_sample(api)

    assert sample == {"cpu_load": 7, "free_memory": 250, "total_memory": 1000, "free_disk": 400, "total_disk": 1000,
                      "temperature": 44.0, "pppoe_sessions": 3, "dhcp_leases": 2}


def test_read_sample_tolerates_devices_without_sensors_or_services():
    api = FakeApi({
        "/system/resource/print": RESOURCE,
        "/system/health/print": RuntimeError("no such command"),
        "/ppp/active/print": RuntimeError("no such command"),
        "/ip/dhcp-server/lease/print": RuntimeError("no such command"),
    })

    sample = resources.read_sample(api)

    assert sample["cpu_load"] == 7
    assert sample["temperature"] is None and sample["pppoe_sessions"] is None and sample["dhcp_leases"] is None


def _add(db, minutes_ago, cpu, free_memory=500, temperature=40.0, ppp=2, router=ROUTER_ID):
    db.add(RouterResourceSample(router_id=router, timestamp=NOW - timedelta(minutes=minutes_ago), cpu_load=cpu,
                                free_memory=free_memory, total_memory=1000, free_disk=300, total_disk=1000,
                                temperature=temperature, pppoe_sessions=ppp, dhcp_leases=5))
    db.commit()


def test_read_resources_groups_the_series_and_summarizes(db):
    for minutes_ago, cpu in ((1, 10), (2, 30), (3, 20), (400, 80)):
        _add(db, minutes_ago, cpu, temperature=40 + cpu / 10)
    _add(db, 5, 99, router=uuid.UUID(int=2))       # de otro router: no cuenta

    result = resources.read_resources(db, ROUTER_ID, "24h", NOW)

    assert result["current"]["cpu_load"] == 10 and result["current"]["memory_pct"] == 50.0
    assert result["current"]["disk_pct"] == 70.0
    assert result["summary"]["cpu_peak"] == 80 and result["summary"]["temperature_peak"] == 48.0
    assert sum(1 for _ in result["series"]) == 2          # dos cubetas de 5 min con datos
    last = result["series"][-1]
    assert last["cpu_avg"] == 20.0 and last["cpu_max"] == 30 and last["memory_pct"] == 50.0


def test_read_resources_without_samples_is_empty(db):
    result = resources.read_resources(db, ROUTER_ID, "7d", NOW)

    assert result["current"] is None and result["series"] == [] and result["summary"]["cpu_avg"] is None


def test_purge_removes_only_samples_older_than_the_retention(db):
    _add(db, 5, 10)
    _add(db, (RETENTION_DAYS + 1) * 24 * 60, 10)

    assert resources.purge_old(db, NOW) == 1
    assert db.query(RouterResourceSample).count() == 1


def test_read_lb_resources_groups_and_purges(db):
    from app.models.load_balancer_resource_sample import LoadBalancerResourceSample

    lb_id = uuid.UUID(int=10)
    for minutes_ago, cpu in ((1, 15), (2, 25), ((RETENTION_DAYS + 1) * 24 * 60, 50)):
        db.add(LoadBalancerResourceSample(
            load_balancer_id=lb_id, timestamp=NOW - timedelta(minutes=minutes_ago),
            cpu_load=cpu, free_memory=400, total_memory=1000, free_disk=200, total_disk=1000,
            temperature=42.0, pppoe_sessions=0, dhcp_leases=8,
        ))
    db.commit()

    result = resources.read_lb_resources(db, lb_id, "1h", NOW)
    assert result["current"]["cpu_load"] == 15
    assert result["current"]["memory_pct"] == 60.0
    assert result["current"]["dhcp_leases"] == 8
    assert len(result["series"]) == 2
    assert resources.purge_old(db, NOW) == 1
    assert db.query(LoadBalancerResourceSample).count() == 2


def test_measure_ping_and_latency_bars(db):
    class PingApi:
        def __call__(self, path, **_kwargs):
            assert path == "/ping"
            return iter([
                {"time": "16ms"},
                {"time": "20ms"},
                {"time": "18ms", "packet-loss": "0", "avg-rtt": "18ms"},
            ])

    ms, loss, jit = resources.measure_ping(PingApi(), "1.1.1.1")
    assert ms == 18.0 and loss == 0
    # jitter = media de |RTT(i) - RTT(i-1)| = (|20-16| + |18-20|) / 2
    assert jit == 3.0

    for minutes_ago, lat in ((1, 18.0), (2, 16.0), (5, 52.0)):
        db.add(RouterResourceSample(
            router_id=ROUTER_ID, timestamp=NOW - timedelta(minutes=minutes_ago),
            cpu_load=10, latency_ms=lat, packet_loss=0,
        ))
    db.commit()

    rep = resources.read_resources(db, ROUTER_ID, "1h", NOW, target="1.1.1.1")["latency"]
    assert rep["target"] == "1.1.1.1"
    assert rep["current_ms"] == 18.0
    assert rep["min_ms"] == 16.0
    assert rep["max_ms"] == 52.0
    assert rep["loss_pct"] == 0
    assert len(rep["bars"]) >= 60


def test_latency_isolates_samples_by_form_ping_target(db):
    from types import SimpleNamespace

    # resolve_ping_target usa exclusivamente el Ping Target del formulario (o 1.1.1.1 si está vacío)
    dev_custom = SimpleNamespace(ping_target=" 8.8.8.8 ", alert_config={"internet_check_targets": ["9.9.9.9"]})
    dev_default = SimpleNamespace(ping_target="", alert_config={"internet_check_targets": ["9.9.9.9"]})
    assert resources.resolve_ping_target(dev_custom) == "8.8.8.8"
    assert resources.resolve_ping_target(dev_default) == "1.1.1.1"

    db.add(RouterResourceSample(
        router_id=ROUTER_ID, timestamp=NOW - timedelta(minutes=3),
        cpu_load=10, latency_ms=15.0, packet_loss=0, ping_target="1.1.1.1",
    ))
    db.add(RouterResourceSample(
        router_id=ROUTER_ID, timestamp=NOW - timedelta(minutes=1),
        cpu_load=12, latency_ms=48.5, packet_loss=0, ping_target="8.8.8.8",
    ))
    db.commit()

    rep_8888 = resources.read_resources(db, ROUTER_ID, "1h", NOW, target="8.8.8.8")["latency"]
    assert rep_8888["target"] == "8.8.8.8"
    assert rep_8888["current_ms"] == 48.5
    assert rep_8888["min_ms"] == 48.5

    rep_unmeasured = resources.read_resources(db, ROUTER_ID, "1h", NOW, target="9.9.9.9")["latency"]
    assert rep_unmeasured["target"] == "9.9.9.9"
    assert rep_unmeasured["current_ms"] is None
    assert all(b["ms"] is None for b in rep_unmeasured["bars"])
