"""
Limpieza del balanceo al eliminar un balanceador desde Ajustes.

Quita lo que reparte el tráfico, pero deja el equipo con salida a internet y accesible:
se conservan la red LAN (bridge, IP, DHCP, DNS, límites y aislamiento), los bloqueos de
DNS desde las WAN (sin ellos quedaría como resolutor abierto), el NAT y la ruta por
defecto del proveedor principal.
"""
import logging
import re

from app.services.load_balancer.network_builder import TAG
from app.services.load_balancer.script_runner import _remove_rollback, _set_fasttrack
from app.services.router.router_pool import router_pool

logger = logging.getLogger(__name__)


class LoadBalancerCleanupError(Exception):
    """No se pudo quitar el balanceo del equipo."""


def _tagged(items, field: str = "comment") -> list[dict]:
    return [item for item in items if TAG in (item.get(field) or "")]


def _is_true(value) -> bool:
    return value is True or value == "true"


def _is_main_default(route: dict) -> bool:
    """Ruta por defecto de la tabla main que reparte o respalda un proveedor."""
    comment = route.get("comment") or ""
    return (
        route.get("dst-address") == "0.0.0.0/0"
        and route.get("routing-table") in (None, "", "main")
        and ("fallback" in comment or "Failover" in comment)
    )


def _interface_in(comment: str) -> str | None:
    match = re.search(r"\(([^()]+)\)\s*$", comment)
    return match.group(1) if match else None


def cleanup_load_balancer_configuration(load_balancer) -> dict:
    """Devuelve cuántos elementos se quitaron y qué salida a internet quedó."""
    summary: dict = {"netwatch": 0, "mangle_rules": 0, "routes": 0, "routing_tables": 0, "kept_uplink": None}

    def remove(api, path: str, items: list[dict], key: str | None = None) -> None:
        for item in items:
            list(api(f"{path}/remove", **{".id": item[".id"]}))
        if key:
            summary[key] += len(items)

    try:
        with router_pool.connect_to(load_balancer) as api:
            # Una reversión pendiente desharía también lo que se quiere conservar.
            _remove_rollback(api)

            # Primero los clientes DHCP: su ruta por defecto vuelve antes de quitar las demás.
            restored = set()
            for dhcp_client in _tagged(list(api("/ip/dhcp-client/print")), "script"):
                list(api("/ip/dhcp-client/set", **{
                    ".id": dhcp_client[".id"], "add-default-route": "yes", "script": "",
                }))
                restored.add(dhcp_client.get("interface"))

            # Netwatch antes que las rutas, para que no las vuelva a deshabilitar.
            remove(api, "/tool/netwatch", _tagged(list(api("/tool/netwatch/print"))), "netwatch")

            routes = _tagged(list(api("/ip/route/print")))
            # Principal: la primera ruta activa por distancia; si todas están caídas, la primera.
            defaults = sorted(
                (r for r in routes if _is_main_default(r)),
                key=lambda r: (_is_true(r.get("disabled")), int(r.get("distance") or 1)),
            )
            keep = None
            if defaults:
                interface = _interface_in(defaults[0]["comment"])
                summary["kept_uplink"] = interface
                # Con DHCP la salida ya la da la ruta dinámica que se acaba de restaurar.
                if interface not in restored:
                    keep = defaults[0]
                    if _is_true(keep.get("disabled")):
                        list(api("/ip/route/set", **{".id": keep[".id"], "disabled": "no"}))

            # Sin mangle el tráfico usa la tabla main.
            remove(api, "/ip/firewall/mangle", _tagged(list(api("/ip/firewall/mangle/print"))), "mangle_rules")
            balancing = [
                r for r in routes
                if r is not keep and "Ruta a otro MikroTik" not in (r.get("comment") or "")
            ]
            remove(api, "/ip/route", balancing, "routes")
            remove(api, "/interface/list/member", _tagged(list(api("/interface/list/member/print"))))
            remove(api, "/interface/list", [
                i for i in list(api("/interface/list/print")) if i.get("name") == "ispsetup-lan"
            ])
            remove(api, "/routing/table", [
                t for t in list(api("/routing/table/print")) if str(t.get("name", "")).startswith("ispsetup-")
            ], "routing_tables")

            # FastTrack vuelve solo si no quedan límites por LAN, que dejaría sin efecto.
            if not _tagged(list(api("/queue/simple/print"))):
                _set_fasttrack(api, enabled=True)
    except Exception as exc:
        logger.exception("No se pudo limpiar el balanceo de %s", load_balancer.name)
        raise LoadBalancerCleanupError(str(exc)) from exc
    return summary
