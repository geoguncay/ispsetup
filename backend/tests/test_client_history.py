"""Historial de presencia: muestras por ronda, cortes, resumen horario/diario y retención."""
import uuid
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.database import Base
from app.models.client_status import ClientStatus
from app.models.client_status_history import ClientOutage, ClientStatusRollup, ClientStatusSample
from app.models.traffic_rollup import RES_1D, RES_1H
from app.services import client_history as ch
from app.services.router import client_presence as cp

T0 = datetime(2026, 12, 13, 12, 0, tzinfo=timezone.utc)
ROUTER = uuid.UUID(int=1)
PPP = uuid.UUID(int=10)
STATIC = uuid.UUID(int=11)
NEVER = uuid.UUID(int=12)
SUSP = uuid.UUID(int=13)


@pytest.fixture
def db():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    session = sessionmaker(bind=engine)()
    yield session
    session.close()


def _targets():
    return [
        cp.Target(PPP, ppp_username="juan"),
        cp.Target(STATIC, ip="192.168.1.10"),
        cp.Target(NEVER, ip="192.168.1.11"),
        cp.Target(SUSP, ppp_username="ana", suspended=True),
    ]


def _round(db, now, observations, statuses, outages):
    """Una ronda completa como la hace el worker: apply + historial + commit."""
    targets = _targets()
    if observations is not None:
        cp.apply(db, ROUTER, targets, observations, statuses, now)
    rows = ch.record_round(db, ROUTER, targets, observations, statuses, outages, now)
    ch.insert_samples(db, rows)
    db.commit()
    return {r["client_id"]: r for r in rows}


def _obs(ppp_online, static_online=None, ping=None):
    static = cp.Observation(online=static_online, ip="192.168.1.10")
    if ping:
        static.pinged, static.latency_ms, static.packet_loss, static.jitter_ms = True, *ping
    return {
        PPP: cp.Observation(online=ppp_online, source="ppp" if ppp_online else None),
        STATIC: static,
        NEVER: cp.Observation(ip="192.168.1.11"),
        SUSP: cp.Observation(online=True, source="ppp"),
    }


def test_states_outages_and_router_down(db):
    statuses, outages = {}, {}

    rows = _round(db, T0, _obs(True, True, ping=(4.0, 0, 1.5)), statuses, outages)
    assert {k: r["state"] for k, r in rows.items()} == {
        PPP: "online", STATIC: "online", NEVER: "unknown", SUSP: "suspended"}
    assert rows[STATIC]["latency_ms"] == 4.0 and rows[PPP]["latency_ms"] is None
    assert db.query(ClientStatus).count() == 4  # apply agregó las filas nuevas a `statuses`

    # PPP cae: corte abierto desde la última vez que se le vio.
    t1 = T0 + timedelta(minutes=1)
    rows = _round(db, t1, _obs(False, True), statuses, outages)
    assert rows[PPP]["state"] == "offline"
    outage = db.query(ClientOutage).one()
    assert outage.client_id == PPP and outage.ended_at is None
    assert outage.started_at.replace(tzinfo=timezone.utc) == T0

    # Router sin respuesta: todo "unknown" y el corte sigue abierto.
    t2 = T0 + timedelta(minutes=2)
    rows = _round(db, t2, None, statuses, outages)
    assert {r["state"] for k, r in rows.items() if k != SUSP} == {"unknown"}
    assert db.query(ClientOutage).filter(ClientOutage.ended_at.is_(None)).count() == 1

    # Vuelve: se cierra con su duración; no se abre otro.
    t3 = T0 + timedelta(minutes=5)
    _round(db, t3, _obs(True, True), statuses, outages)
    outage = db.query(ClientOutage).one()
    assert outage.end_reason == "online" and outage.duration_seconds == 300
    assert db.query(ClientStatusSample).count() == 16


def test_static_client_goes_offline_after_grace_and_never_seen_stays_unknown(db):
    statuses, outages = {}, {}
    _round(db, T0, _obs(True, True), statuses, outages)
    # Sin ARP ni ping: dentro del margen sigue en línea, pasado el margen es un corte.
    rows = _round(db, T0 + timedelta(minutes=2), _obs(True, None), statuses, outages)
    assert rows[STATIC]["state"] == "online"
    rows = _round(db, T0 + timedelta(minutes=5), _obs(True, None), statuses, outages)
    assert rows[STATIC]["state"] == "offline" and rows[NEVER]["state"] == "unknown"
    assert {o.client_id for o in db.query(ClientOutage).all()} == {STATIC}


