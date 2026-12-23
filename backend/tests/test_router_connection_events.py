import uuid

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.api import routers_api
from app.core import database as db_module
from app.core.database import Base
from app.models.audit_log import AuditLog
from app.models.router import Router
from app.services.audit_service import AuditAction, log_connectivity_change

engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
Session = sessionmaker(autocommit=False, autoflush=False, bind=engine)


@pytest.fixture(autouse=True)
def _db(monkeypatch):
    Base.metadata.create_all(bind=engine)
    monkeypatch.setattr(db_module, "SessionLocal", Session)
    yield
    Base.metadata.drop_all(bind=engine)


def test_router_connection_events_returns_only_this_router_connectivity():
    router_id = uuid.uuid4()
    other_id = uuid.uuid4()
    log_connectivity_change(str(router_id), "RB5009", AuditAction.GATEWAY_OFFLINE, "offline", error="timeout")
    log_connectivity_change(str(router_id), "RB5009", AuditAction.GATEWAY_ONLINE, None)
    log_connectivity_change(str(other_id), "Otro", AuditAction.GATEWAY_OFFLINE, "offline")

    db = Session()
    try:
        db.add(Router(id=router_id, name="RB5009", ip="10.0.0.1", api_username="u", password_enc="x", active=True))
        db.commit()
        rows = routers_api.list_router_connection_events(router_id=router_id, db=db, _=None, limit=100)
    finally:
        db.close()

    assert len(rows) == 2
    assert {r["action"] for r in rows} == {AuditAction.GATEWAY_ONLINE, AuditAction.GATEWAY_OFFLINE}
    offline = next(r for r in rows if r["action"] == AuditAction.GATEWAY_OFFLINE)
    assert offline["detail"]["reason"] == "offline"
