"""La atribución por IP solo mueve el episodio de MAC actual cuando hay reutilización."""
import uuid
from datetime import UTC, datetime, timedelta

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.database import Base
from app.models.app_usage_sample import AppUsageSample
from app.models.client import Client
from app.models.router import Router
from app.models.static_ip import StaticIP
from app.models.traffic_sample import TrafficSample
from app.services.traffic_ip_attribution import attribute_pending_ip


def _db():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    return sessionmaker(bind=engine)()


def _seed(db):
    router_id, client_id = uuid.uuid4(), uuid.uuid4()
    db.add(Router(id=router_id, name="R1", ip="10.0.0.1", api_port=8728,
                  api_username="admin", password_enc="x", active=True))
    db.flush()
    db.add(Client(id=client_id, full_name="Cliente", cedula="1234567890",
                  address="x", router_id=router_id, access_method="static"))
    db.flush()
    return router_id, client_id


def _traffic(router_id, ip, mac, ts):
    return TrafficSample(
        router_id=router_id, client_id=None, ip_address=ip, device_mac=mac,
        interface_name=None, rx_bytes=10, tx_bytes=20, rx_delta_bytes=10,
        tx_delta_bytes=20, rx_rate=1, tx_rate=2, timestamp=ts,
    )


def _app(router_id, ip, mac, ts):
    return AppUsageSample(
        router_id=router_id, client_id=None, ip_address=ip, device_mac=mac,
        app="YouTube", category="Video", rx_bytes=10, tx_bytes=20, timestamp=ts,
    )


def test_ip_reutilizada_mueve_solo_muestras_de_la_mac_actual():
    db = _db()
    router_id, client_id = _seed(db)
    ip = "10.0.0.50"
    base = datetime(2026, 12, 24, tzinfo=UTC)
    db.add_all([
        _traffic(router_id, ip, "AA:AA:AA:AA:AA:01", base),
        _traffic(router_id, ip, None, base + timedelta(seconds=1)),
        _traffic(router_id, ip, "BB:BB:BB:BB:BB:02", base + timedelta(seconds=2)),
        _app(router_id, ip, "AA:AA:AA:AA:AA:01", base),
        _app(router_id, ip, None, base + timedelta(seconds=1)),
        _app(router_id, ip, "BB:BB:BB:BB:BB:02", base + timedelta(seconds=2)),
    ])
    db.commit()

    moved_traffic, moved_apps, mac = attribute_pending_ip(
        db, router_id=router_id, ip=ip, client_id=client_id, client_mac=None,
    )
    db.commit()

    assert mac == "bb:bb:bb:bb:bb:02"
    assert (moved_traffic, moved_apps) == (1, 1)
    assert db.query(TrafficSample).filter(TrafficSample.client_id == client_id).count() == 1
    assert db.query(AppUsageSample).filter(AppUsageSample.client_id == client_id).count() == 1


def test_muestras_legacy_sin_mac_se_vinculan_si_no_hay_mac_conflictiva():
    db = _db()
    router_id, client_id = _seed(db)
    ip = "10.0.0.51"
    base = datetime(2026, 12, 24, tzinfo=UTC)
    db.add_all([
        _traffic(router_id, ip, None, base),
        _traffic(router_id, ip, "CC:CC:CC:CC:CC:03", base + timedelta(seconds=1)),
        _app(router_id, ip, None, base),
        _app(router_id, ip, "CC:CC:CC:CC:CC:03", base + timedelta(seconds=1)),
    ])
    db.commit()

    moved_traffic, moved_apps, mac = attribute_pending_ip(
        db, router_id=router_id, ip=ip, client_id=client_id, client_mac=None,
    )
    db.commit()

    assert mac == "cc:cc:cc:cc:cc:03"
    assert (moved_traffic, moved_apps) == (2, 2)
    assert db.query(TrafficSample).filter(TrafficSample.client_id == client_id).count() == 2

