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
    from app.api.clients import crud as clients_api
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


def test_station_matching_and_linking_from_ap_stations(client: TestClient):
    from app.models.client import Client
    from app.models.client_inventory import ClientInventoryItem
    from app.models.client_status import ClientStatus
    from app.models.inventory import InventoryItem
    from app.models.map_topology import MapAccessPoint, MapLink
    from app.models.router import Router
    from app.models.static_ip import StaticIP

    tech_h = _login(client, "tech@aptest.com", "techpass123")

    db = TestingSessionLocal()
    r = Router(name="R-Sta", ip="10.20.0.1", api_port=8728, api_username="a", password_enc="x", active=True)
    db.add(r)
    db.flush()

    ap1 = MapAccessPoint(name="AP Principal", link_mode="ptmp", role="ap", router_id=r.id, ip="10.20.0.10", active=True)
    ap2 = MapAccessPoint(name="AP Secundario", link_mode="ptmp", role="ap", router_id=r.id, ip="10.20.0.11", active=True)
    db.add_all([ap1, ap2])
    db.flush()

    # 1. Cliente sin AP, coincide por StaticIP (debe ser linkable)
    c_static = Client(
        full_name="Quiroga Celio", last_name="Quiroga", first_name="Celio",
        cedula="0101010101", address="Calle 1", router_id=r.id, medium="unspecified", active=True,
    )
    # 2. Cliente sin AP, coincide por IP de equipo asignado (debe ser linkable)
    c_equip = Client(
        full_name="Montesdeoca Jorge", last_name="Montesdeoca", first_name="Jorge",
        cedula="0101010102", address="Calle 2", router_id=r.id, medium="radio", active=True,
    )
    # 3. Cliente sin AP, coincide por IP detectada (debe ser linkable)
    c_detected = Client(
        full_name="Lopez Ana", last_name="Lopez", first_name="Ana",
        cedula="0101010103", address="Calle 3", router_id=r.id, medium="radio", active=True,
    )
    # 4. Cliente ya vinculado a ESTE AP (linked_here)
    c_here = Client(
        full_name="Castro Gladys", last_name="Castro", first_name="Gladys",
        cedula="0101010104", address="Calle 4", router_id=r.id, medium="radio", access_point_id=ap1.id, active=True,
    )
    # 5. Cliente ya vinculado a OTRO AP (linked_other -> NO se puede vincular)
    c_other = Client(
        full_name="Mendoza Luis", last_name="Mendoza", first_name="Luis",
        cedula="0101010105", address="Calle 5", router_id=r.id, medium="radio", access_point_id=ap2.id, active=True,
    )
    db.add_all([c_static, c_equip, c_detected, c_here, c_other])
    db.flush()

    inv_item = InventoryItem(name="LiteBeam 5AC", code="LBE-5AC", category="antenna", quantity=10)
    db.add(inv_item)
    db.flush()

    db.add_all([
        StaticIP(client_id=c_static.id, router_id=r.id, ip="192.168.20.15"),
        ClientInventoryItem(client_id=c_equip.id, inventory_item_id=inv_item.id, ip_address="192.168.20.18", uses_client_ip=False),
        ClientStatus(client_id=c_detected.id, router_id=r.id, online=True, ip_detected="192.168.20.22", checked_at=datetime.now(UTC)),
        StaticIP(client_id=c_here.id, router_id=r.id, ip="192.168.20.14"),
        StaticIP(client_id=c_other.id, router_id=r.id, ip="192.168.20.30"),
    ])
    db.add(AccessPointSnmpStatus(
        ap_id=ap1.id,
        status="online",
        reachable=True,
        checked_at=datetime.now(UTC),
        stations_json=[
            {"mac": "AA:01", "name": "Sta Static", "ip": "192.168.20.15", "signal_dbm": -60},
            {"mac": "AA:02", "name": "Sta Equip", "ip": "192.168.20.18", "signal_dbm": -62},
            {"mac": "AA:03", "name": "Sta Detected", "ip": "192.168.20.22", "signal_dbm": -64},
            {"mac": "AA:04", "name": "Sta Here", "ip": "192.168.20.14", "signal_dbm": -58},
            {"mac": "AA:05", "name": "Sta Other", "ip": "192.168.20.30", "signal_dbm": -66},
            {"mac": "AA:06", "name": "Sta Unknown", "ip": "192.168.20.99", "signal_dbm": -70},
            {"mac": "AA:07", "name": "Sta NoIp", "ip": "0.0.0.0", "signal_dbm": -71},
        ],
    ))
    db.commit()
    ap1_id, ap2_id = str(ap1.id), str(ap2.id)
    c_static_id, c_equip_id, c_detected_id, c_here_id, c_other_id = (
        str(c_static.id), str(c_equip.id), str(c_detected.id), str(c_here.id), str(c_other.id)
    )
    db.close()

    detail = client.get(f"/api/access-points/{ap1_id}", headers=tech_h)
    assert detail.status_code == 200, detail.text
    by_mac = {s["mac"]: s for s in detail.json()["stations"]}

    assert by_mac["AA:01"]["link_status"] == "linkable"
    assert by_mac["AA:01"]["matched_client"]["client_id"] == c_static_id
    assert by_mac["AA:01"]["matched_client"]["ip_source"] == "static_ip"

    assert by_mac["AA:02"]["link_status"] == "linkable"
    assert by_mac["AA:02"]["matched_client"]["client_id"] == c_equip_id
    assert by_mac["AA:02"]["matched_client"]["ip_source"] == "equipment"

    assert by_mac["AA:03"]["link_status"] == "linkable"
    assert by_mac["AA:03"]["matched_client"]["client_id"] == c_detected_id
    assert by_mac["AA:03"]["matched_client"]["ip_source"] == "detected"

    assert by_mac["AA:04"]["link_status"] == "linked_here"
    assert by_mac["AA:04"]["matched_client"]["client_id"] == c_here_id

    assert by_mac["AA:05"]["link_status"] == "linked_other"
    assert by_mac["AA:05"]["matched_client"]["current_ap_id"] == ap2_id
    assert by_mac["AA:05"]["matched_client"]["current_ap_name"] == "AP Secundario"

    assert by_mac["AA:06"]["link_status"] == "no_match"
    assert by_mac["AA:06"]["matched_client"] is None

    assert by_mac["AA:07"]["link_status"] == "no_ip"
    assert by_mac["AA:07"]["matched_client"] is None

    # Rechazar si la IP no coincide con la del cliente
    bad_ip = client.post(
        f"/api/access-points/{ap1_id}/stations/link",
        headers=tech_h,
        json={"client_id": c_static_id, "station_ip": "192.168.20.18"},
    )
    assert bad_ip.status_code == 400

    # Rechazar si la IP no está en las estaciones del AP
    missing_sta = client.post(
        f"/api/access-points/{ap1_id}/stations/link",
        headers=tech_h,
        json={"client_id": c_static_id, "station_ip": "192.168.20.200"},
    )
    assert missing_sta.status_code == 400

    # Rechazar si el cliente ya está asociado a este AP o a otro AP
    dup_here = client.post(
        f"/api/access-points/{ap1_id}/stations/link",
        headers=tech_h,
        json={"client_id": c_here_id, "station_ip": "192.168.20.14"},
    )
    assert dup_here.status_code == 409

    dup_other = client.post(
        f"/api/access-points/{ap1_id}/stations/link",
        headers=tech_h,
        json={"client_id": c_other_id, "station_ip": "192.168.20.30"},
    )
    assert dup_other.status_code == 409

    # Vinculación individual válida (StaticIP) -> actualiza access_point_id, medium='radio' y MapLink
    linked_one = client.post(
        f"/api/access-points/{ap1_id}/stations/link",
        headers=tech_h,
        json={"client_id": c_static_id, "station_ip": "192.168.20.15"},
    )
    assert linked_one.status_code == 200, linked_one.text
    by_mac_after = {s["mac"]: s for s in linked_one.json()["stations"]}
    assert by_mac_after["AA:01"]["link_status"] == "linked_here"

    db = TestingSessionLocal()
    c_refreshed = db.get(Client, uuid.UUID(c_static_id))
    assert str(c_refreshed.access_point_id) == ap1_id
    assert c_refreshed.medium == "radio"
    assert db.query(MapLink).filter(
        MapLink.source_type == "ap",
        MapLink.source_id == uuid.UUID(ap1_id),
        MapLink.target_type == "client",
        MapLink.target_id == uuid.UUID(c_static_id),
    ).count() == 1
    db.close()

    # Vinculación masiva vincula solo los 2 restantes elegibles (c_equip y c_detected)
    bulk = client.post(f"/api/access-points/{ap1_id}/stations/link-all", headers=tech_h)
    assert bulk.status_code == 200, bulk.text
    bdata = bulk.json()
    assert bdata["linked_count"] == 2
    assert set(bdata["linked_client_ids"]) == {c_equip_id, c_detected_id}
    final_by_mac = {s["mac"]: s for s in bdata["detail"]["stations"]}
    assert final_by_mac["AA:02"]["link_status"] == "linked_here"
    assert final_by_mac["AA:03"]["link_status"] == "linked_here"
    # El de otro AP sigue intacto
    assert final_by_mac["AA:05"]["link_status"] == "linked_other"


