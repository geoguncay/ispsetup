from datetime import UTC, datetime, timedelta

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.database import Base
from app.models.alert import AlertEvent
from app.api.alerts_api import alerts_timeline


def _session():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(bind=engine)
    return sessionmaker(bind=engine)()


def _event(db, started_at, severity):
    db.add(AlertEvent(
        alert_type="router_down", severity=severity, entity_type="Router", entity_id="r1",
        entity_name="R1", dedup_key=f"k:{started_at.isoformat()}:{severity}", title="t",
        started_at=started_at, last_seen_at=started_at,
    ))


def test_timeline_counts_events_per_bucket_and_severity():
    db = _session()
    now = datetime.now(UTC)
    _event(db, now - timedelta(hours=1), "critical")
    _event(db, now - timedelta(hours=1, minutes=5), "warning")
    _event(db, now - timedelta(hours=23), "info")
    _event(db, now - timedelta(hours=30), "critical")  # fuera de la ventana
    db.commit()

    timeline = alerts_timeline(db=db, _=None, hours=24, buckets=24)
    assert len(timeline.buckets) == 24
    assert sum(b.total for b in timeline.buckets) == 3
    assert sum(b.critical for b in timeline.buckets) == 1
    assert sum(b.warning for b in timeline.buckets) == 1
    assert sum(b.info for b in timeline.buckets) == 1
    last = timeline.buckets[-1]
    assert last.total == sum(b.total for b in timeline.buckets if b.start >= timeline.end - timedelta(hours=1))
