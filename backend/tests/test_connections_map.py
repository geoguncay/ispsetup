"""Agregación de conexiones del firewall para el mapa de Conexiones (sin base GeoIP real)."""
from app.services.connections import firewall
from app.services.connections.firewall import remote_ip_of, summarize_connections
from app.services.connections.geo import GeoPoint


def _fake_lookup(mapping):
    def _lookup(ip):
        return mapping.get(ip)
    return _lookup


def test_remote_is_destination_for_client_outbound(monkeypatch):
    conn = {"src-address": "192.168.1.10:5000", "dst-address": "8.8.8.8:443", "protocol": "tcp"}
    assert remote_ip_of(conn) == ("8.8.8.8", "tcp")


def test_remote_is_source_for_inbound_public(monkeypatch):
    conn = {"src-address": "200.1.2.3:4000", "dst-address": "10.0.0.5:80", "protocol": "tcp"}
    assert remote_ip_of(conn) == ("200.1.2.3", "tcp")


def test_lan_to_lan_and_ipv6_are_discarded():
    assert remote_ip_of({"src-address": "192.168.1.10:1", "dst-address": "10.0.0.1:2"})[0] is None
    assert remote_ip_of({"src-address": "[2001:db8::1]:1", "dst-address": "2001:db8::2"})[0] is None


def test_summary_groups_by_country_and_city(monkeypatch):
    geo = {
        "8.8.8.8": GeoPoint("US", "Estados Unidos", "Mountain View", 37.4, -122.1),
        "1.1.1.1": GeoPoint("US", "Estados Unidos", "Mountain View", 37.4, -122.1),
        "200.1.2.3": GeoPoint("CO", "Colombia", "Bogotá", 4.6, -74.1),
    }
    monkeypatch.setattr(firewall, "cached_lookup", _fake_lookup(geo))
    conns = [
        {"src-address": "192.168.1.10:1", "dst-address": "8.8.8.8:443", "protocol": "tcp",
         "orig-bytes": "100", "repl-bytes": "900"},
        {"src-address": "192.168.1.11:1", "dst-address": "8.8.8.8:53", "protocol": "udp"},
        {"src-address": "192.168.1.12:1", "dst-address": "1.1.1.1:443", "protocol": "tcp"},
        {"src-address": "200.1.2.3:9", "dst-address": "10.0.0.5:80", "protocol": "tcp"},
        {"src-address": "192.168.1.10:1", "dst-address": "9.9.9.9:443", "protocol": "tcp"},  # sin ubicar
    ]
    s = summarize_connections(conns)
    assert s.total_connections == 5
    assert s.remote_connections == 5
    assert s.unlocated_connections == 1
    assert s.by_country["US"]["count"] == 3
    assert s.by_country["US"]["ips"] == 2
    assert s.by_country["CO"]["count"] == 1
    assert s.by_city[0]["count"] == 3
    assert s.top_remotes[0]["ip"] == "8.8.8.8"
    assert s.top_remotes[0]["orig_bytes"] == 100
    assert s.top_remotes[0]["repl_bytes"] == 900


def test_no_geoip_database_keeps_everything_unlocated(monkeypatch):
    monkeypatch.setattr(firewall, "cached_lookup", _fake_lookup({}))
    s = summarize_connections([{"src-address": "192.168.1.1:1", "dst-address": "8.8.8.8:1", "protocol": "tcp"}])
    assert s.remote_connections == 1
    assert s.unlocated_connections == 1
    assert s.by_country == {}
