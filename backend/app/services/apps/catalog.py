"""Catálogo de apps: clasifica una conexión por dominio (preferido) o por puerto (respaldo).

El dominio se compara por sufijo de etiquetas: `youtube.com` coincide con `www.youtube.com`
y `r3.googlevideo.com`, pero no con `notyoutube.com`. Las reglas se evalúan en orden, así que
las más específicas van antes que las genéricas (por ejemplo `googlevideo.com` antes que `google.com`).

Es un catálogo inicial de apps de uso común en redes de ISP. Ampliarlo es añadir reglas aquí.
"""
import ipaddress
import json
from dataclasses import dataclass
from pathlib import Path

UNKNOWN_APP = "Desconocido"
UNKNOWN_CATEGORY = "Otros"

# Rangos públicos de Google (https://www.gstatic.com/ipranges/goog.json). Actualizar con
# `python -m scripts.update_google_ranges` desde backend. Incluye YouTube y otros servicios Google.
GOOGLE_RANGES_FILE = Path(__file__).parent / "data" / "google_ranges.json"


def _load_google_networks(path: Path = GOOGLE_RANGES_FILE) -> tuple[str, ...]:
    """Prefijos IPv4 e IPv6 del archivo oficial. Si el archivo no existe o no es válido, ninguno."""
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return ()
    prefixes = data.get("prefixes", []) if isinstance(data, dict) else []
    return tuple(
        prefix for entry in prefixes if isinstance(entry, dict)
        for prefix in (entry.get("ipv4Prefix"), entry.get("ipv6Prefix")) if prefix
    )


@dataclass(frozen=True)
class AppRule:
    app: str
    category: str
    domains: tuple[str, ...] = ()
    # Rangos IP (CIDR) de la app. Se usan si la caché DNS no dio un dominio.
    networks: tuple[str, ...] = ()
    # (protocolo, puerto) — solo se usa si no hay dominio ni rango que coincida.
    ports: tuple[tuple[str, int], ...] = ()


