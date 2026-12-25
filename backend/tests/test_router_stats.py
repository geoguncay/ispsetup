import uuid
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.database import Base
from app.models.audit_log import AuditLog
from app.models.client import Client
from app.models.client_plan import ClientPlan
from app.models.plan import Plan
from app.services.audit_service import AuditAction
from app.services.router import stats

NOW = datetime(2026, 12, 9, 12, 0, tzinfo=UTC)
START = NOW - timedelta(hours=24)
ROUTER_ID = uuid.UUID(int=1)


@pytest.fixture
def db():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    session = sessionmaker(bind=engine)()
    yield session
    session.close()


def _event(db, action, at):
    db.add(AuditLog(action=action, entity_type="Router", entity_id=str(ROUTER_ID), entity_name="RB", detail={}, created_at=at))
    db.commit()


def test_without_events_availability_is_unknown(db):
    result = stats.availability(db, ROUTER_ID, START, NOW)

    assert result["availability_pct"] is None and result["observed_seconds"] == 0 and result["outages"] == 0


def test_outage_inside_the_period_reduces_availability(db):
    _event(db, AuditAction.GATEWAY_ONLINE, START - timedelta(days=2))
    _event(db, AuditAction.GATEWAY_OFFLINE, START + timedelta(hours=6))
    _event(db, AuditAction.GATEWAY_ONLINE, START + timedelta(hours=9))

    result = stats.availability(db, ROUTER_ID, START, NOW)

    assert result["outages"] == 1 and result["down_seconds"] == 3 * 3600
    assert result["availability_pct"] == 87.5
    assert result["recent_outages"][0]["duration_seconds"] == 3 * 3600 and not result["recent_outages"][0]["ongoing"]


def test_outage_that_started_before_the_period_counts_from_its_start(db):
    _event(db, AuditAction.GATEWAY_OFFLINE, START - timedelta(hours=5))
    _event(db, AuditAction.GATEWAY_ONLINE, START + timedelta(hours=2))

    result = stats.availability(db, ROUTER_ID, START, NOW)

    assert result["down_seconds"] == 2 * 3600 and result["outages"] == 1
    # El inicio mostrado es el del periodo, no el real: se marca para no presentarlo como inicio verdadero.
    assert result["recent_outages"][0]["started_before_period"] is True


def test_outage_that_starts_inside_the_period_is_not_marked_as_clipped(db):
    _event(db, AuditAction.GATEWAY_ONLINE, START - timedelta(days=1))
    _event(db, AuditAction.GATEWAY_OFFLINE, START + timedelta(hours=3))

    result = stats.availability(db, ROUTER_ID, START, NOW)

    assert result["recent_outages"][0]["started_before_period"] is False


def test_ongoing_outage_runs_until_now(db):
    _event(db, AuditAction.GATEWAY_ONLINE, START - timedelta(days=1))
    _event(db, AuditAction.GATEWAY_OFFLINE, NOW - timedelta(hours=1))

    result = stats.availability(db, ROUTER_ID, START, NOW)

    assert result["down_seconds"] == 3600 and result["recent_outages"][0]["ongoing"] is True
    assert result["recent_outages"][0]["ended_at"] is None


def test_measurement_starts_at_the_first_known_event(db):
    _event(db, AuditAction.GATEWAY_ONLINE, START + timedelta(hours=12))

    result = stats.availability(db, ROUTER_ID, START, NOW)

    assert result["observed_seconds"] == 12 * 3600 and result["availability_pct"] == 100.0


def _top_fixture(db):
    plan = Plan(name="Plan 10", speed_down_mbps=10, speed_up_mbps=5, price=10)
    db.add(plan)
    db.flush()
    clients = []
    for index, router_id in enumerate([ROUTER_ID, ROUTER_ID, uuid.UUID(int=2)]):
        client = Client(full_name=f"Cliente {index}", cedula=f"00{index}", phone="1", address="x", router_id=router_id,
                        access_method="static", active=True)
        db.add(client)
        clients.append(client)
    db.flush()
    db.add(ClientPlan(cliente_id=clients[0].id, plan_id=plan.id, estado="activo"))
    db.commit()
    return clients


