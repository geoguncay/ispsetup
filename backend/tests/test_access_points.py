"""Pruebas del módulo Dispositivos → APs (PtP/PtMP), monitoreo SNMP y ajuste de activación."""
from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core import database as db_module
from app.core.database import Base
from app.core.deps import get_db
from app.core.security import hash_password
from app.main import app
from app.models.ap_monitoring import AccessPointOutage, AccessPointSnmpStatus
from app.models.audit_log import AuditLog
from app.models.site import Site
from app.models.user import User
from app.services.snmp import ap_store
from app.services.snmp.ap import ApReading, parse_ap_reading, pick_primary_interface
from app.services.snmp.cpe import SYS_DESCR, SYS_NAME, SYS_OBJECT_ID, SYS_UPTIME

engine_test = create_engine(
    "sqlite://",
    connect_args={"check_same_thread": False},
    poolclass=StaticPool,
)
TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine_test)


def override_get_db():
    db = TestingSessionLocal()
    try:
        yield db
    finally:
        db.close()


def _make_redis_mock() -> AsyncMock:
    mock = AsyncMock()
    mock.setex = AsyncMock(return_value=True)
    mock.get = AsyncMock(return_value=None)
    mock.delete = AsyncMock(return_value=True)
    return mock


@pytest.fixture(autouse=True)
def setup_db(monkeypatch):
    monkeypatch.setattr(db_module, "engine", engine_test)
    monkeypatch.setattr(db_module, "SessionLocal", TestingSessionLocal)
    monkeypatch.setattr("app.api.auth.sessions_client", _make_redis_mock())

    Base.metadata.create_all(bind=engine_test)
    db = TestingSessionLocal()
    db.add(User(
        name="Admin Test", email="admin@aptest.com", hashed_password=hash_password("adminpass123"),
        role="admin", active=True,
    ))
    db.add(User(
        name="Tech Test", email="tech@aptest.com", hashed_password=hash_password("techpass123"),
        role="technician", active=True,
    ))
    db.add(Site(name="Cerro Norte", latitude=-0.12, longitude=-78.45))
    db.commit()
    db.close()
    yield
    Base.metadata.drop_all(bind=engine_test)


@pytest.fixture
def client():
    app.dependency_overrides[get_db] = override_get_db
    with TestClient(app) as c:
        yield c
    app.dependency_overrides.clear()


def _login(client: TestClient, email: str, password: str) -> dict[str, str]:
    res = client.post("/api/auth/login", json={"email": email, "password": password})
    return {"Authorization": f"Bearer {res.json()['access_token']}"}


def test_device_modules_setting_toggle_and_permissions(client: TestClient):
    admin_h = _login(client, "admin@aptest.com", "adminpass123")
    tech_h = _login(client, "tech@aptest.com", "techpass123")

    # APs apagado y Balanceadores activo por defecto; legible por cualquier usuario autenticado
    r = client.get("/api/settings/devices", headers=tech_h)
    assert r.status_code == 200 and r.json() == {
        "devices_aps_enabled": False,
        "devices_load_balancers_enabled": True,
    }

    # Solo admin puede cambiarlos
    assert client.put("/api/settings/system/devices", headers=tech_h, json={"devices_aps_enabled": True}).status_code == 403

    enabled = client.put(
        "/api/settings/system/devices",
        headers=admin_h,
        json={"devices_aps_enabled": True, "devices_load_balancers_enabled": False},
    )
    expected = {"devices_aps_enabled": True, "devices_load_balancers_enabled": False}
    assert enabled.status_code == 200 and enabled.json() == expected
    assert client.get("/api/settings/devices", headers=tech_h).json() == expected
    assert client.get("/api/settings/system", headers=admin_h).json()["devices"] == expected