def test_ubnt_station_parser_and_cpe_ccq_fallback(client: TestClient):
    from app.models.client import Client
    from app.models.equipment_snmp import EquipmentSnmpStatus
    from app.models.map_topology import MapAccessPoint
    from app.models.router import Router
    from app.models.static_ip import StaticIP
    from app.services.snmp.ap import _parse_ubnt_stations

    # 1. Parser Ubiquiti: ubntStaConnTime en TimeTicks (1/100 s), ccq=333 (airOS AC) -> None, capacidad kbps -> Mbps
    parsed = _parse_ubnt_stations({
        "1": {
            "mac": b"\x74\xac\xb9\xf8\xec\x57",
            "name": b"Castro Gladys",
            "signal_dbm": -65,
            "noise_dbm": -95,
            "distance_m": 900,
            "ccq": 333,
            "ip": b"\xc0\xa8\x14\x0e",
            "tx_rate": 72200000,
            "rx_rate": 52000000,
            "uptime_ticks": 37079300,
            "tx_capacity": 55465,
            "rx_capacity": 51350,
        },
        "2": {
            "mac": b"\x24\x5a\x4c\xd0\x3d\x45",
            "name": b"Quiroga Celio",
            "signal_dbm": -81,
            "ccq": 90,
            "ip": b"\xc0\xa8\x14\x0f",
            "uptime_ticks": 1771800,
        },
    })
    by_name = {s["name"]: s for s in parsed}
    assert by_name["Castro Gladys"]["ccq"] is None
    assert by_name["Castro Gladys"]["uptime_seconds"] == 370793
    assert by_name["Castro Gladys"]["tx_capacity_mbps"] == 55.5
    assert by_name["Castro Gladys"]["rx_capacity_mbps"] == 51.4
    assert by_name["Quiroga Celio"]["ccq"] == 90.0
    assert by_name["Quiroga Celio"]["uptime_seconds"] == 17718

    # 2. En GET /api/access-points/{id}, si la estación no trae CCQ del AP, toma el CCQ del CPE (EquipmentSnmpStatus)
    tech_h = _login(client, "tech@aptest.com", "techpass123")
    db = TestingSessionLocal()
    r = Router(name="R-CCQ", ip="10.30.0.1", api_port=8728, api_username="a", password_enc="x", active=True)
    db.add(r)
    db.flush()
    ap = MapAccessPoint(name="GEO AC", link_mode="ptmp", role="ap", router_id=r.id, ip="192.168.20.6", active=True)
    db.add(ap)
    db.flush()
    cl = Client(
        full_name="Castro Gladys", last_name="Castro", first_name="Gladys",
        cedula="0202020202", address="Av 1", router_id=r.id, medium="radio", access_point_id=ap.id, active=True,
    )
    db.add(cl)
    db.flush()
    db.add(StaticIP(client_id=cl.id, router_id=r.id, ip="192.168.20.14"))
    db.add(EquipmentSnmpStatus(
        client_id=cl.id, ip="192.168.20.14", reachable=True, vendor="ubiquiti",
        signal_dbm=-65.0, ccq=99.0, checked_at=datetime.now(UTC),
    ))
    db.add(AccessPointSnmpStatus(
        ap_id=ap.id, status="online", reachable=True, checked_at=datetime.now(UTC),
        stations_json=parsed,
    ))
    db.commit()
    ap_id = str(ap.id)
    db.close()

    res = client.get(f"/api/access-points/{ap_id}", headers=tech_h)
    assert res.status_code == 200, res.text
    res_by_name = {s["name"]: s for s in res.json()["stations"]}
    assert res_by_name["Castro Gladys"]["ccq"] == 99.0
    assert res_by_name["Castro Gladys"]["ccq_source"] == "cpe"
    assert res_by_name["Quiroga Celio"]["ccq"] == 90.0
    assert res_by_name["Quiroga Celio"]["ccq_source"] == "ap"