RULES: tuple[AppRule, ...] = (
    # Video y streaming
    AppRule("YouTube", "Video", ("youtube.com", "googlevideo.com", "ytimg.com", "youtu.be", "youtube-nocookie.com")),
    AppRule("Netflix", "Video", ("netflix.com", "nflxvideo.net", "nflximg.net", "nflxext.com")),
    AppRule("Prime Video", "Video", ("primevideo.com", "aiv-cdn.net", "amazonvideo.com")),
    AppRule("Disney+", "Video", ("disneyplus.com", "disney-plus.net", "bamgrid.com")),
    AppRule("Twitch", "Video", ("twitch.tv", "ttvnw.net", "jtvnw.net")),
    AppRule("TikTok", "Video", ("tiktok.com", "tiktokcdn.com", "tiktokv.com", "byteoversea.com", "byteoversea.net", "byteglb.com", "musical.ly")),
    AppRule("Roblox", "Juegos", ("roblox.com", "rbxcdn.com")),
    AppRule("Free Fire", "Juegos", ("freefiremobile.com", "garenanow.com")),
    AppRule("Poki", "Juegos", ("poki.com", "poki-gdn.com")),
    AppRule("ChatGPT", "IA", ("chatgpt.com", "oaistatic.com", "oaiusercontent.com", "openai.com")),
    # Redes sociales y mensajería
    AppRule("Facebook", "Redes sociales", ("facebook.com", "fbcdn.net", "fb.com", "facebook.net")),
    AppRule("Instagram", "Redes sociales", ("instagram.com", "cdninstagram.com")),
    AppRule("WhatsApp", "Mensajería", ("whatsapp.com", "whatsapp.net"), ports=(("tcp", 5222),)),
    AppRule("Telegram", "Mensajería", ("telegram.org", "t.me", "telegram.me", "tdesktop.com")),
    AppRule("Discord", "Mensajería", ("discord.com", "discord.gg", "discordapp.com", "discord.media")),
    AppRule("X (Twitter)", "Redes sociales", ("twitter.com", "x.com", "twimg.com")),
    # Música y juegos
    AppRule("Spotify", "Música", ("spotify.com", "scdn.co", "spotifycdn.com")),
    AppRule("Steam", "Juegos", ("steampowered.com", "steamcontent.com", "steamstatic.com", "steamserver.net")),
    AppRule("Xbox", "Juegos", ("xboxlive.com", "xbox.com")),
    AppRule("PlayStation", "Juegos", ("playstation.net", "playstation.com", "sonyentertainmentnetwork.com")),
    # Trabajo y videollamadas
    AppRule("Microsoft Teams", "Videollamada", ("teams.microsoft.com", "teams.live.com")),
    AppRule("Zoom", "Videollamada", ("zoom.us", "zoom.com"), ports=(("udp", 8801),)),
    AppRule("Google Meet", "Videollamada", ("meet.google.com",)),
    AppRule("Skype", "Videollamada", ("skype.com", "skypeassets.com")),
    AppRule("Slack", "Trabajo", ("slack.com", "slack-edge.com", "slack-msgs.com")),
    AppRule("Dropbox", "Nube", ("dropbox.com", "dropboxusercontent.com", "dropboxstatic.com")),
    AppRule("Google Drive", "Nube", ("drive.google.com", "docs.google.com", "googleusercontent.com")),
    AppRule("OneDrive", "Nube", ("onedrive.live.com", "1drv.com", "sharepoint.com")),
    AppRule("iCloud", "Nube", ("icloud.com", "icloud-content.com", "mzstatic.com")),
    # Sistema y actualizaciones
    AppRule("Windows Update", "Sistema", ("windowsupdate.com", "update.microsoft.com", "delivery.mp.microsoft.com")),
    AppRule("Apple", "Sistema", ("apple.com", "apple-dns.net", "cdn-apple.com", "aaplimg.com")),
    AppRule("Google", "Navegación", ("google.com", "gstatic.com", "googleapis.com", "ggpht.com", "gvt1.com"), networks=_load_google_networks()),
    AppRule("Microsoft", "Navegación", ("microsoft.com", "msn.com", "live.com", "office.com", "office365.com")),
    AppRule("Cloudflare", "Navegación", ("cloudflare.com", "cloudflare-dns.com")),
    # Redes de distribución de contenido (CDN) y nube usadas por muchas apps.
    AppRule("Akamai", "CDN", ("akamai.net", "akamaiedge.net", "akamaized.net", "akadns.net", "edgesuite.net", "akamai.com")),
    AppRule("Fastly", "CDN", ("fastly.net", "fastlylb.net")),
    AppRule("CDN77", "CDN", ("cdn77.org",)),
    AppRule("Amazon AWS", "Nube", ("amazonaws.com", "cloudfront.net")),
    AppRule("Alibaba Cloud", "Nube", ("aliyuncs.com", "aliyuncsslbintl.com", "alicdn.com")),
    AppRule("Tencent Cloud", "Nube", ("qcloudcdn.com",)),
    AppRule("Samsung Cloud", "Nube", ("samsungcloud.com",)),
    AppRule("Xiaomi", "Sistema", ("xiaomi.com", "miui.com")),
    AppRule("Red móvil (3GPP)", "Red móvil", ("3gppnetwork.org",)),
    # Publicidad y medición de apps
    AppRule("AppsFlyer", "Publicidad", ("appsflyersdk.com", "appsflyer.com")),
    AppRule("Vungle", "Publicidad", ("vungle.com",)),
    AppRule("Liftoff", "Publicidad", ("liftoff-creatives.io",)),
    # Rangos IP publicados de Meta (AS32934). 157.240.0.0/16 es un agregado; 31.13.24.0/21 está
    # confirmado en fuentes de ruteo. Son de Meta: no distinguen Facebook, Instagram ni WhatsApp.
    AppRule("Meta", "Redes sociales", networks=("157.240.0.0/16", "31.13.24.0/21")),
    # Reglas por puerto (sin dominio conocido)
    AppRule("DNS", "Sistema", ports=(("udp", 53), ("tcp", 53))),
    AppRule("NTP", "Sistema", ports=(("udp", 123),)),
    AppRule("WireGuard", "VPN", ports=(("udp", 51820),)),
    AppRule("OpenVPN", "VPN", ports=(("udp", 1194), ("tcp", 1194))),
    AppRule("SSH", "Administración", ports=(("tcp", 22),)),
    AppRule("Correo", "Correo", ports=(("tcp", 25), ("tcp", 465), ("tcp", 587), ("tcp", 993), ("tcp", 995))),
    AppRule("SIP (VoIP)", "VoIP", ports=(("udp", 5060), ("tcp", 5060))),
)