def test_ptmp_and_ptp_crud_unified_with_radio_map(client: TestClient):
    admin_h = _login(client, "admin@aptest.com", "adminpass123")
    tech_h = _login(client, "tech@aptest.com", "techpass123")

    # Crear AP PtMP sin coordenadas (válido en Dispositivos, no rompe el mapa)
    ap_no_coords = client.post("/api/access-points", headers=tech_h, json={
        "name": "Sector Oeste",
        "link_mode": "ptmp",
        "ip": "10.20.0.10",
        "vendor": "ubiquiti",
        "model": "Rocket 5AC Lite",
        "frequency_mhz": 5740,
        "channel_width_mhz": 20,
        "snmp_community": "secreto-ap",
    })
    assert ap_no_coords.status_code == 201, ap_no_coords.text
    ap1 = ap_no_coords.json()
    assert ap1["snmp_community_set"] is True
    assert "secreto-ap" not in str(ap1)
    assert ap1["link_mode"] == "ptmp"

    # Crear enlace PtP con coordenadas -> aparece en /api/access-points y en /api/map/access-points
    ptp_res = client.post("/api/access-points/ptp", headers=tech_h, json={
        "ap": {"name": "PtP Cerro A", "ip": "10.20.1.1", "latitude": -0.1, "longitude": -78.4},
        "station": {"name": "PtP Cerro B", "ip": "10.20.1.2", "latitude": -0.2, "longitude": -78.5},
        "vendor": "ubiquiti",
        "frequency_mhz": 5800,
        "channel_width_mhz": 40,
        "ssid": "ENLACE-AB",
    })
    assert ptp_res.status_code == 201, ptp_res.text
    ptp = ptp_res.json()
    assert ptp["ap"]["link_mode"] == "ptp" and ptp["ap"]["role"] == "ap"
    assert ptp["station"]["link_mode"] == "ptp" and ptp["station"]["role"] == "station"
    assert ptp["ap"]["peer"]["id"] == ptp["station"]["id"]
    assert ptp["station"]["peer"]["id"] == ptp["ap"]["id"]

    # Listado en Dispositivos devuelve los 3; en Mapa solo los 2 con coordenadas
    assert len(client.get("/api/access-points", headers=tech_h).json()) == 3
    assert len(client.get("/api/access-points?link_mode=ptp", headers=tech_h).json()) == 2
    assert len(client.get("/api/map/access-points", headers=tech_h).json()) == 2
    assert len(client.get("/api/map/links", headers=tech_h).json()) == 1

    # Editar y limpiar community personalizada
    upd = client.put(f"/api/access-points/{ap1['id']}", headers=tech_h, json={
        "name": "Sector Oeste 1", "snmp_community": "", "latitude": -0.15, "longitude": -78.45,
    })
    assert upd.status_code == 200
    assert upd.json()["snmp_community_set"] is False
    assert len(client.get("/api/map/access-points", headers=tech_h).json()) == 3

    # Desactivar (soft delete solo admin) y reactivar
    assert client.delete(f"/api/access-points/{ap1['id']}", headers=tech_h).status_code == 403
    assert client.delete(f"/api/access-points/{ap1['id']}", headers=admin_h).status_code == 204
    assert len(client.get("/api/access-points", headers=admin_h).json()) == 2
    assert len(client.get("/api/access-points?include_inactive=true", headers=admin_h).json()) == 3
    assert len(client.get("/api/map/access-points", headers=admin_h).json()) == 2

    react = client.post(f"/api/access-points/{ap1['id']}/reactivate", headers=admin_h)
    assert react.status_code == 200 and react.json()["active"] is True

    # Eliminación definitiva exige confirmación exacta del nombre
    bad_del = client.delete(
        f"/api/access-points/{ap1['id']}", headers=admin_h,
        params={"delete_historical_data": True, "confirmation": "mal"},
    )
    assert bad_del.status_code == 400
    ok_del = client.delete(
        f"/api/access-points/{ap1['id']}", headers=admin_h,
        params={"delete_historical_data": True, "confirmation": "Sector Oeste 1"},
    )
    assert ok_del.status_code == 204
    assert client.get(f"/api/access-points/{ap1['id']}", headers=admin_h).status_code == 404


def test_parse_ap_reading_and_interface_picker():
    system = {
        SYS_OBJECT_ID: "1.3.6.1.4.1.41112.1.4",
        SYS_DESCR: b"Linux 3.3.8 #1 WA.v8.7.1",
        SYS_NAME: b"AP-Sector-1",
        SYS_UPTIME: 360000,
    }
    metrics = {
        "ssid": b"ISP-NORTE",
        "mac": bytes.fromhex("7483c2ecc49c"),
        "noise_dbm": -94,
        "frequency_mhz": 5760,
        "channel_width_mhz": 20,
        "airmax_quality": 90,
        "airmax_capacity": 78,
    }
    stations = [
        {"mac": "AA:BB:CC:DD:EE:01", "name": "CPE-1", "signal_dbm": -60.0, "ccq": 95.0},
        {"mac": "AA:BB:CC:DD:EE:02", "name": "CPE-2", "signal_dbm": -66.0, "ccq": 89.0},
    ]
    r = parse_ap_reading(system, metrics, stations=stations, cpu_loads=[22.0, 28.0], if_octets=(1000, 2000))
    assert r.vendor_detected == "ubiquiti"
    assert r.firmware == "WA.v8.7.1"
    assert r.uptime_seconds == 3600
    assert r.cpu_load == 25.0
    assert r.connected_stations == 2
    assert r.signal_dbm == -63.0  # promedio de estaciones
    assert r.ccq == 92.0
    assert r.ssid_detected == "ISP-NORTE" and r.mac_detected == "74:83:C2:EC:C4:9C"

    best_in, best_out = pick_primary_interface(
        {"1": b"lo", "2": b"eth0", "3": b"ath0"},
        {"1": 999999, "2": 5000, "3": 12000},
        {"1": 999999, "2": 6000, "3": 15000},
    )
    assert (best_in, best_out) == (12000, 15000)