def test_probe_access_point_autofill(client: TestClient, monkeypatch):
    from app.api import access_points_api

    tech_h = _login(client, "tech@aptest.com", "techpass123")

    # Sin community global ni personalizada -> 400 claro
    no_comm = client.post("/api/access-points/probe", headers=tech_h, json={"ip": "192.168.20.6"})
    assert no_comm.status_code == 400

    # Mockear SNMP y TCP para validar respuesta completa de autocompletado
    async def fake_read_ap(self, ip, probe_port=None, *, include_stations=True):
        assert include_stations is False
        return ApReading(
            reachable=True,
            status="online",
            vendor_detected="ubiquiti",
            model_detected="LiteAP AC",
            sys_name="Sector Norte",
            firmware="WA.v8.7.22",
            ssid_detected="ISP-NORTE",
            mac_detected="B4:FB:E4:BA:95:81",
            frequency_mhz=5800,
            channel_width_mhz=20,
            connected_stations=7,
            signal_dbm=-64.0,
            snmp_version="v1",
        )

    async def fake_tcp(ip, port, timeout=1.0):
        return port == 443

    monkeypatch.setattr(access_points_api.ApSnmpClient, "read_ap", fake_read_ap)
    monkeypatch.setattr(access_points_api, "tcp_probe", fake_tcp)

    ok = client.post(
        "/api/access-points/probe",
        headers=tech_h,
        json={"ip": "192.168.20.6", "snmp_community": "public"},
    )
    assert ok.status_code == 200, ok.text
    data = ok.json()
    assert data["reachable"] is True
    assert data["vendor"] == "ubiquiti"
    assert data["model"] == "LiteAP AC"
    assert data["sys_name"] == "Sector Norte"
    assert data["ssid"] == "ISP-NORTE"
    assert data["mac_address"] == "B4:FB:E4:BA:95:81"
    assert data["frequency_mhz"] == 5800
    assert data["channel_width_mhz"] == 20
    assert data["web_https"] is True
    assert data["web_port"] == 443


