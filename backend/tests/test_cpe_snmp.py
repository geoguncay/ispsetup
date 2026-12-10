"""SNMP de los equipos de clientes: detección de fabricante, lecturas, volcado y API."""
# ruff: noqa: F811 -- las fixtures importadas se usan como argumentos de las pruebas.
import uuid
from datetime import datetime, timedelta, timezone

import pytest

from app.models.client import Client
from app.models.client_status import ClientStatus
from app.models.equipment_snmp import EquipmentSnmpSample, EquipmentSnmpStatus
from app.models.inventory import InventoryItem
from app.services.snmp import cpe, store
from app.services.snmp.cpe import SYS_DESCR, SYS_NAME, SYS_OBJECT_ID, SYS_UPTIME, CpeReading
from tests.test_client_documents import (  # noqa: F401  (fixtures reutilizadas)
    TestingSessionLocal,
    api,
    auth,
    client_id,
    setup_db,
)
from tests.test_clients import mock_router_services  # noqa: F401
from app.core.security import hash_password
from app.models.user import User

NOW = datetime(2026, 12, 14, 12, 0, tzinfo=timezone.utc)


@pytest.mark.parametrize("oid,vendor", [
    ("1.3.6.1.4.1.41112.1.4", "ubiquiti"),
    ("1.3.6.1.4.1.10002.1", "ubiquiti"),
    ("1.3.6.1.4.1.14988.1", "mikrotik"),
    ("1.3.6.1.4.1.149880.1", "generic"),
    (None, "generic"),
])
def test_detect_vendor(oid, vendor):
    assert cpe.detect_vendor(oid) == vendor


def test_parse_ubiquiti_reading():
    system = {SYS_OBJECT_ID: "1.3.6.1.4.1.41112.1.4", SYS_DESCR: b"Linux 2.6.32 #1", SYS_NAME: b"NSM5-Jorge",
              SYS_UPTIME: 8640000}
    metrics = {"signal_dbm": -61, "noise_dbm": -95, "ccq": 92, "tx_rate": 43_333_000, "rx_rate": 72_222_000,
               "quality": 88, "capacity": 71, "frequency_mhz": 5780, "ssid": b"AP-Victoria",
               "ap_mac": bytes.fromhex("7483c2ecc49c")}

    r = cpe.parse_reading(system, metrics)

    assert r.vendor == "ubiquiti" and r.sys_name == "NSM5-Jorge" and r.uptime_seconds == 86400
    assert (r.signal_dbm, r.noise_dbm, r.ccq) == (-61, -95, 92)
    assert (r.tx_rate_mbps, r.rx_rate_mbps) == (43.3, 72.2)  # bps, como una LiteBeam M5 real
    assert (r.quality, r.capacity, r.frequency_mhz) == (88, 71, 5780)
    assert r.ssid == "AP-Victoria" and r.ap_mac == "74:83:C2:EC:C4:9C"


def test_parse_mikrotik_reading_and_unassociated_station():
    system = {SYS_OBJECT_ID: "1.3.6.1.4.1.14988.1", SYS_UPTIME: 100}
    r = cpe.parse_reading(system, {"signal_dbm": -70, "tx_rate": 54_000_000, "rx_rate": 0, "ccq": 0})
    assert r.vendor == "mikrotik" and r.signal_dbm == -70 and r.tx_rate_mbps == 54.0
    assert r.rx_rate_mbps is None and r.ccq is None  # 0 = sin dato

    generic = cpe.parse_reading({SYS_OBJECT_ID: "1.3.6.1.4.1.9.1"}, {})
    assert generic.vendor == "generic" and generic.signal_dbm is None


