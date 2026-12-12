"""Presencia de clientes desde el router: lecturas, ping y volcado en client_statuses."""
import uuid
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.database import Base
from app.models.client import Client
from app.models.client_status import ClientStatus
from app.models.pppoe_secret import PPPoESecret
from app.models.static_ip import StaticIP
from app.services.router import client_presence as cp
from app.workers.client_presence import build_targets

NOW = datetime(2026, 12, 13, 12, 0, tzinfo=timezone.utc)
ROUTER_ID = uuid.UUID(int=1)
STATIC = uuid.UUID(int=10)
ROUTED = uuid.UUID(int=11)
PPP_ON = uuid.UUID(int=12)
PPP_OFF = uuid.UUID(int=13)


@pytest.fixture
def db():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    session = sessionmaker(bind=engine)()
    yield session
    session.close()


class FakeApi:
    """Rutas de lectura fijas; `/ping` responde según `pings` {ip: (avg-rtt, packet-loss)}."""

    def __init__(self, answers, pings=None):
        self.answers = answers
        self.pings = pings or {}
        self.pinged = []

    def __call__(self, path, **kwargs):
        if path == "/ping":
            ip = kwargs["address"]
            self.pinged.append(ip)
            rtt, loss = self.pings.get(ip, (None, "100"))
            if loss == "100":
                return iter([{"seq": "0", "status": "timeout"}, {"seq": "1", "status": "timeout", "packet-loss": loss}])
            return iter([{"seq": "0", "time": rtt}, {"seq": "1", "time": rtt, "packet-loss": loss, "avg-rtt": rtt}])
        answer = self.answers.get(path, [])
        if isinstance(answer, Exception):
            raise answer
        return iter(answer)


TABLES = {
    "/ppp/active/print": [{"name": "juan", "address": "10.0.0.50", "caller-id": "aa-bb-cc-dd-ee-01"}],
    "/ip/arp/print": [
        {"address": "192.168.1.10", "mac-address": "AA:BB:CC:DD:EE:10", "dynamic": True, "status": "reachable"},
        {"address": "192.168.1.99", "mac-address": "AA:BB:CC:DD:EE:99", "dynamic": True, "status": "failed"},
    ],
    "/ip/dhcp-server/lease/print": [
        {"address": "192.168.1.20", "mac-address": "AA:BB:CC:DD:EE:20", "status": "bound"},
    ],
}


def _targets():
    return [
        cp.Target(STATIC, ip="192.168.1.10", expected_mac="AA:BB:CC:DD:EE:FF"),
        cp.Target(ROUTED, ip="172.16.0.5"),
        cp.Target(PPP_ON, ppp_username="juan"),
        cp.Target(PPP_OFF, ppp_username="pedro"),
    ]


@pytest.mark.parametrize("raw,expected", [
    ("1ms234us", 1.234), ("534us", 0.534), ("12ms", 12.0), ("1s5ms", 1005.0), ("3.5", 3.5), ("", None), (None, None),
])
def test_parse_rtt(raw, expected):
    assert cp.parse_rtt(raw) == expected


def test_jitter_is_mean_difference_between_consecutive_rtts():
    assert cp.jitter([6.057, 6.618, 8.381, 6.951, 5.825]) == pytest.approx(1.22, abs=0.001)  # (0.561+1.763+1.430+1.126)/4
    assert cp.jitter([10.0]) is None and cp.jitter([]) is None


def test_ping_reads_per_packet_times_like_routeros():
    rows = [  # formato real de RouterOS 7 (RB4011 → LiteBeam)
        {"seq": 0, "time": "6ms57us", "packet-loss": 0, "avg-rtt": "6ms57us"},
        {"seq": 1, "time": "6ms618us", "packet-loss": 0, "avg-rtt": "6ms337us"},
        {"seq": 2, "status": "timeout", "packet-loss": 33, "avg-rtt": "6ms337us"},
        {"seq": 3, "time": "8ms381us", "packet-loss": 25, "avg-rtt": "7ms18us"},
    ]

    class Api:
        def __call__(self, path, **kwargs):
            assert kwargs["count"] == str(cp.PING_COUNT)
            return iter(rows)

    latency, loss, jit = cp.ping(Api(), "192.168.20.14")
    assert (latency, loss) == (7.018, 25)
    assert jit == pytest.approx((0.561 + 1.763) / 2, abs=0.001)


def test_normalize_mac():
    assert cp.normalize_mac("aa-bb-cc-dd-ee-01") == "AA:BB:CC:DD:EE:01"
    assert cp.normalize_mac("10.0.0.1") is None


def test_read_arp_handles_routeros_6_and_7_and_ignores_static_macs():
    api = FakeApi({"/ip/arp/print": [
        {"address": "1.1.1.1", "mac-address": "AA:BB:CC:DD:EE:01", "dynamic": "true", "complete": "true"},  # v6
        {"address": "1.1.1.2", "mac-address": "AA:BB:CC:DD:EE:02", "dynamic": True, "status": "stale"},     # v7
        {"address": "1.1.1.3", "mac-address": "AA:BB:CC:DD:EE:03", "dynamic": False, "status": "permanent"},
        {"address": "1.1.1.4", "disabled": "true"},
    ]})
    assert cp.read_arp(api) == {
        "1.1.1.1": ("AA:BB:CC:DD:EE:01", True),
        "1.1.1.2": ("AA:BB:CC:DD:EE:02", False),
        "1.1.1.3": (None, False),
    }


