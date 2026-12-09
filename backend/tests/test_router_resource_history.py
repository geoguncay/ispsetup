import uuid
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.database import Base
from app.models.router_resource_sample import RETENTION_DAYS, RouterResourceSample
from app.services.router import resources

NOW = datetime(2026, 12, 10, 12, 0, tzinfo=timezone.utc)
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