def test_poll_on_demand_stats_outages_and_throughput(client: TestClient, monkeypatch):
    tech_h = _login(client, "tech@aptest.com", "techpass123")
    ap_id = client.post("/api/access-points", headers=tech_h, json={
        "name": "AP Sur", "ip": "10.30.0.5", "snmp_community": "public",
    }).json()["id"]

    t0 = datetime.now(UTC) - timedelta(minutes=15)
    t1 = t0 + timedelta(minutes=5)
    t2 = t1 + timedelta(minutes=5)
    t3 = t2 + timedelta(minutes=5)

    db = TestingSessionLocal()
    uid = uuid.UUID(ap_id)
    # 1. Online inicial con octetos base
    r0 = ApReading(
        reachable=True, status="online", vendor_detected="ubiquiti", signal_dbm=-61.0, noise_dbm=-95.0,
        ccq=94.0, connected_stations=12, if_in_octets=1_000_000, if_out_octets=2_000_000,
        stations=[{"mac": "11:22:33:44:55:66", "name": "Cliente 1", "signal_dbm": -61.0, "ccq": 94.0}],
    )
    tr0 = ap_store.apply_ap_readings(db, {uid: r0}, t0)
    db.commit()
    assert tr0 == []

    # 2. Online con delta de tráfico (300 s después: +3_000_000 bytes in -> 80_000 bps)
    r1 = ApReading(
        reachable=True, status="online", vendor_detected="ubiquiti", signal_dbm=-63.0, noise_dbm=-95.0,
        ccq=92.0, connected_stations=14, if_in_octets=4_000_000, if_out_octets=8_000_000,
    )
    ap_store.apply_ap_readings(db, {uid: r1}, t1)
    db.commit()
    st = db.get(AccessPointSnmpStatus, uid)
    assert st.rx_bps == 80_000.0 and st.tx_bps == 160_000.0

    # 3. Cae a offline -> abre outage y genera transición
    r2 = ApReading(reachable=False, status="offline", error="Sin respuesta SNMP")
    tr2 = ap_store.apply_ap_readings(db, {uid: r2}, t2)
    db.commit()
    ap_store.log_ap_transitions(db, tr2)
    assert tr2 and tr2[0][1] == "offline"
    assert db.query(AccessPointOutage).filter_by(ap_id=uid, ended_at=None).count() == 1

    # 4. Vuelve a online -> cierra outage con 300s de duración
    r3 = ApReading(reachable=True, status="online", vendor_detected="ubiquiti", signal_dbm=-60.0, ccq=96.0, connected_stations=10)
    tr3 = ap_store.apply_ap_readings(db, {uid: r3}, t3)
    db.commit()
    ap_store.log_ap_transitions(db, tr3)
    assert tr3 and tr3[0][1] == "online"
    [outage] = db.query(AccessPointOutage).filter_by(ap_id=uid).all()
    assert outage.duration_seconds == 300
    assert db.query(AuditLog).filter_by(entity_type="AccessPoint", entity_id=ap_id).count() >= 2
    db.close()

    # Stats API
    stats = client.get(f"/api/access-points/{ap_id}/stats?range=24h", headers=tech_h)
    assert stats.status_code == 200, stats.text
    sdata = stats.json()
    assert sdata["summary"]["availability_pct"] == 75.0  # 3 de 4 muestras online
    assert sdata["summary"]["max_stations"] == 14
    assert sdata["summary"]["outages_count"] == 1
    assert sdata["summary"]["total_downtime_seconds"] == 300
    assert len(sdata["samples"]) == 4

    # On-demand poll endpoint
    async def fake_poll(targets, concurrency=1):
        return {t.ap_id: ApReading(reachable=True, status="online", vendor_detected="mikrotik", signal_dbm=-59.0, ccq=98.0, connected_stations=15) for t in targets}

    monkeypatch.setattr(ap_store, "poll_targets_async", fake_poll)
    polled = client.post(f"/api/access-points/{ap_id}/poll", headers=tech_h)
    assert polled.status_code == 200
    assert polled.json()["monitoring"]["signal_dbm"] == -59.0
    assert polled.json()["monitoring"]["connected_stations"] == 15

    # History API
    hist = client.get(f"/api/access-points/{ap_id}/history", headers=tech_h)
    assert hist.status_code == 200 and len(hist.json()) >= 3