def test_observe_combines_ppp_arp_and_ping():
    api = FakeApi(TABLES, pings={"192.168.1.10": ("2ms", "0"), "172.16.0.5": ("15ms500us", "50"), "10.0.0.50": ("3ms", "0")})

    obs = cp.observe(api, _targets())

    assert obs[STATIC].online and obs[STATIC].source == "arp" and obs[STATIC].mac == "AA:BB:CC:DD:EE:10"
    assert obs[STATIC].latency_ms == 2.0 and obs[STATIC].packet_loss == 0
    # Cliente enrutado (sin ARP): lo detecta el ping.
    assert obs[ROUTED].online and obs[ROUTED].source == "ping" and obs[ROUTED].latency_ms == 15.5
    assert obs[PPP_ON].online and obs[PPP_ON].ip == "10.0.0.50" and obs[PPP_ON].mac == "AA:BB:CC:DD:EE:01"
    # PPPoE sin sesión: fuera de línea y no se pierde tiempo pingueándolo.
    assert obs[PPP_OFF].online is False and not obs[PPP_OFF].pinged
    assert "10.0.0.50" in api.pinged and len(api.pinged) == 3


def test_unanswered_ping_without_arp_is_inconclusive():
    obs = cp.observe(FakeApi(TABLES), [cp.Target(ROUTED, ip="172.16.0.5")])
    assert obs[ROUTED].online is None and obs[ROUTED].pinged and obs[ROUTED].packet_loss == 100


def test_ppp_read_failure_leaves_ppp_clients_undetermined():
    api = FakeApi({**TABLES, "/ppp/active/print": RuntimeError("timeout")})
    obs = cp.observe(api, [cp.Target(PPP_ON, ppp_username="juan")])
    assert obs[PPP_ON].online is None


def test_ping_budget_rotates_oldest_first():
    ticks = iter([0, 0, 100])  # el presupuesto se agota tras el primer ping
    targets = [
        cp.Target(STATIC, ip="192.168.1.10", last_ping_at=NOW),
        cp.Target(ROUTED, ip="172.16.0.5", last_ping_at=None),
    ]
    api = FakeApi(TABLES)
    obs = cp.observe(api, targets, budget_seconds=10, clock=lambda: next(ticks))
    assert api.pinged == ["172.16.0.5"]
    assert obs[ROUTED].pinged and not obs[STATIC].pinged


def test_apply_tracks_state_mac_mismatch_and_offline_since(db):
    targets = _targets()
    api = FakeApi(TABLES, pings={"192.168.1.10": ("2ms", "0")})
    cp.apply(db, ROUTER_ID, targets, cp.observe(api, targets), {}, NOW)
    db.commit()

    rows = {s.client_id: s for s in db.query(ClientStatus).all()}
    assert rows[STATIC].online and rows[STATIC].mac_mismatch and rows[STATIC].latency_ms == 2.0
    assert rows[STATIC].jitter_ms == 0.0
    assert rows[STATIC].offline_since is None and rows[STATIC].last_seen_at is not None
    assert rows[PPP_ON].online and rows[PPP_ON].ip_detected == "10.0.0.50" and not rows[PPP_ON].mac_mismatch
    assert not rows[ROUTED].online and rows[ROUTED].offline_since is not None  # nunca visto
    assert not rows[PPP_OFF].online

    # Siguiente ronda dentro del margen: el estático ya no está en ARP ni responde, sigue en línea.
    later = NOW + timedelta(minutes=1)
    quiet = FakeApi({"/ip/arp/print": []})
    cp.apply(db, ROUTER_ID, targets[:1], cp.observe(quiet, targets[:1]), rows, later)
    assert rows[STATIC].online and rows[STATIC].offline_since is None

    # Pasado el margen: fuera de línea desde esa ronda; la última latencia medida se borra.
    gone = NOW + timedelta(minutes=5)
    cp.apply(db, ROUTER_ID, targets[:1], cp.observe(quiet, targets[:1]), rows, gone)
    assert not rows[STATIC].online and rows[STATIC].offline_since == gone
    assert rows[STATIC].packet_loss == 100 and rows[STATIC].latency_ms is None and rows[STATIC].jitter_ms is None


def test_ping_without_permission_stops_after_first_attempt():
    class NoPingApi(FakeApi):
        def __call__(self, path, **kwargs):
            if path == "/ping":
                self.pinged.append(kwargs["address"])
                raise RuntimeError("not enough permissions (9)")
            return super().__call__(path, **kwargs)

    api = NoPingApi(TABLES)
    obs = cp.observe(api, [cp.Target(STATIC, ip="192.168.1.10"), cp.Target(ROUTED, ip="172.16.0.5")])
    assert len(api.pinged) == 1
    assert obs[STATIC].online and not obs[STATIC].pinged  # el ARP sigue valiendo


def test_build_targets_uses_static_ip_or_pppoe_user(db):
    static = Client(id=STATIC, full_name="A", cedula="1", address="x", router_id=ROUTER_ID, access_method="static")
    ppp = Client(id=PPP_ON, full_name="B", cedula="2", address="x", router_id=ROUTER_ID, access_method="pppoe")
    bare = Client(id=ROUTED, full_name="C", cedula="3", address="x", router_id=ROUTER_ID, access_method="static")
    db.add_all([static, ppp, bare])
    db.add(StaticIP(client_id=STATIC, ip="192.168.1.10", mac="aa:bb:cc:dd:ee:10", router_id=ROUTER_ID))
    db.add(PPPoESecret(client_id=PPP_ON, ppp_username="juan", ppp_password="x", router_id=ROUTER_ID))
    db.flush()

    targets = build_targets([static, ppp, bare], {})[ROUTER_ID]

    by_id = {t.client_id: t for t in targets}
    assert set(by_id) == {STATIC, PPP_ON}
    assert by_id[STATIC].ip == "192.168.1.10" and by_id[STATIC].expected_mac == "aa:bb:cc:dd:ee:10"
    assert by_id[PPP_ON].ppp_username == "juan"