def test_top_clients_ranks_by_usage_with_plan_and_share(db, monkeypatch):
    first, second, _ = _top_fixture(db)
    calls = {}

    def fake_totals(_db, a, b, client_ids=None):
        calls["ids"] = set(client_ids)
        return {first.id: 300, second.id: 100}

    monkeypatch.setattr(stats.traffic_rollups, "totals_by_client", fake_totals)

    result = stats.top_clients(db, ROUTER_ID, START, NOW)

    assert calls["ids"] == {first.id, second.id}            # solo los clientes de este router
    assert [c["name"] for c in result["clients"]] == ["Cliente 0", "Cliente 1"]
    assert result["clients"][0]["plan_name"] == "Plan 10" and result["clients"][1]["plan_name"] is None
    assert [c["share_pct"] for c in result["clients"]] == [75.0, 25.0]
    assert result["ready"] is True and result["total_bytes"] == 400


def test_top_clients_without_rollups_is_not_ready(db, monkeypatch):
    _top_fixture(db)
    monkeypatch.setattr(stats.traffic_rollups, "totals_by_client", lambda *a, **k: None)

    assert stats.top_clients(db, ROUTER_ID, START, NOW) == {"ready": False, "total_bytes": 0, "clients": []}


# ── parte comercial ──────────────────────────────────────────────────────────
from zoneinfo import ZoneInfo  # noqa: E402

from app.models.traffic_rollup import RES_1H, TrafficClientRollup, TrafficRollupState  # noqa: E402
from app.models.traffic_sample import TrafficSample  # noqa: E402

BASE = datetime(2026, 12, 7, 0, 0, tzinfo=UTC)  # lunes


def _plans(db):
    small = Plan(name="Plan 10", speed_down_mbps=10, speed_up_mbps=5, price=15, speed_down_kbps=10000, speed_up_kbps=5000)
    big = Plan(name="Plan 30", speed_down_mbps=30, speed_up_mbps=10, price=25, speed_down_kbps=30000, speed_up_kbps=10000)
    db.add_all([small, big])
    db.flush()
    return small, big


def _client(db, name, plan=None, active=True, access="static", created=None):
    client = Client(full_name=name, cedula=name, phone="1", address="x", router_id=ROUTER_ID, access_method=access,
                    active=active, created_at=created or BASE - timedelta(days=90))
    db.add(client)
    db.flush()
    if plan:
        db.add(ClientPlan(cliente_id=client.id, plan_id=plan.id, estado="activo"))
    db.commit()
    return client


def test_plan_mix_counts_active_clients_and_revenue(db):
    small, big = _plans(db)
    clients = [_client(db, "a", small), _client(db, "b", small, access="pppoe"), _client(db, "c", big),
               _client(db, "d", None), _client(db, "e", small, active=False)]
    mix = stats.plan_mix(clients, stats._active_plans(db, [c.id for c in clients]))

    assert mix["active_clients"] == 4 and mix["suspended_clients"] == 1
    assert mix["access"] == {"static": 3, "pppoe": 1}
    by_name = {p["plan_name"]: p for p in mix["plans"]}
    assert by_name["Plan 10"]["clients"] == 2 and by_name["Plan 10"]["monthly_revenue"] == 30.0
    assert by_name["Sin plan"]["monthly_revenue"] == 0.0 and mix["monthly_revenue"] == 55.0


def _hour(db, client, hour, rx_avg_bps, tx_avg_bps=0, rx_max=None):
    db.add(TrafficClientRollup(
        resolution=RES_1H, bucket=BASE + timedelta(hours=hour), client_id=client.id, rx_bytes=1_000_000, tx_bytes=1000,
        rx_rate_sum=rx_avg_bps * 10, tx_rate_sum=tx_avg_bps * 10, rx_rate_max=rx_max or rx_avg_bps, tx_rate_max=0, samples=10))


def _ready(db):
    db.add(TrafficRollupState(key="1h", watermark=BASE + timedelta(days=1)))
    db.commit()


def test_plan_pressure_flags_clients_near_their_cap_and_suggests_next_plan(db):
    small, big = _plans(db)
    heavy, light = _client(db, "pesado", small), _client(db, "liviano", small)
    for hour in range(5):
        _hour(db, heavy, hour, 8_000_000)          # 80 % de 10 Mbps
        _hour(db, light, hour, 2_000_000)          # 20 %
    _ready(db)
    plans = stats._active_plans(db, [heavy.id, light.id])

    result = stats.plan_pressure(db, [heavy, light], plans, BASE, BASE + timedelta(days=1))

    assert result["ready"] and [c["name"] for c in result["clients"]] == ["pesado"]
    row = result["clients"][0]
    assert row["saturated_hours"] == 5 and row["plan_down_mbps"] == 10.0
    assert row["upgrade_plan"] == {"name": "Plan 30", "price": 25.0, "extra": 10.0}