def test_walk_table_multi_varbind_and_resilience(monkeypatch):
    import asyncio

    from app.services.snmp.ap import _SNMP_VERSION_CACHE, ApSnmpClient
    from app.services.snmp.cpe import SnmpError, SnmpStatusError

    _SNMP_VERSION_CACHE.clear()

    def _oid(s: str) -> tuple[int, ...]:
        return tuple(int(p) for p in s.split("."))

    # 1. Multi-varbind walk lee varias columnas por fila y conserva las filas si el paso final
    #    devuelve SnmpError (comportamiento real de airOS al superar la última estación).
    client_snmp = ApSnmpClient.__new__(ApSnmpClient)
    client_snmp.timeout = 2
    client_snmp.retries = 1
    calls = []

    async def fake_next(ip, columns, version):
        calls.append(dict(columns))
        if len(calls) == 1:
            return [
                (_oid("1.3.6.1.4.1.41112.1.4.7.1.1.1"), "AA:BB:CC:DD:EE:01"),
                (_oid("1.3.6.1.4.1.41112.1.4.7.1.2.1"), "Sta 1"),
            ]
        if len(calls) == 2:
            return [
                (_oid("1.3.6.1.4.1.41112.1.4.7.1.1.2"), "AA:BB:CC:DD:EE:02"),
                (_oid("1.3.6.1.4.1.41112.1.4.7.1.2.2"), "Sta 2"),
            ]
        raise SnmpError("No SNMP response received before timeout")

    monkeypatch.setattr(client_snmp, "_next", fake_next)
    rows = asyncio.run(client_snmp.walk_table(
        "192.168.10.5",
        {"mac": "1.3.6.1.4.1.41112.1.4.7.1.1", "name": "1.3.6.1.4.1.41112.1.4.7.1.2"},
        version="v1",
        max_rows=10,
    ))
    assert len(rows) == 2
    assert rows["1"]["name"] == "Sta 1"
    assert rows["2"]["name"] == "Sta 2"

    # 2. Si _next devuelve SnmpStatusError (noSuchName en v1), cae a walk_column por columna sin perder datos
    async def fake_next_status_err(ip, columns, version):
        if len(columns) > 1:
            raise SnmpStatusError("noSuchName")
        oid = next(iter(columns.values()))
        if oid == "1.3.6.1.4.1.41112.1.4.7.1.1":
            return [(_oid("1.3.6.1.4.1.41112.1.4.7.1.1.1"), b"\xaa\xbb\xcc\xdd\xee\x01")]
        return [(_oid("1.3.6.1.4.1.41112.1.4.7.2.0"), 0)]

    monkeypatch.setattr(client_snmp, "_next", fake_next_status_err)
    rows_fb = asyncio.run(client_snmp.walk_table(
        "192.168.10.5",
        {"mac": "1.3.6.1.4.1.41112.1.4.7.1.1", "missing": "1.3.6.1.4.1.41112.1.4.7.1.99"},
        version="v1",
        max_rows=5,
    ))
    assert list(rows_fb.keys()) == ["1"]
    assert "mac" in rows_fb["1"]