def test_read_falls_back_to_snmp_v1(monkeypatch):
    """airOS 6 (Ubiquiti M) solo responde v1; en v1 una columna inexistente anula el GETNEXT entero."""
    client = cpe.SnmpClient("gigamaxisp")
    calls = []

    async def fake_get(self, ip, oids, version="v2c"):
        calls.append(version)
        if version == "v2c":
            raise cpe.SnmpError("No SNMP response received before timeout")
        return {SYS_OBJECT_ID: "1.3.6.1.4.1.41112.1.4", SYS_NAME: b"Castro Gladys", SYS_UPTIME: 19069400}

    async def fake_next(self, ip, columns, version):
        assert version == "v1"
        if len(columns) > 1 or "capacity" in columns:
            raise cpe.SnmpStatusError("noSuchName")
        [(name, oid)] = columns.items()
        values = {"signal_dbm": -66, "ccq": 99, "tx_rate": 43_333_000}
        return [(oid + ".1", values[name])] if name in values else [(oid, None)]

    class FakeOid(str):
        def __iter__(self):
            return iter(self.split("."))

    async def fake_next_wrapped(self, ip, columns, version):
        return [(FakeOid(o), v) for o, v in await fake_next(self, ip, columns, version)]

    monkeypatch.setattr(cpe.SnmpClient, "get", fake_get)
    monkeypatch.setattr(cpe.SnmpClient, "_next", fake_next_wrapped)

    import asyncio
    r = asyncio.run(client.read("192.168.20.14"))
    client.close()

    assert calls == ["v2c", "v1"] and r.reachable and r.snmp_version == "v1"
    assert (r.signal_dbm, r.ccq, r.tx_rate_mbps, r.capacity) == (-66, 99, 43.3, None)
    assert r.sys_name == "Castro Gladys" and r.uptime_seconds == 190694


@pytest.mark.parametrize("minutes_ago,interval,due", [
    (None, 5, True),     # nunca corrió
    (5, 5, True),
    (4.8, 5, True),      # margen por el desfase de Beat
    (3, 5, False),
    (1, 1, True),
    (0.5, 1, False),
])
def test_round_is_due_according_to_interval(minutes_ago, interval, due):
    last = None if minutes_ago is None else NOW - timedelta(minutes=minutes_ago)
    assert store.is_due(last, interval, NOW) is due


def test_worker_skips_rounds_until_the_interval_passes(monkeypatch):
    from app.workers import cpe_snmp

    db = TestingSessionLocal()
    config = store.SnmpConfig("c", 161, 2, interval_minutes=10)
    monkeypatch.setattr(cpe_snmp.database, "SessionLocal", lambda: db)
    monkeypatch.setattr(store, "load_config", lambda _db: config)
    monkeypatch.setattr(store, "last_round_at", lambda _db: datetime.now(timezone.utc) - timedelta(minutes=3))
    monkeypatch.setattr(store, "load_targets", lambda _db: pytest.fail("no debía sondear"))
    cpe_snmp.poll_cpe_snmp()  # no toca: se omite sin consultar equipos


def test_store_apply_keeps_last_good_reading_and_drops_stale_targets():
    db = TestingSessionLocal()
    cid = uuid.uuid4()
    db.add(Client(id=cid, full_name="A", cedula=str(cid)[:10], address="x", router_id=uuid.uuid4()))
    db.add(EquipmentSnmpStatus(client_id=cid, ip="10.0.0.99", checked_at=NOW))  # IP vieja
    db.commit()

    good = CpeReading(reachable=True, vendor="ubiquiti", signal_dbm=-60, ccq=90, tx_rate_mbps=100.0)
    store.apply(db, {(cid, "10.0.0.5"): good}, NOW)
    db.commit()
    later = NOW + timedelta(minutes=5)
    store.apply(db, {(cid, "10.0.0.5"): CpeReading(reachable=False, error="Sin respuesta SNMP")}, later)
    db.commit()

    [status] = db.query(EquipmentSnmpStatus).filter_by(client_id=cid).all()
    assert status.ip == "10.0.0.5" and not status.reachable and status.error == "Sin respuesta SNMP"
    assert status.signal_dbm == -60 and status.vendor == "ubiquiti"  # última lectura buena
    samples = db.query(EquipmentSnmpSample).filter_by(client_id=cid).all()
    assert len(samples) == 1 and samples[0].signal_dbm == -60 and samples[0].tx_rate_mbps == 100.0
    db.close()


@pytest.fixture
def item_id():
    db = TestingSessionLocal()
    item = InventoryItem(name="NanoStation M5", code="NSM5", category="Antena", quantity=5)
    db.add(item)
    db.commit()
    value = str(item.id)
    db.close()
    return value


@pytest.fixture
def admin_auth(api):
    db = TestingSessionLocal()
    db.add(User(name="Admin", email="adm@test.com", hashed_password=hash_password("admpass12345"), role="admin", active=True))
    db.commit()
    db.close()
    token = api.post("/api/auth/login", json={"email": "adm@test.com", "password": "admpass12345"}).json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