# Clave de icono por app. Las reglas se definen sin icono y aquí se asigna el de marca.
APP_ICONS: dict[str, str] = {
    "YouTube": "youtube", "Netflix": "netflix", "Prime Video": "primevideo", "Disney+": "disneyplus",
    "Twitch": "twitch", "TikTok": "tiktok", "Facebook": "facebook", "Instagram": "instagram",
    "WhatsApp": "whatsapp", "Telegram": "telegram", "Discord": "discord", "X (Twitter)": "x",
    "Spotify": "spotify", "Steam": "steam", "Xbox": "xbox", "PlayStation": "playstation",
    "Microsoft Teams": "teams", "Zoom": "zoom", "Google Meet": "googlemeet", "Skype": "skype",
    "Slack": "slack", "Dropbox": "dropbox", "Google Drive": "googledrive", "OneDrive": "onedrive",
    "iCloud": "icloud", "Windows Update": "windows", "Apple": "apple", "Google": "google",
    "Microsoft": "microsoft", "Cloudflare": "cloudflare",
    "Meta": "meta", "WireGuard": "wireguard", "OpenVPN": "openvpn",
    "Roblox": "roblox", "Free Fire": "gaming", "Poki": "gaming", "ChatGPT": "ai",
    "Akamai": "akamai", "Fastly": "fastly", "CDN77": "cdn",
    "Amazon AWS": "aws", "Alibaba Cloud": "cloud", "Tencent Cloud": "cloud", "Samsung Cloud": "samsung",
    "Xiaomi": "xiaomi", "Red móvil (3GPP)": "mobile",
    "AppsFlyer": "ads", "Vungle": "ads", "Liftoff": "ads",
}


def icon_for_app(app: str | None) -> str | None:
    """Clave de icono de una app conocida, o None (la app dinámica usa el icono genérico)."""
    return APP_ICONS.get(app or "")


# Sufijos públicos de dos niveles frecuentes. Sin esta lista, `ejemplo.com.ec` se agruparía como `com.ec`.
MULTI_PART_SUFFIXES = frozenset({
    "com.ec", "net.ec", "org.ec", "gob.ec", "edu.ec", "mil.ec", "info.ec", "med.ec",
    "co.uk", "org.uk", "gov.uk", "ac.uk", "com.ar", "com.br", "com.mx", "com.co", "com.pe",
    "com.bo", "com.ve", "com.py", "com.uy", "com.au", "com.cn", "co.jp", "co.in", "com.tr",
    "com.sg", "co.za", "com.hk", "com.tw", "com.ph", "com.my",
})
MAX_APP_NAME = 60


def registrable_domain(name: str | None) -> str | None:
    """Dominio raíz de un nombre DNS: `cdn.ejemplo.com.ec` → `ejemplo.com.ec`."""
    host = normalize_domain(name)
    if not host:
        return None
    labels = host.split(".")
    if len(labels) <= 2:
        return host[:MAX_APP_NAME]
    if ".".join(labels[-2:]) in MULTI_PART_SUFFIXES:
        return ".".join(labels[-3:])[:MAX_APP_NAME]
    return ".".join(labels[-2:])[:MAX_APP_NAME]


def normalize_domain(name: str | None) -> str | None:
    """Minúsculas, sin punto final ni espacios. Devuelve None si no queda nada."""
    if not name:
        return None
    cleaned = name.strip().lower().rstrip(".")
    return cleaned or None


def _domain_matches(domain: str, suffix: str) -> bool:
    return domain == suffix or domain.endswith("." + suffix)


_NETWORKS: tuple[tuple[object, AppRule], ...] = tuple(
    (ipaddress.ip_network(net), rule) for rule in RULES for net in rule.networks
)


def _match_network(ip: str | None) -> AppRule | None:
    if not ip:
        return None
    try:
        address = ipaddress.ip_address(ip)
    except ValueError:
        return None
    for network, rule in _NETWORKS:
        if address.version == network.version and address in network:
            return rule
    return None


def classify(
    domain: str | None,
    protocol: str | None = None,
    port: int | None = None,
    ip: str | None = None,
) -> tuple[str, str]:
    """(app, categoría) de una conexión."""
    app, category, _source = classify_with_source(domain, protocol, port, ip)
    return app, category


def classify_with_source(
    domain: str | None,
    protocol: str | None = None,
    port: int | None = None,
    ip: str | None = None,
) -> tuple[str, str, str]:
    """(app, categoría, fuente) para medir cómo se identificó el tráfico.

    Fuentes: domain_rule, ip_range, dns_domain, port_rule y unmatched.
    """
    name = normalize_domain(domain)
    if name:
        for rule in RULES:
            if any(_domain_matches(name, suffix) for suffix in rule.domains):
                return rule.app, rule.category, "domain_rule"

    by_network = _match_network(ip)
    if by_network:
        return by_network.app, by_network.category, "ip_range"

    # Dominio sin regla en el catálogo: se muestra por su dominio raíz (lista dinámica).
    if name:
        return registrable_domain(name) or UNKNOWN_APP, UNKNOWN_CATEGORY, "dns_domain"

    if port is not None and protocol:
        proto = protocol.lower()
        for rule in RULES:
            if (proto, port) in rule.ports:
                return rule.app, rule.category, "port_rule"

    return UNKNOWN_APP, UNKNOWN_CATEGORY, "unmatched"
