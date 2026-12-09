from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core import database as db_module
from app.core.database import Base
from app.models.audit_log import AuditLog
from app.services.audit_service import AuditAction, log_connectivity_change

engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
Session = sessionmaker(autocommit=False, autoflush=False, bind=engine)


@pytest.fixture(autouse=True)
def _db(monkeypatch):
    Base.metadata.create_all(bind=engine)
    monkeypatch.setattr(db_module, "SessionLocal", Session)
    yield
    Base.metadata.drop_all(bind=engine)


def _events():
    db = Session()
    try:
        return db.query(AuditLog).order_by(AuditLog.created_at).all()
    finally:
        db.close()


def test_offline_event_records_cause_and_error():
    log_connectivity_change(
        "r1", "RB5009", AuditAction.GATEWAY_OFFLINE, "tunnel_down",
        error="Túnel caído", ip="10.0.0.1", zerotier_online=False,
    )

    (event,) = _events()
    assert event.action == AuditAction.GATEWAY_OFFLINE
    assert event.detail["reason"] == "tunnel_down"
    assert event.detail["summary"] == "Túnel ZeroTier caído"
    assert event.detail["error"] == "Túnel caído"
    assert event.detail["zerotier_online"] is False
    assert event.detail["ip"] == "10.0.0.1"


def test_offline_without_reason_defaults_to_routeros_not_responding():
    log_connectivity_change("r1", "RB", AuditAction.GATEWAY_OFFLINE)

    assert _events()[0].detail["reason"] == "offline"


def test_online_event_reports_how_long_it_was_down():
    db = Session()
    db.add(AuditLog(
        action=AuditAction.GATEWAY_OFFLINE, entity_type="Router", entity_id="r1", entity_name="RB",
        detail={"summary": "x", "reason": "offline"},
        created_at=datetime.now(timezone.utc) - timedelta(minutes=5),
    ))
    db.commit()
    db.close()

    log_connectivity_change("r1", "RB", AuditAction.GATEWAY_ONLINE, ros_version="7.15", uptime="1d")

    online = [e for e in _events() if e.action == AuditAction.GATEWAY_ONLINE][0]
    assert 295 <= online.detail["downtime_seconds"] <= 310
    assert online.detail["previous_reason"] == "offline"
    assert online.detail["ros_version"] == "7.15"


def test_online_event_without_a_previous_outage_has_no_downtime():
    log_connectivity_change("r1", "RB", AuditAction.GATEWAY_ONLINE)

    assert "downtime_seconds" not in _events()[0].detail


def test_load_balancer_downtime_is_measured_only_against_its_own_outages():
    db = Session()
    for entity_type, action, entity_id in (
        ("Router", AuditAction.GATEWAY_OFFLINE, "same-id"),
        ("LoadBalancer", AuditAction.LOAD_BALANCER_OFFLINE, "same-id"),
    ):
        db.add(AuditLog(
            action=action, entity_type=entity_type, entity_id=entity_id, entity_name="x",
            detail={"summary": "x", "reason": "tunnel_down" if entity_type == "LoadBalancer" else "offline"},
            created_at=datetime.now(timezone.utc) - timedelta(minutes=2 if entity_type == "LoadBalancer" else 60),
        ))
    db.commit()
    db.close()

    log_connectivity_change(
        "same-id", "LB", AuditAction.LOAD_BALANCER_ONLINE, entity_type="LoadBalancer"
    )

    online = [e for e in _events() if e.action == AuditAction.LOAD_BALANCER_ONLINE][0]
    assert online.entity_type == "LoadBalancer"
    assert 110 <= online.detail["downtime_seconds"] <= 130
    assert online.detail["previous_reason"] == "tunnel_down"
    assert online.detail["summary"] == "Balanceador en línea"