def _enable_snmp(api, auth, **extra):
    return api.put("/api/settings/system/snmp", headers=auth,
                   json={"snmp_enabled": True, "snmp_community": "lectura", **extra})


def test_snmp_settings_require_community_and_hide_it(api, admin_auth, auth):
    assert _enable_snmp(api, auth).status_code == 403  # solo admin
    auth = admin_auth
    r = api.put("/api/settings/system/snmp", headers=auth, json={"snmp_enabled": True})
    assert r.status_code == 400

    r = _enable_snmp(api, auth, snmp_port=1161)
    assert r.status_code == 200, r.text
    assert r.json() == {"snmp_enabled": True, "snmp_community_set": True, "snmp_port": 1161,
                        "snmp_timeout_seconds": 2, "snmp_interval_minutes": 5}

    r = api.put("/api/settings/system/snmp", headers=auth, json={"snmp_interval_minutes": 2})
    assert r.json()["snmp_interval_minutes"] == 2 and r.json()["snmp_community_set"] is True
    assert api.put("/api/settings/system/snmp", headers=auth, json={"snmp_interval_minutes": 0}).status_code == 422

    system = api.get("/api/settings/system", headers=auth).json()
    assert system["snmp"]["snmp_community_set"] is True and "lectura" not in str(system)

    db = TestingSessionLocal()
    config = store.load_config(db)
    db.close()
    assert config.community == "lectura" and config.port == 1161 and config.interval_minutes == 2


def test_snmp_test_endpoint_reads_the_device(api, admin_auth, monkeypatch):
    auth = admin_auth
    _enable_snmp(api, auth)
    seen = {}

    async def fake_read_many(self, ips, concurrency=32):
        seen["community"] = self.auth.communityName
        return {ip: CpeReading(reachable=True, vendor="ubiquiti", signal_dbm=-58) for ip in ips}

    monkeypatch.setattr(cpe.SnmpClient, "read_many", fake_read_many)
    r = api.post("/api/settings/system/snmp/test", headers=auth, json={"ip": "192.168.20.18"})
    assert r.status_code == 200, r.text
    assert r.json()["reachable"] is True and r.json()["signal_dbm"] == -58
    assert str(seen["community"]) == "lectura"

    assert api.post("/api/settings/system/snmp/test", headers=auth, json={"ip": "x"}).status_code == 400


def test_equipment_snmp_flag_targets_and_client_endpoint(api, auth, client_id, item_id):
    r = api.put(f"/api/clients/{client_id}", headers=auth, json={"inventory_items": [
        {"inventory_item_id": item_id, "uses_client_ip": True, "snmp_enabled": True},
        {"inventory_item_id": item_id, "ip_address": "192.168.1.1"},  # router del cliente: sin SNMP
    ]})
    assert r.status_code == 200, r.text
    assert [eq["snmp_enabled"] for eq in r.json()["inventory_items"]] == [True, False]

    db = TestingSessionLocal()
    cid = uuid.UUID(client_id)
    assert store.load_targets(db) == {(cid, "192.168.10.10")}
    store.apply(db, {(cid, "192.168.10.10"): CpeReading(reachable=True, vendor="ubiquiti", signal_dbm=-63)},
                datetime.now(timezone.utc))
    db.commit()
    db.close()

    body = api.get(f"/api/clients/{client_id}/equipment-snmp", headers=auth).json()
    [device] = body["devices"]
    assert device["ip"] == "192.168.10.10" and device["item_name"] == "NanoStation M5"
    assert device["status"]["reachable"] is True and device["status"]["signal_dbm"] == -63
    assert len(device["samples"]) == 1 and device["samples"][0]["signal_dbm"] == -63
    assert api.get(f"/api/clients/{client_id}/equipment-snmp?range=1y", headers=auth).status_code == 400


def test_pppoe_equipment_uses_the_session_ip():
    db = TestingSessionLocal()
    cid = uuid.uuid4()
    client = Client(id=cid, full_name="P", cedula=str(cid)[:10], address="x", router_id=uuid.uuid4(),
                    access_method="pppoe")
    db.add(client)
    db.add(ClientStatus(client_id=cid, online=True, ip_detected="10.0.0.50", checked_at=NOW))
    db.flush()

    class Item:
        uses_client_ip, ip_address = True, None

    assert store.equipment_ip(Item(), client) == "10.0.0.50"
    db.close()
