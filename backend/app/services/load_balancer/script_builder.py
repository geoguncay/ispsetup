"""
Generador de scripts RouterOS para configuraciones de balanceo de carga (PCC / Failover).

Genera una lista de comandos estructurados (path + parámetros), lista para ejecutarse
directamente contra la API de RouterOS con el mismo patrón que el resto de
`app/services/router/*` (ver `script_runner.apply_built_script`). El texto en formato
de script RouterOS que se muestra en la UI y se guarda en el historial se deriva de
esa misma lista de comandos, así ambos nunca pueden quedar desincronizados.

Notas de compatibilidad RouterOS (verificadas contra un RB4011 en RouterOS 7.15):
- `per-connection-classifier` solo acepta un resto entero único (p. ej. `5/3`), NO un
  rango (`5/0-3`) — para dar más peso a un enlace se necesitan varias reglas de
  mark-connection, una por cada "resto" que le corresponde.
- Desde RouterOS v7, un `new-routing-mark` debe existir primero como tabla de ruteo
  (`/routing/table add fib`) antes de poder usarse en mangle o en rutas.
- Desde RouterOS v7, `/ip/route` ya no tiene la propiedad `routing-mark`: se renombró
  a `routing-table`.
- Sin una regla de NAT (`masquerade`) por cada interfaz WAN, el tráfico que sale por
  ese enlace conserva la IP privada de la LAN y el ISP lo descarta — el router se
  queda sin salida a internet aunque el ruteo esté bien. Hay que agregarla siempre.
"""
import math
import re
from dataclasses import dataclass, field
from functools import reduce

# Tope de reglas de mark-connection que el PCC ponderado puede generar (suma de los
# pesos ya reducidos por su máximo común divisor). Si los pesos elegidos superan esto,
# se pide usar una proporción más simple en vez de generar cientos de reglas.
_MAX_PCC_SLOTS = 32

# Marca que identifica todo lo creado por ISPSETUP en el equipo (comentarios y scripts).
_TAG = "ISPSETUP"


@dataclass
class WanLink:
    interface: str
    gateway: str | None = None  # En modo "dhcp" se completa al aplicar (ver resolve_dhcp_gateways)
    name: str | None = None  # Solo informativo (UI e historial); no interviene en el script
    mode: str = "static"  # "static" | "dhcp"
    weight: int = 1   # PCC: proporción relativa de tráfico frente a los demás enlaces
    priority: int = 0  # Failover: orden de preferencia (0 = principal)
    address: str | None = None  # IP/máscara de la WAN fija
    speed_mbps: int | None = None  # Solo informativo: los pesos ya vienen calculados


@dataclass
class BuiltScript:
    commands: list[tuple[str, dict]]
    algorithm: str
    # (interfaz, script del evento del cliente DHCP) por cada enlace en modo DHCP. No son
    # comandos de la lista anterior porque el cliente DHCP se localiza por interfaz al
    # aplicar (ver script_runner.apply_built_script).
    dhcp_clients: list[tuple[str, str]] = field(default_factory=list)

    @property
    def text(self) -> str:
        lines = [f"# Generado por ISPSETUP — balanceo {self.algorithm.upper()}"]
        for path, params in self.commands:
            rendered_params = " ".join(f'{key}="{_ros_string_escape(value)}"' for key, value in params.items())
            lines.append(f"{path} {rendered_params}".strip())
        for interface, script in self.dhcp_clients:
            lines.append(
                f'/ip dhcp-client set [find interface="{interface}"] add-default-route=no '
                f'script="{_ros_string_escape(script)}"'
            )
        return "\n".join(lines)


class ScriptBuilderError(Exception):
    """La configuración de enlaces WAN no permite generar un script de balanceo válido."""


# Nombres de interfaz admitidos en modo DHCP: el nombre se incrusta en un regex dentro del
# script del cliente DHCP, así que se restringe a caracteres que no requieren escapes raros.
_DHCP_INTERFACE_RE = re.compile(r"^[A-Za-z0-9_.\-]+$")