def test_plan_pressure_needs_several_saturated_hours(db):
    small, _ = _plans(db)
    client = _client(db, "ocasional", small)
    for hour in range(2):
        _hour(db, client, hour, 9_000_000)
    _ready(db)

    result = stats.plan_pressure(db, [client], stats._active_plans(db, [client.id]), BASE, BASE + timedelta(days=1))

    assert result["clients"] == []


def test_plan_pressure_without_rollups_is_not_ready(db):
    assert stats.plan_pressure(db, [], {}, BASE, BASE + timedelta(days=1)) == {"ready": False, "clients": []}


def test_peak_hours_use_the_local_timezone(db):
    # marcas de agua antes de los datos: todo se lee del crudo
    db.add(TrafficRollupState(key="5m", watermark=BASE))
    db.add(TrafficRollupState(key="1h", watermark=BASE))
    other = uuid.UUID(int=2)
    # 02:00 UTC del lunes = 21:00 del domingo en Guayaquil (UTC-5)
    for router, total in ((ROUTER_ID, 900), (other, 5000)):
        db.add(TrafficSample(router_id=router, client_id=uuid.UUID(int=77), rx_bytes=0, tx_bytes=0, rx_delta_bytes=total,
                             tx_delta_bytes=0, rx_rate=0, tx_rate=0, timestamp=BASE + timedelta(hours=2, minutes=1)))
    db.commit()

    result = stats.peak_hours(db, ROUTER_ID, BASE, BASE + timedelta(days=1), ZoneInfo("America/Guayaquil"))

    assert result["ready"] and result["peak"] == {"weekday": 6, "hour": 21, "bytes": 900}   # solo este router
    assert sum(sum(row) for row in result["cells"]) == 900


def test_peak_hours_without_rollups_is_not_ready(db):
    assert stats.peak_hours(db, ROUTER_ID, BASE, BASE + timedelta(days=1), ZoneInfo("UTC")) == {"ready": False}


def test_inactive_clients_lists_active_ones_without_real_usage(db):
    small, big = _plans(db)
    busy, idle, idle_big = _client(db, "activo", small), _client(db, "inactivo", small), _client(db, "caro", big)
    suspended = _client(db, "suspendido", small, active=False)
    recent = _client(db, "nuevo", small, created=BASE + timedelta(days=1))
    clients = [busy, idle, idle_big, suspended, recent]
    plans = stats._active_plans(db, [c.id for c in clients])
    totals = {busy.id: 50_000_000, idle.id: 1000}

    result = stats.inactive_clients(clients, plans, totals, BASE)

    assert result["reliable"] and [c["name"] for c in result["clients"]] == ["caro", "inactivo"]
    assert result["total"] == 2 and result["monthly_revenue"] == 40.0


def test_inactive_clients_is_unreliable_when_the_whole_router_has_no_traffic(db):
    small, _ = _plans(db)
    client = _client(db, "x", small)

    for totals in (None, {}, {client.id: 0}):
        assert stats.inactive_clients([client], {}, totals, BASE)["reliable"] is False


def test_availability_of_a_load_balancer_uses_its_own_events(db):
    def event(action, entity_type, at):
        db.add(AuditLog(action=action, entity_type=entity_type, entity_id=str(ROUTER_ID), entity_name="X", detail={}, created_at=at))
        db.commit()

    event(AuditAction.LOAD_BALANCER_ONLINE, "LoadBalancer", START - timedelta(days=1))
    event(AuditAction.LOAD_BALANCER_OFFLINE, "LoadBalancer", START + timedelta(hours=6))
    event(AuditAction.LOAD_BALANCER_ONLINE, "LoadBalancer", START + timedelta(hours=9))
    event(AuditAction.GATEWAY_OFFLINE, "Router", START + timedelta(hours=1))        # no debe contarse

    result = stats.availability(db, ROUTER_ID, START, NOW, entity_type="LoadBalancer")

    assert result["outages"] == 1 and result["down_seconds"] == 3 * 3600