def test_read_ap_stays_online_when_enrichment_slow_and_caches_version(monkeypatch):
    import asyncio

    from app.services.snmp.ap import _SNMP_VERSION_CACHE, ApSnmpClient
    from app.services.snmp.cpe import SnmpError

    _SNMP_VERSION_CACHE.clear()
    client_snmp = ApSnmpClient.__new__(ApSnmpClient)
    client_snmp.timeout = 2
    client_snmp.retries = 1

    tried_versions: list[str] = []
    seen_max_rows: list[int] = []

    async def fake_get(ip, oids, version="v2c"):
        tried_versions.append(version)
        if version == "v2c":
            raise SnmpError("No SNMP response received before timeout")
        return {
            SYS_OBJECT_ID: "1.3.6.1.4.1.41112.1.4",
            SYS_DESCR: b"Linux 2.6.32.68 WA.v8.7.22",
            SYS_NAME: b"GEO",
            SYS_UPTIME: 12000,
        }

    async def fake_first_rows(ip, cols, version="v2c"):
        return {"ssid": b"GEO", "connected_stations": 3, "noise_dbm": -95}

    async def fake_walk_table(ip, cols, version="v2c", max_rows=128, *, deadline=None):
        if "mac" in cols:
            seen_max_rows.append(max_rows)
            return {"1": {"mac": b"\xaa\xbb\xcc\xdd\xee\x01", "name": b"C1", "signal_dbm": -60}}
        raise TimeoutError()

    async def fake_walk_column(ip, base_oid, version="v2c", max_rows=128, *, start_oid=None, deadline=None):
        raise TimeoutError()

    monkeypatch.setattr(client_snmp, "get", fake_get)
    monkeypatch.setattr(client_snmp, "first_rows", fake_first_rows)
    monkeypatch.setattr(client_snmp, "walk_table", fake_walk_table)
    monkeypatch.setattr(client_snmp, "walk_column", fake_walk_column)

    # Primera consulta: descubre v1 y limita walk_table a connected_stations=3; sigue online aunque IF/CPU fallen
    r1 = asyncio.run(client_snmp.read_ap("192.168.10.5", probe_port=443))
    assert r1.reachable is True and r1.status == "online"
    assert r1.snmp_version == "v1"
    assert tried_versions == ["v2c", "v1"]
    assert seen_max_rows == [3]

    # Segunda consulta: usa caché de versión v1 directamente sin desperdiciar intento en v2c
    tried_versions.clear()
    r2 = asyncio.run(client_snmp.read_ap("192.168.10.5", probe_port=443))
    assert r2.reachable is True and r2.status == "online"
    assert tried_versions == ["v1"]