def _ros_string_escape(value: str) -> str:
    """Escapa un texto para incrustarlo entre comillas en un script RouterOS."""
    return (
        value.replace("\\", "\\\\").replace('"', '\\"').replace("$", "\\$").replace("\n", "\\n")
    )


def build_dhcp_client_script(interface: str) -> str:
    """
    Script para el evento del cliente DHCP de `interface`: cuando el lease se renueva o
    cambia (`bound=1`), reapunta al nuevo gateway todas las rutas de ISPSETUP de ese enlace.
    Así, si el ISP entrega otro gateway, el balanceo sigue funcionando sin reaplicar la
    plantilla. Las rutas se identifican por la interfaz entre paréntesis en su comentario.
    """
    if not _DHCP_INTERFACE_RE.match(interface):
        raise ScriptBuilderError(
            f"El nombre de interfaz '{interface}' contiene caracteres no admitidos para un enlace con IP dinámica"
        )
    # `\\(` en el texto RouterOS = `\(` en el regex (paréntesis literal). El punto de
    # nombres como "ether1.100" también se escapa para que no sea comodín.
    pattern = "\\\\(" + interface.replace(".", "\\\\.") + "\\\\)"
    return (
        f"# {_TAG}: actualiza las rutas del enlace {interface} cuando cambia el gateway DHCP\n"
        ':if (($bound = 1) && ([:len $"gateway-address"] > 0)) do={\n'
        f'  :foreach r in=[/ip route find where comment~"{_TAG}" && comment~"{pattern}"] do={{\n'
        '    /ip route set $r gateway=$"gateway-address"\n'
        "  }\n"
        "}"
    )


def _validate_links(wan_links: list[WanLink]) -> None:
    if len(wan_links) < 2:
        raise ScriptBuilderError("Se requieren al menos 2 enlaces WAN para balancear carga")
    interfaces = [link.interface for link in wan_links]
    if len(interfaces) != len(set(interfaces)):
        raise ScriptBuilderError("No se puede repetir la misma interfaz en varios enlaces WAN")
    for link in wan_links:
        if not link.gateway:
            raise ScriptBuilderError(
                f"El enlace {link.interface} no tiene gateway"
                + (" (no se pudo resolver desde el cliente DHCP)" if link.mode == "dhcp" else "")
            )