def test_worker_skips_when_aps_module_disabled(monkeypatch):
    from app.workers import ap_snmp as ap_worker

    db = TestingSessionLocal()
    monkeypatch.setattr(ap_worker.database, "SessionLocal", lambda: db)
    monkeypatch.setattr(ap_store, "load_ap_targets", lambda _db: pytest.fail("no debía sondear con el módulo apagado"))
    ap_worker.poll_ap_snmp()


def test_client_access_point_assignment_syncs_with_map_and_ap_detail(client: TestClient, monkeypatch):
    from app.api import clients as clients_api
    from app.models.router import Router

    monkeypatch.setattr(clients_api, "sync_ip_in_address_list", lambda *a, **kw: None)
    monkeypatch.setattr(clients_api, "sync_client_queue", lambda *a, **kw: None)
    monkeypatch.setattr(clients_api, "remove_ip_from_address_list", lambda *a, **kw: None)
    monkeypatch.setattr(clients_api, "remove_client_queue", lambda *a, **kw: None)

    db = TestingSessionLocal()
    r = Router(name="R-Radio", ip="10.10.0.1", api_port=8728, api_username="a", password_enc="x", active=True)
    db.add(r)
    db.commit()
    router_id = str(r.id)
    db.close()

    tech_h = _login(client, "tech@aptest.com", "techpass123")
    ap1 = client.post("/api/access-points", headers=tech_h, json={
        "name": "Sector Norte", "link_mode": "ptmp", "router_id": router_id, "latitude": -0.1, "longitude": -78.4,
    }).json()
    ap2 = client.post("/api/access-points", headers=tech_h, json={
        "name": "Sector Sur", "link_mode": "ptmp", "router_id": router_id, "latitude": -0.2, "longitude": -78.5,
    }).json()

    created = client.post("/api/clients", headers=tech_h, json={
        "last_name": "Perez",
        "first_name": "Juan",
        "cedula": "1710034065",
        "address": "Av. Principal 123",
        "email": "juan@example.com",
        "router_id": router_id,
        "medium": "radio",
        "access_method": "static",
        "ip": "192.168.50.10",
        "access_point_id": ap1["id"],
    })
    assert created.status_code == 201, created.text
    cdata = created.json()
    assert cdata["access_point_id"] == ap1["id"] and cdata["access_point_name"] == "Sector Norte"

    # El enlace se sincroniza en el mapa y el cliente aparece en el detalle del AP
    links = client.get("/api/map/links", headers=tech_h).json()
    assert any(
        lnk["source_type"] == "ap" and lnk["source_id"] == ap1["id"] and lnk["target_id"] == cdata["id"]
        for lnk in links
    )
    ap1_detail = client.get(f"/api/access-points/{ap1['id']}", headers=tech_h).json()
    assert [c["id"] for c in ap1_detail["linked_clients"]] == [cdata["id"]]

    # Filtro por access_point_id en GET /api/clients
    filtered = client.get(f"/api/clients?access_point_id={ap1['id']}", headers=tech_h).json()
    assert filtered["total"] == 1 and filtered["items"][0]["id"] == cdata["id"]

    # Reasignar al segundo AP actualiza el enlace
    moved = client.put(f"/api/clients/{cdata['id']}", headers=tech_h, json={"access_point_id": ap2["id"]})
    assert moved.status_code == 200 and moved.json()["access_point_name"] == "Sector Sur"
    ap1_after = client.get(f"/api/access-points/{ap1['id']}", headers=tech_h).json()
    ap2_after = client.get(f"/api/access-points/{ap2['id']}", headers=tech_h).json()
    assert ap1_after["linked_clients"] == []
    assert [c["id"] for c in ap2_after["linked_clients"]] == [cdata["id"]]

    # Cambiar el medio a fibra limpia el AP y quita el enlace
    to_fiber = client.put(f"/api/clients/{cdata['id']}", headers=tech_h, json={"medium": "fiber"})
    assert to_fiber.status_code == 200 and to_fiber.json()["access_point_id"] is None
    assert client.get(f"/api/access-points/{ap2['id']}", headers=tech_h).json()["linked_clients"] == []
