"""Catálogo de apps y lectura de caché DNS (sin router ni base de datos)."""
from unittest.mock import MagicMock

import pytest

from app.services.apps.catalog import UNKNOWN_APP, classify, normalize_domain
from app.services.apps.dns_cache import build_ip_domain_map, read_dns_cache


@pytest.mark.parametrize("domain, expected", [
    ("www.youtube.com", "YouTube"),
    ("r3---sn-abc.googlevideo.com", "YouTube"),
    ("youtube.com", "YouTube"),
    ("rr1.sn.nflxvideo.net", "Netflix"),
    ("static.xx.fbcdn.net", "Facebook"),
    ("api.spotify.com", "Spotify"),
    ("www.google.com", "Google"),
    ("drive.google.com", "Google Drive"),
    ("TEAMS.MICROSOFT.COM.", "Microsoft Teams"),
    ("e1.akamai.net", "Akamai"),
    ("cache.fastly.net", "Fastly"),
    ("edge.byteoversea.net", "TikTok"),
    ("api.chatgpt.com", "ChatGPT"),
    ("ec2-1-2-3-4.compute.amazonaws.com", "Amazon AWS"),
    ("ads.appsflyersdk.com", "AppsFlyer"),
])
def test_domain_suffix_classification(domain, expected):
    app, _ = classify(domain)
    assert app == expected


def test_suffix_must_match_whole_labels():
    # "notyoutube.com" no es YouTube: solo coinciden sufijos de etiquetas completas.
    # Sin regla, aparece por su dominio raíz (lista dinámica), no como YouTube.
    assert classify("notyoutube.com") == ("notyoutube.com", "Otros")


def test_specific_rule_wins_over_generic_google():
    # googlevideo.com (YouTube) debe ganar a google.com (Navegación) aunque ambos sean sufijos.
    assert classify("rr2.googlevideo.com")[0] == "YouTube"


def test_port_fallback_when_no_domain_or_network():
    assert classify(None, "udp", 51820) == ("WireGuard", "VPN")
    assert classify(None, "tcp", 22) == ("SSH", "Administración")
    assert classify(None, "UDP", 53) == ("DNS", "Sistema")


def test_unknown_domain_beats_port():
    # Con nombre DNS, el dominio raíz es más informativo que el puerto.
    assert classify("example.org", "tcp", 22) == ("example.org", "Otros")


def test_registrable_domain_groups_subdomains():
    from app.services.apps.catalog import registrable_domain
    assert registrable_domain("cdn.ejemplo.com") == "ejemplo.com"
    assert registrable_domain("a.b.ejemplo.org.") == "ejemplo.org"
    assert registrable_domain("ejemplo.com") == "ejemplo.com"
    assert registrable_domain("localhost") == "localhost"
    assert registrable_domain(None) is None


def test_registrable_domain_handles_two_level_suffixes():
    from app.services.apps.catalog import registrable_domain
    # En Ecuador .com.ec es sufijo público: el dominio raíz incluye la tercera etiqueta.
    assert registrable_domain("www.tienda.com.ec") == "tienda.com.ec"
    assert registrable_domain("tienda.com.ec") == "tienda.com.ec"
    assert registrable_domain("shop.bbc.co.uk") == "bbc.co.uk"


def test_known_app_gets_icon_and_dynamic_domain_does_not():
    from app.services.apps.catalog import icon_for_app
    assert icon_for_app("YouTube") == "youtube"
    assert icon_for_app("Google") == "google"
    assert icon_for_app("ejemplo.com") is None
    assert icon_for_app(None) is None


def test_domain_takes_priority_over_port():
    # Un dominio de YouTube en el puerto 53 sigue siendo YouTube.
    assert classify("youtube.com", "udp", 53)[0] == "YouTube"


def test_unknown_connection():
    assert classify(None, "tcp", 443) == (UNKNOWN_APP, "Otros")
    assert classify(None) == (UNKNOWN_APP, "Otros")


def test_normalize_domain():
    assert normalize_domain("  Example.COM. ") == "example.com"
    assert normalize_domain(".") is None
    assert normalize_domain("") is None
    assert normalize_domain(None) is None


def test_build_ip_domain_map_keeps_only_address_records():
    rows = [
        {"name": "www.youtube.com.", "type": "A", "data": "142.250.1.10"},
        {"name": "www.youtube.com.", "type": "CNAME", "data": "youtube-ui.l.google.com."},
        {"name": "ipv6.example.com", "type": "AAAA", "data": "2001:db8::1"},
        {"name": "same.example.com", "type": "A", "data": "142.250.1.10"},  # misma IP: gana el primero
        {"name": "", "type": "A", "data": "10.0.0.1"},  # sin nombre
        {"name": "sin-ip.example.com", "type": "A", "data": ""},
    ]

    mapping = build_ip_domain_map(rows)

    assert mapping == {
        "142.250.1.10": "www.youtube.com",
        "2001:db8::1": "ipv6.example.com",
    }


def test_read_dns_cache_uses_router_path():
    api = MagicMock()
    api.path.return_value = [{"name": "api.spotify.com", "type": "A", "data": "35.186.224.25"}]

    mapping = read_dns_cache(api)

    api.path.assert_called_once_with("/ip/dns/cache")
    assert mapping == {"35.186.224.25": "api.spotify.com"}


def test_meta_network_classifies_when_dns_has_no_name():
    # 157.240.197.40 aparece en el router sin nombre DNS: el rango la identifica como Meta.
    assert classify(None, "tcp", 443, "157.240.197.40") == ("Meta", "Redes sociales")
    assert classify(None, "tcp", 443, "31.13.25.1") == ("Meta", "Redes sociales")


def test_dns_name_wins_over_network_range():
    assert classify("api.spotify.com", "tcp", 443, "157.240.197.40")[0] == "Spotify"


def test_network_wins_over_port():
    assert classify(None, "tcp", 22, "157.240.197.40")[0] == "Meta"


def test_ip_outside_ranges_falls_back_to_port_or_unknown():
    assert classify(None, "tcp", 443, "203.0.113.5") == (UNKNOWN_APP, "Otros")
    assert classify(None, "udp", 51820, "203.0.113.5")[0] == "WireGuard"


def test_invalid_or_ipv6_ip_does_not_raise():
    assert classify(None, "tcp", 443, "not-an-ip") == (UNKNOWN_APP, "Otros")
    assert classify(None, "tcp", 443, "2001:db8::1") == (UNKNOWN_APP, "Otros")


def test_google_official_ranges_load_and_classify():
    # Rango oficial de Google (goog.json) sin nombre DNS → Google
    assert classify(None, "tcp", 443, "142.250.1.10") == ("Google", "Navegación")
    assert classify(None, "tcp", 443, "172.217.3.14") == ("Google", "Navegación")
    # El nombre DNS sigue ganando: YouTube por dominio aunque la IP sea de Google
    assert classify("rr1.googlevideo.com", "tcp", 443, "142.250.1.10")[0] == "YouTube"


def test_google_ranges_file_has_prefixes():
    from app.services.apps.catalog import GOOGLE_RANGES_FILE, _load_google_networks
    assert GOOGLE_RANGES_FILE.exists()
    networks = _load_google_networks()
    assert len(networks) >= 100
    assert "142.250.0.0/15" in networks


def test_missing_google_file_yields_no_networks(tmp_path):
    from app.services.apps.catalog import _load_google_networks
    assert _load_google_networks(tmp_path / "no.json") == ()
    broken = tmp_path / "broken.json"
    broken.write_text("{not json", encoding="utf-8")
    assert _load_google_networks(broken) == ()