def _reduced_weights(wan_links: list[WanLink]) -> list[int]:
    """Pesos reducidos por su máximo común divisor, para generar el mínimo de reglas
    posible manteniendo la misma proporción (p. ej. [10, 10, 2] -> [5, 5, 1])."""
    weights = [max(1, link.weight) for link in wan_links]
    common = reduce(math.gcd, weights)
    return [w // common for w in weights]


# Destinos privados: el tráfico de la LAN hacia otras redes internas (otra LAN, el módem del
# ISP, etc.) no es "internet" y no debe balancearse ni enviarse por una tabla WAN.
_PRIVATE_DESTINATIONS = ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")

_LAN_LIST = "ispsetup-lan"


def _build_pcc_commands(
    wan_links: list[WanLink],
    lan_interfaces: list[str],
    classifier: str = "both-addresses-and-ports",
    direct_destinations: tuple[str, ...] = (),
) -> list[tuple[str, dict]]:
    """
    PCC (Per Connection Classifier), esquema estándar de MikroTik:

    1. `input`: las conexiones que llegan por un WAN (hacia el propio router) se marcan con
       ese WAN, para que las respuestas del router salgan por el mismo enlace.
    2. `prerouting`: solo el tráfico que entra por las LAN y va hacia internet se clasifica
       por `<clasificador>:N/i` y se marca con un WAN — las conexiones ya
       existentes mantienen su WAN. `weight` reparte el tráfico asignando más restos (una
       regla de mark-connection por resto) al enlace con mayor peso; RouterOS no acepta un
       rango de restos en una sola regla.
    3. La marca de ruteo se pone SOLO a paquetes que entran por una LAN (y a los que genera
       el propio router en `output`). Las respuestas que llegan por un WAN conservan la marca
       de conexión pero no la de ruteo, así vuelven a la LAN por la tabla `main`.
    """
    weights = _reduced_weights(wan_links)
    total_weight = sum(weights)
    if total_weight > _MAX_PCC_SLOTS:
        raise ScriptBuilderError(
            f"Los pesos elegidos generarían {total_weight} reglas de marcado (máximo {_MAX_PCC_SLOTS}). "
            "Usa una proporción más simple entre los enlaces, por ejemplo 1, 2, 3 en vez de números grandes."
        )

    commands: list[tuple[str, dict]] = []

    # Lista de interfaces LAN: permite usar `in-interface-list` en vez de multiplicar reglas.
    commands.append((
        "/interface/list/add",
        {"name": _LAN_LIST, "comment": "ISPSETUP LAN"},
    ))
    for lan in lan_interfaces:
        commands.append((
            "/interface/list/member/add",
            {"list": _LAN_LIST, "interface": lan, "comment": f"ISPSETUP LAN ({lan})"},
        ))

    # Desde RouterOS v7, cada routing-mark debe existir primero como tabla de ruteo.
    # Nota: `/routing/table` no admite `comment` (no aparece en el schema real del
    # equipo) — la tabla se identifica por su `name` con el prefijo "ispsetup-".
    for idx in range(1, len(wan_links) + 1):
        commands.append((
            "/routing/table/add",
            {
                "name": f"ispsetup-wan{idx}",
                "fib": "yes",
            },
        ))

    # 1. Conexiones entrantes por cada WAN hacia el propio router.
    for idx, link in enumerate(wan_links, start=1):
        commands.append((
            "/ip/firewall/mangle/add",
            {
                "chain": "input",
                "in-interface": link.interface,
                "connection-mark": "no-mark",
                "action": "mark-connection",
                "new-connection-mark": f"wan{idx}-conn",
                "passthrough": "yes",
                "comment": f"ISPSETUP PCC WAN{idx} entrada ({link.interface})",
            },
        ))

    # Tráfico de la LAN hacia redes privadas: se deja pasar sin marcar (va por la tabla main).
    for dst in _PRIVATE_DESTINATIONS:
        commands.append((
            "/ip/firewall/mangle/add",
            {
                "chain": "prerouting",
                "in-interface-list": _LAN_LIST,
                "dst-address": dst,
                "action": "accept",
                "comment": "ISPSETUP PCC LAN a red privada",
            },
        ))

    # Redes detrás de otro MikroTik: tampoco se balancean (aunque no sean privadas).
    for dst in direct_destinations:
        commands.append((
            "/ip/firewall/mangle/add",
            {
                "chain": "prerouting",
                "in-interface-list": _LAN_LIST,
                "dst-address": dst,
                "action": "accept",
                "comment": "ISPSETUP PCC LAN a otro MikroTik",
            },
        ))

    # 2. Clasificación PCC del tráfico de la LAN hacia internet.
    slot = 0
    for idx, (link, weight) in enumerate(zip(wan_links, weights, strict=False), start=1):
        for _ in range(weight):
            commands.append((
                "/ip/firewall/mangle/add",
                {
                    "chain": "prerouting",
                    "in-interface-list": _LAN_LIST,
                    "dst-address-type": "!local",
                    "connection-mark": "no-mark",
                    "per-connection-classifier": f"{classifier}:{total_weight}/{slot}",
                    "action": "mark-connection",
                    "new-connection-mark": f"wan{idx}-conn",
                    "passthrough": "yes",
                    "comment": f"ISPSETUP PCC WAN{idx} ({link.interface})",
                },
            ))
            slot += 1

    # 3. Marca de ruteo: tráfico que entra por la LAN y el que genera el propio router.
    for idx, link in enumerate(wan_links, start=1):
        commands.append((
            "/ip/firewall/mangle/add",
            {
                "chain": "prerouting",
                "in-interface-list": _LAN_LIST,
                "connection-mark": f"wan{idx}-conn",
                "action": "mark-routing",
                "new-routing-mark": f"ispsetup-wan{idx}",
                "passthrough": "no",
                "comment": f"ISPSETUP PCC WAN{idx} ({link.interface})",
            },
        ))
        commands.append((
            "/ip/firewall/mangle/add",
            {
                "chain": "output",
                "connection-mark": f"wan{idx}-conn",
                "action": "mark-routing",
                "new-routing-mark": f"ispsetup-wan{idx}",
                "passthrough": "no",
                "comment": f"ISPSETUP PCC WAN{idx} salida ({link.interface})",
            },
        ))

    for idx, link in enumerate(wan_links, start=1):
        commands.append((
            "/ip/route/add",
            {
                "dst-address": "0.0.0.0/0",
                "gateway": link.gateway,
                "routing-table": f"ispsetup-wan{idx}",
                "distance": "1",
                "comment": f"ISPSETUP PCC WAN{idx} ({link.interface})",
            },
        ))

    # Rutas de respaldo fuera de las marcas de ruteo (tráfico del propio router sin marca
    # y conmutación si un enlace deja de responder).
    for idx, link in enumerate(wan_links, start=1):
        commands.append((
            "/ip/route/add",
            {
                "dst-address": "0.0.0.0/0",
                "gateway": link.gateway,
                "distance": str(idx),
                "check-gateway": "ping",
                "comment": f"ISPSETUP PCC WAN{idx} fallback ({link.interface})",
            },
        ))

    # Sin masquerade, el tráfico que sale por cada WAN conserva la IP privada de la
    # LAN y el ISP lo descarta — sin esto el router se queda sin internet aunque el
    # ruteo esté perfecto.
    for idx, link in enumerate(wan_links, start=1):
        commands.append((
            "/ip/firewall/nat/add",
            {
                "chain": "srcnat",
                "action": "masquerade",
                "out-interface": link.interface,
                "comment": f"ISPSETUP PCC WAN{idx} ({link.interface})",
            },
        ))

    return commands


def _build_failover_commands(wan_links: list[WanLink]) -> list[tuple[str, dict]]:
    """Una ruta por defecto por enlace, ordenadas por `priority` con distancias
    escalonadas y verificación activa del gateway (`check-gateway=ping`)."""
    ordered = sorted(wan_links, key=lambda link: link.priority)
    commands: list[tuple[str, dict]] = []
    for idx, link in enumerate(ordered, start=1):
        role = "principal" if idx == 1 else f"respaldo {idx - 1}"
        commands.append((
            "/ip/route/add",
            {
                "dst-address": "0.0.0.0/0",
                "gateway": link.gateway,
                "distance": str(idx),
                "check-gateway": "ping",
                "comment": f"ISPSETUP Failover {role} ({link.interface})",
            },
        ))

    # Igual que en PCC: sin masquerade por cada WAN, el tráfico que sale por el
    # enlace de respaldo conserva la IP privada de la LAN y el ISP lo descarta.
    for idx, link in enumerate(ordered, start=1):
        commands.append((
            "/ip/firewall/nat/add",
            {
                "chain": "srcnat",
                "action": "masquerade",
                "out-interface": link.interface,
                "comment": f"ISPSETUP Failover WAN{idx} ({link.interface})",
            },
        ))

    return commands


# Destinos que Netwatch consulta, uno por WAN. Cada uno queda fijado a su enlace, así que
# se descartan los que se usen como DNS.
_CHECK_HOSTS = (
    "1.0.0.1", "8.8.4.4", "9.9.9.9", "208.67.220.220", "149.112.112.112", "208.67.222.222",
    "4.2.2.1", "4.2.2.2", "64.6.64.6", "64.6.65.6", "76.76.2.0", "76.76.10.0",
)


@dataclass
class FailoverCheck:
    interval: int  # segundos
    excluded_hosts: tuple[str, ...] = ()


def _build_netwatch_commands(wan_links: list[WanLink], check: FailoverCheck) -> list[tuple[str, dict]]:
    """
    `check-gateway` no permite elegir el intervalo, así que Netwatch hace ping a un destino
    por cada WAN y deshabilita/habilita las rutas de ese enlace. La ruta /32 obliga a que el
    ping salga por su WAN; el blackhole evita que salga por otra si ese enlace cae.
    """
    hosts = [h for h in _CHECK_HOSTS if h not in check.excluded_hosts]
    commands: list[tuple[str, dict]] = []
    for idx, (link, host) in enumerate(zip(wan_links, hosts, strict=False), start=1):
        if not _DHCP_INTERFACE_RE.match(link.interface):
            raise ScriptBuilderError(
                f"El nombre de interfaz '{link.interface}' contiene caracteres no admitidos para el failover"
            )
        pattern = "\\\\(" + link.interface.replace(".", "\\\\.") + "\\\\)"
        routes = f'[/ip route find where comment~"{_TAG} (PCC|Failover)" && comment~"{pattern}"]'
        commands.append(("/ip/route/add", {
            "dst-address": f"{host}/32", "gateway": link.gateway, "distance": "1",
            "comment": f"ISPSETUP Chequeo WAN{idx} ({link.interface})",
        }))
        commands.append(("/ip/route/add", {
            "dst-address": f"{host}/32", "blackhole": "yes", "distance": "2",
            "comment": f"ISPSETUP Bloqueo de chequeo WAN{idx}",
        }))
        commands.append(("/tool/netwatch/add", {
            "host": host,
            "interval": f"{check.interval}s",
            "up-script": f"/ip route enable {routes}",
            "down-script": f"/ip route disable {routes}",
            "comment": f"ISPSETUP Failover WAN{idx} ({link.interface})",
        }))
    return commands


def build_script(
    algorithm: str,
    wan_links: list[WanLink],
    lan_interfaces: list[str] | None = None,
    *,
    classifier: str = "both-addresses-and-ports",
    direct_routes: list[tuple[str, str]] | None = None,  # (red de destino, gateway)
    failover_check: FailoverCheck | None = None,
    network_commands: list[tuple[str, dict]] | None = None,
) -> BuiltScript:
    _validate_links(wan_links)
    lan_interfaces = lan_interfaces or []
    if algorithm == "pcc":
        if not lan_interfaces:
            raise ScriptBuilderError(
                "PCC necesita al menos una interfaz LAN: defínela con el botón Balancear para saber "
                "qué tráfico balancear"
            )
        shared = sorted({lnk.interface for lnk in wan_links} & set(lan_interfaces))
        if shared:
            raise ScriptBuilderError(
                f"La interfaz {', '.join(shared)} está definida como WAN y como LAN a la vez"
            )
        commands = _build_pcc_commands(
            wan_links, lan_interfaces, classifier, tuple(dst for dst, _ in direct_routes or [])
        )
    elif algorithm == "failover":
        commands = _build_failover_commands(wan_links)
    else:
        raise ScriptBuilderError(f"Algoritmo de balanceo desconocido: {algorithm}")
    for destination, gateway in direct_routes or []:
        commands.append(("/ip/route/add", {
            "dst-address": destination, "gateway": gateway, "comment": "ISPSETUP Ruta a otro MikroTik",
        }))
    if failover_check:
        commands += _build_netwatch_commands(wan_links, failover_check)
    commands = list(network_commands or []) + commands
    dhcp_clients = [
        (link.interface, build_dhcp_client_script(link.interface))
        for link in wan_links
        if link.mode == "dhcp"
    ]
    return BuiltScript(commands=commands, algorithm=algorithm, dhcp_clients=dhcp_clients)