def test_suspension_closes_open_outage(db):
    statuses, outages = {}, {}
    _round(db, T0, _obs(True, True), statuses, outages)
    _round(db, T0 + timedelta(minutes=1), _obs(False, True), statuses, outages)

    targets = [cp.Target(PPP, ppp_username="juan", suspended=True)]
    now = T0 + timedelta(minutes=3)
    obs = {PPP: cp.Observation(online=False)}
    cp.apply(db, ROUTER, targets, obs, statuses, now)
    rows = ch.record_round(db, ROUTER, targets, obs, statuses, outages, now)
    db.commit()
    assert rows[0]["state"] == "suspended"
    outage = db.query(ClientOutage).one()
    assert outage.end_reason == "suspended" and outage.duration_seconds == 180


def test_percentile_nearest_rank():
    assert ch.percentile([], 95) is None
    assert ch.percentile([5.0], 95) == 5.0
    assert ch.percentile([float(i) for i in range(1, 21)], 95) == 19.0


def _sample(client, ts, state, latency=None, loss=None, jitter=None):
    return ClientStatusSample(client_id=client, timestamp=ts, state=state,
                              latency_ms=latency, packet_loss=loss, jitter_ms=jitter)


def test_rollup_hourly_and_daily_is_idempotent(db):
    day = datetime(2026, 12, 12, 0, 0, tzinfo=timezone.utc)
    for minute in range(60):  # 10:00–10:59: 45 en línea, 15 caído; ping cada 10 min
        ts = day + timedelta(hours=10, minutes=minute)
        ping = (10.0 + minute, 0, 2.0) if minute % 10 == 0 else (None, None, None)
        db.add(_sample(PPP, ts, "online" if minute < 45 else "offline", *ping))
    db.add(_sample(PPP, day + timedelta(hours=11, minutes=5), "suspended"))
    db.add(_sample(STATIC, day + timedelta(hours=10, minutes=1), "unknown", 50.0, 20, None))
    db.commit()

    now = day + timedelta(days=1, hours=1)
    done = ch.run_rollup(db, now)
    assert done[RES_1H] == 14 and done[RES_1D] == 1

    h10 = db.get(ClientStatusRollup, (RES_1H, day + timedelta(hours=10), PPP))
    # El ping del minuto 50 (caído) no cuenta para la calidad.
    assert (h10.rounds_online, h10.rounds_offline, h10.ping_count) == (45, 15, 5)
    assert h10.latency_sum == pytest.approx(sum(10.0 + m for m in range(0, 50, 10)))
    assert h10.latency_max == 50.0 and h10.latency_p95 == 50.0
    assert (h10.jitter_count, h10.jitter_sum, h10.loss_count) == (5, 10.0, 5)

    d = db.get(ClientStatusRollup, (RES_1D, day, PPP))
    assert (d.rounds_online, d.rounds_offline, d.rounds_suspended) == (45, 15, 1)
    s = db.get(ClientStatusRollup, (RES_1D, day, STATIC))
    assert (s.rounds_unknown, s.loss_count, s.ping_count) == (1, 0, 0)  # sin dato: no mide calidad

    # Recalcular desde cero da lo mismo (borra y reinserta).
    ch.aggregate_window(db, RES_1H, day, day + timedelta(days=1))
    db.commit()
    assert db.query(ClientStatusRollup).filter_by(resolution=RES_1H).count() == 3
    # Sin buckets nuevos cerrados no hace nada.
    assert ch.run_rollup(db, now) == {RES_1H: 0, RES_1D: 0}


def test_rollup_skips_open_bucket(db):
    db.add(_sample(PPP, T0 + timedelta(minutes=30), "online"))
    db.commit()
    assert ch.run_rollup(db, T0 + timedelta(minutes=50))[RES_1H] == 0
    assert ch.run_rollup(db, T0 + timedelta(hours=1, minutes=3))[RES_1H] == 1


def test_purge_old_keeps_daily(db):
    now = T0
    db.add(_sample(PPP, now - timedelta(days=9), "online"))
    db.add(_sample(PPP, now - timedelta(days=1), "online"))
    db.add(ClientStatusRollup(resolution=RES_1H, bucket=now - timedelta(days=91), client_id=PPP))
    db.add(ClientStatusRollup(resolution=RES_1D, bucket=now - timedelta(days=400), client_id=PPP))
    db.commit()
    assert ch.purge_old(db, now) == (1, 1)
    assert db.query(ClientStatusSample).count() == 1
    assert db.query(ClientStatusRollup).one().resolution == RES_1D
