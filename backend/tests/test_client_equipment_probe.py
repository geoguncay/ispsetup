"""Sondeo SNMP de equipos desde el formulario de cliente (rellena datos antes de guardar)."""
# ruff: noqa: F811 -- las fixtures importadas se usan como argumentos de las pruebas.
from app.services.snmp import cpe
from app.services.snmp.cpe import CpeReading
from tests.test_client_documents import (  # noqa: F401  (fixtures reutilizadas)
    api,
    auth,
    setup_db,
)


def test_probe_returns_device_data_and_mac(api, auth, monkeypatch):
    async def fake_read_many(self, ips, concurrency=32):
        return {ip: CpeReading(reachable=True, vendor="ubiquiti", sys_name="NSM5-Jorge",
                               sys_descr="NanoStation M5 v8.7.2", uptime_seconds=3600,
                               snmp_version="v2c") for ip in ips}

    async def fake_read_interface_mac(self, ip, version="v2c", max_rows=16):
        assert version == "v2c"
        return "00:15:5D:0A:1B:2C"

    monkeypatch.setattr(cpe.SnmpClient, "read_many", fake_read_many)
    monkeypatch.setattr(cpe.SnmpClient, "read_interface_mac", fake_read_interface_mac)
    r = api.post("/api/clients/equipment/probe", headers=auth,
                 json={"ip": "192.168.20.18", "community": "lectura"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["reachable"] is True
    assert body["sys_name"] == "NSM5-Jorge"
    assert body["sys_descr"] == "NanoStation M5 v8.7.2"
    assert body["uptime_seconds"] == 3600
    assert body["mac_address"] == "00:15:5D:0A:1B:2C"


def test_probe_offline_device_reports_error_without_mac(api, auth, monkeypatch):
    async def fake_read_many(self, ips, concurrency=32):
        return {ip: CpeReading(reachable=False, error="timeout") for ip in ips}

    async def fail_read_interface_mac(self, ip, version="v2c", max_rows=16):
        raise AssertionError("no debía leer la MAC de un equipo inalcanzable")

    monkeypatch.setattr(cpe.SnmpClient, "read_many", fake_read_many)
    monkeypatch.setattr(cpe.SnmpClient, "read_interface_mac", fail_read_interface_mac)
    r = api.post("/api/clients/equipment/probe", headers=auth, json={"ip": "10.0.0.9", "community": "x"})
    assert r.status_code == 200, r.text
    assert r.json()["reachable"] is False and r.json()["error"] == "timeout"
    assert r.json()["mac_address"] is None


def test_probe_validates_ip_and_requires_community(api, auth):
    assert api.post("/api/clients/equipment/probe", headers=auth, json={"ip": "no-es-ip", "community": "x"}).status_code == 400
    assert api.post("/api/clients/equipment/probe", headers=auth, json={"ip": "10.0.0.9"}).status_code == 400


def test_interface_mac_skips_loopback_without_mac(monkeypatch):
    """La primera fila (loopback) viene vacía; la MAC está en la siguiente interfaz."""
    import asyncio

    from pysnmp.proto.rfc1902 import OctetString

    rows = iter([
        (cpe.IF_PHYS_ADDRESS + ".1", b""),                    # lo: sin MAC
        (cpe.IF_PHYS_ADDRESS + ".2", bytes(6)),               # ceros: no vale
        (cpe.IF_PHYS_ADDRESS + ".3", bytes.fromhex("00155D0A1B2C")),  # eth0: la buena
    ])

    async def fake_next(self, ip, columns, version):
        try:
            dotted, value = next(rows)
        except StopIteration:
            return []
        return [([int(part) for part in dotted.split(".")], OctetString(value))]

    monkeypatch.setattr(cpe.SnmpClient, "_next", fake_next)
    client = cpe.SnmpClient("x")
    try:
        assert asyncio.run(client.read_interface_mac("10.0.0.9")) == "00:15:5D:0A:1B:2C"
    finally:
        client.close()
