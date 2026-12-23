from datetime import UTC, datetime, timedelta

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.api.alerts_api import alerts_timeline
from app.core.database import Base
from app.models.alert import AlertEvent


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
    assert last.end >= timeline.end  # la cuadrícula cubre hasta ahora


def test_timeline_buckets_align_to_clock_grid_and_contain_their_events():
    db = _session()
    now = datetime.now(UTC)
    event_at = now - timedelta(hours=1, minutes=20)
    _event(db, event_at, "critical")
    db.commit()

    timeline = alerts_timeline(db=db, _=None, hours=24, buckets=48)  # intervalos de 30 min
    for b in timeline.buckets:
        assert b.start.second == 0 and b.start.minute in (0, 30)
        assert b.end - b.start == timedelta(minutes=30)
    holder = [b for b in timeline.buckets if b.start <= event_at < b.end]
    assert len(holder) == 1 and holder[0].total == 1


def test_events_list_filters_by_started_range():
    from types import SimpleNamespace

    from app.api.alerts_api import list_events

    db = _session()
    now = datetime.now(UTC)
    inside = now - timedelta(hours=2)
    outside = now - timedelta(hours=5)
    _event(db, inside, "critical")
    _event(db, outside, "warning")
    db.commit()

    page = list_events(
        db=db, current_user=SimpleNamespace(notifications_read_at=None, created_at=now - timedelta(days=30)), state="all", operational_state=None, alert_type=None,
        severity=None, entity_type=None, entity_id=None, review_status=None, search=None,
        started_from=now - timedelta(hours=3), started_to=now - timedelta(hours=1),
        page=1, page_size=10,
    )
    assert page.total == 1
    assert page.items[0].severity == "critical"