def test_poll_targets_timeout_falls_back_to_degraded_when_tcp_open(monkeypatch):
    import asyncio

    async def slow_read_ap(self, ip, probe_port=None, *, include_stations=True):
        await asyncio.sleep(5)
        return ApReading(reachable=True, status="online")

    async def fake_wait_for(coro, timeout):
        coro.close()
        raise TimeoutError()

    async def fake_tcp(ip, port, timeout=2.5):
        return True

    monkeypatch.setattr(ap_store.ApSnmpClient, "read_ap", slow_read_ap)
    monkeypatch.setattr(ap_store.asyncio, "wait_for", fake_wait_for)
    monkeypatch.setattr(ap_store, "tcp_probe", fake_tcp)

    target = ap_store.ApPollTarget(
        ap_id=uuid.uuid4(),
        name="GEO",
        ip="192.168.10.5",
        community="public",
        port=161,
        timeout=2,
        probe_port=443,
    )
    readings = asyncio.run(ap_store.poll_targets_async([target]))
    r = readings[target.ap_id]
    assert r.reachable is False
    assert r.status == "degraded"
    assert "tiempo límite" in (r.error or "")


def test_ptmp_ap_converted_to_ptp_creates_station_and_link(client: TestClient):
    tech_h = _login(client, "tech@aptest.com", "techpass123")

    # Un AP PtMP que después se edita como PtP: aún no tiene estación enlazada
    ap_res = client.post("/api/access-points", headers=tech_h, json={
        "name": "BH1", "link_mode": "ptmp", "ip": "10.30.0.1",
    })
    assert ap_res.status_code == 201, ap_res.text
    ap_id = ap_res.json()["id"]
    assert ap_res.json()["peer"] is None

    body = {
        "ap": {"name": "BH1", "ip": "10.30.0.1", "latitude": -0.1, "longitude": -78.4},
        "station": {"name": "BH1 Estación", "ip": "10.30.0.2", "latitude": -0.2, "longitude": -78.5},
        "vendor": "ubiquiti",
        "ssid": "BH1-LINK",
    }
    res = client.put(f"/api/access-points/ptp/{ap_id}", headers=tech_h, json=body)
    assert res.status_code == 200, res.text
    pair = res.json()
    assert pair["ap"]["id"] == ap_id
    assert pair["ap"]["link_mode"] == "ptp" and pair["ap"]["role"] == "ap"
    assert pair["station"]["name"] == "BH1 Estación"
    assert pair["station"]["role"] == "station"
    assert pair["ap"]["peer"]["id"] == pair["station"]["id"]
    assert pair["station"]["peer"]["id"] == ap_id

    # Segunda edición: actualiza la misma estación, no crea otra
    body["station"]["name"] = "BH1 Estación 2"
    res2 = client.put(f"/api/access-points/ptp/{ap_id}", headers=tech_h, json=body)
    assert res2.status_code == 200, res2.text
    assert res2.json()["station"]["id"] == pair["station"]["id"]
    assert res2.json()["station"]["name"] == "BH1 Estación 2"
    assert len(client.get("/api/access-points", headers=tech_h).json()) == 2


def test_ptp_update_rejects_station_as_entry_point(client: TestClient):
    tech_h = _login(client, "tech@aptest.com", "techpass123")
    created = client.post("/api/access-points/ptp", headers=tech_h, json={
        "ap": {"name": "Par X A", "ip": "10.31.0.1"},
        "station": {"name": "Par X B", "ip": "10.31.0.2"},
    })
    assert created.status_code == 201, created.text
    station_id = created.json()["station"]["id"]
    body = {"ap": {"name": "Par X B"}, "station": {"name": "Par X A"}}
    res = client.put(f"/api/access-points/ptp/{station_id}", headers=tech_h, json=body)
    assert res.status_code == 400


def test_ptmp_coverage_cone_fields_roundtrip(client: TestClient):
    tech_h = _login(client, "tech@aptest.com", "techpass123")
    created = client.post("/api/access-points", headers=tech_h, json={
        "name": "Sector Cono", "link_mode": "ptmp", "ip": "10.40.0.1",
        "latitude": -0.1, "longitude": -78.4, "rotation_deg": 120,
        "beamwidth_deg": 60, "coverage_radius_m": 800,
    })
    assert created.status_code == 201, created.text
    ap = created.json()
    assert ap["beamwidth_deg"] == 60 and ap["coverage_radius_m"] == 800

    res = client.put(f"/api/access-points/{ap['id']}", headers=tech_h, json={"beamwidth_deg": 90})
    assert res.status_code == 200, res.text
    assert res.json()["beamwidth_deg"] == 90 and res.json()["coverage_radius_m"] == 800
