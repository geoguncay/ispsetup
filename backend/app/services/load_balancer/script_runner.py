"""
Ejecuta scripts de balanceo generados por plantilla (PCC/Failover) contra un
balanceador RouterOS, reutilizando el mismo pool de conexión que Router (ver
app.services.router.router_pool).

Nota: la ejecución de scripts .rsc arbitrarios pegados por el usuario fue
retirada deliberadamente de la plataforma — esa operación se hace solo
entrando al equipo por Winbox, directamente.
"""
import logging
import time
import uuid

from app.schemas.load_balancer import LoadBalancerConfig
from app.services.load_balancer.network_builder import (
    FASTTRACK_MARK,
    PCQ_PREFIX,
    ROLLBACK_MINUTES,
    ROLLBACK_NAME,
    build_network_plan,
    build_rollback_script,
    needs_fasttrack_off,
)
from app.services.load_balancer.script_builder import BuiltScript, WanLink
from app.services.load_balancer.wizard_script import build_wizard_script
from app.services.router.router_pool import router_pool

logger = logging.getLogger(__name__)

_TAG = "ISPSETUP"
_GATEWAY_ATTEMPTS = 10
_GATEWAY_WAIT_SECONDS = 1.5

_NO_DHCP_CLIENT = "La interfaz {iface} no tiene un cliente DHCP configurado en el balanceador"
_NO_DHCP_LEASE = "La interfaz {iface} no tiene un gateway DHCP vigente (el cliente DHCP no está en estado bound)"


class LoadBalancerScriptError(Exception):
    """El script no pudo aplicarse de forma segura en el balanceador."""


def _cleanup_previous_application(api) -> None:
    """
    Elimina las reglas de mangle, rutas y tablas de ruteo que una aplicación
    anterior de ISPSETUP haya dejado en el equipo, para que volver a aplicar
    (o cambiar de algoritmo) reemplace la configuración en vez de ir
    acumulando reglas duplicadas. No falla si no encuentra nada — la primera
    aplicación en un equipo nuevo simplemente no tiene qué limpiar.

    Netwatch se quita primero para que sus scripts no toquen rutas a medio reemplazar.
    Orden: rutas y NAT primero (pueden referenciar una tabla de ruteo), luego las
    reglas de mangle, y las tablas de ruteo al final.
    """
    for watch in list(api("/tool/netwatch/print")):
        if _TAG in (watch.get("comment") or ""):
            list(api("/tool/netwatch/remove", **{".id": watch[".id"]}))

    # Límites por LAN: primero las colas, que usan los tipos PCQ.
    for queue in list(api("/queue/simple/print")):
        if _TAG in (queue.get("comment") or ""):
            list(api("/queue/simple/remove", **{".id": queue[".id"]}))
    for queue_type in list(api("/queue/type/print")):
        if str(queue_type.get("name", "")).startswith(PCQ_PREFIX):
            list(api("/queue/type/remove", **{".id": queue_type[".id"]}))

    for rule in list(api("/ip/firewall/filter/print")):
        if _TAG in (rule.get("comment") or ""):
            list(api("/ip/firewall/filter/remove", **{".id": rule[".id"]}))

    for route in list(api("/ip/route/print")):
        if _TAG in (route.get("comment") or ""):
            list(api("/ip/route/remove", **{".id": route[".id"]}))

    for nat_rule in list(api("/ip/firewall/nat/print")):
        if _TAG in (nat_rule.get("comment") or ""):
            list(api("/ip/firewall/nat/remove", **{".id": nat_rule[".id"]}))

    for rule in list(api("/ip/firewall/mangle/print")):
        if _TAG in (rule.get("comment") or ""):
            list(api("/ip/firewall/mangle/remove", **{".id": rule[".id"]}))

    # Lista de interfaces LAN del PCC: primero los miembros, luego la lista (las reglas de
    # mangle que la referencian ya se eliminaron arriba).
    for member in list(api("/interface/list/member/print")):
        if _TAG in (member.get("comment") or ""):
            list(api("/interface/list/member/remove", **{".id": member[".id"]}))
    for iface_list in list(api("/interface/list/print")):
        if iface_list.get("name") == "ispsetup-lan":
            list(api("/interface/list/remove", **{".id": iface_list[".id"]}))

    for table in list(api("/routing/table/print")):
        if str(table.get("name", "")).startswith("ispsetup-"):
            list(api("/routing/table/remove", **{".id": table[".id"]}))

    # Scripts de cliente DHCP de una aplicación anterior: si el enlace pasó a IP fija
    # o ya no está en la configuración, no deben seguir tocando rutas.
    for client in list(api("/ip/dhcp-client/print")):
        if _TAG in (client.get("script") or ""):
            list(api("/ip/dhcp-client/set", **{".id": client[".id"], "script": ""}))


def apply_built_script(load_balancer, built: BuiltScript) -> None:
    """
    Limpia lo que una aplicación anterior haya dejado y ejecuta, comando por
    comando, el script generado por plantilla (ver script_builder.build_script).
    Cada comando ya viene estructurado como (path, parámetros), así que se
    aplica directo contra la API — no requiere interpretar texto RouterOS.
    """
    try:
        with router_pool.connect_to(load_balancer) as api:
            _cleanup_previous_application(api)
            _run_commands(api, built.commands)
            # Al final: con `add-default-route=no` la ruta dinámica del DHCP desaparece, y
            # para entonces las rutas de ISPSETUP con el gateway resuelto ya existen.
            for interface, script in built.dhcp_clients:
                client = _dhcp_client_for(api, interface)
                if client is None:
                    raise LoadBalancerScriptError(_NO_DHCP_CLIENT.format(iface=interface))
                list(api("/ip/dhcp-client/set", **{
                    ".id": client[".id"],
                    "add-default-route": "no",
                    "script": script,
                }))
    except Exception as exc:
        logger.exception("No se pudo aplicar el script de balanceo en %s", load_balancer.name)
        raise LoadBalancerScriptError(str(exc)) from exc


def _run_commands(api, commands: list[tuple[str, dict]]) -> None:
    first_filter_rule: str | None = None
    looked_up = False
    for path, params in commands:
        if path == "/ip/firewall/filter/add":
            # Los bloqueos deben quedar antes de las reglas que ya aceptan tráfico.
            if not looked_up:
                first_filter_rule = next(
                    (r[".id"] for r in api("/ip/firewall/filter/print") if r.get("dynamic") not in (True, "true")),
                    None,
                )
                looked_up = True
            if first_filter_rule:
                params = {**params, "place-before": first_filter_rule}
        list(api(path, **params))


def _set_fasttrack(api, *, enabled: bool) -> None:
    """
    FastTrack salta las reglas de mangle y las colas: con PCC o límites se desactiva (nunca se borra) y se marca.
    Solo se vuelven a activar las reglas que desactivó ISPSETUP.
    """
    for rule in list(api("/ip/firewall/filter/print")):
        if rule.get("action") != "fasttrack-connection" or rule.get("dynamic") in (True, "true"):
            continue
        comment = rule.get("comment") or ""
        disabled = rule.get("disabled") in (True, "true")
        if enabled and disabled and FASTTRACK_MARK in comment:
            list(api("/ip/firewall/filter/set", **{
                ".id": rule[".id"], "disabled": "no", "comment": comment.replace(FASTTRACK_MARK, "").strip(),
            }))
        elif not enabled and not disabled:
            if FASTTRACK_MARK not in comment:
                comment = f"{comment} {FASTTRACK_MARK}".strip()
            list(api("/ip/firewall/filter/set", **{".id": rule[".id"], "disabled": "yes", "comment": comment}))


def apply_wizard_config(load_balancer, config: LoadBalancerConfig, state: dict) -> BuiltScript:
    """
    Aplica la configuración completa del asistente con reversión automática: antes de tocar
    nada se programa en el equipo un script que deshace los cambios, y solo se cancela si
    al terminar ISPSETUP consigue volver a conectar. Devuelve el script aplicado.
    """
    run_id = f"run-{uuid.uuid4().hex[:8]}"
    plan = build_network_plan(config, state, run_id)
    built: BuiltScript | None = None
    scheduled = False
    try:
        with router_pool.connect_to(load_balancer) as api:
            _remove_rollback(api)
            list(api("/system/scheduler/add", **{
                "name": ROLLBACK_NAME,
                "interval": f"00:{ROLLBACK_MINUTES:02d}:00",
                "on-event": build_rollback_script(config, state, plan),
                "comment": f"{_TAG} reversion automatica",
            }))
            scheduled = True
            _run_commands(api, plan.dhcp_client_commands)

        wan_links = _wait_for_gateways(load_balancer, [WanLink(**w.model_dump()) for w in config.wan_links])
        built = build_wizard_script(config, wan_links, plan)

        with router_pool.connect_to(load_balancer) as api:
            _cleanup_previous_application(api)
            for removal in plan.removals:
                list(api(f"{removal.path}/remove", **{".id": removal.item_id}))
            _set_fasttrack(api, enabled=not needs_fasttrack_off(config))
        apply_commands = built.commands
        with router_pool.connect_to(load_balancer) as api:
            _run_commands(api, apply_commands)
            for interface, script in built.dhcp_clients:
                client = _dhcp_client_for(api, interface)
                if client is None:
                    raise LoadBalancerScriptError(_NO_DHCP_CLIENT.format(iface=interface))
                list(api("/ip/dhcp-client/set", **{
                    ".id": client[".id"], "add-default-route": "no", "use-peer-dns": "no", "script": script,
                }))

        # Conexión nueva: si el equipo sigue accesible, se cancela la reversión.
        with router_pool.connect_to(load_balancer) as api:
            list(api("/system/resource/print"))
            _remove_rollback(api)
        return built
    except Exception as exc:
        logger.exception("No se pudo aplicar la configuración del asistente en %s", load_balancer.name)
        message = str(exc)
        if scheduled:
            message += f". El equipo revertirá los cambios en {ROLLBACK_MINUTES} minutos."
        error = LoadBalancerScriptError(message)
        error.source = built.text if built else ""
        raise error from exc


def _remove_rollback(api) -> None:
    for task in list(api("/system/scheduler/print")):
        if task.get("name") == ROLLBACK_NAME:
            list(api("/system/scheduler/remove", **{".id": task[".id"]}))


def _wait_for_gateways(load_balancer, wan_links: list[WanLink]) -> list[WanLink]:
    """Un cliente DHCP recién creado tarda unos segundos en obtener su gateway."""
    for attempt in range(_GATEWAY_ATTEMPTS):
        try:
            return resolve_dhcp_gateways(load_balancer, wan_links)
        except LoadBalancerScriptError:
            if attempt == _GATEWAY_ATTEMPTS - 1:
                raise
            time.sleep(_GATEWAY_WAIT_SECONDS)
    return wan_links


def _dhcp_client_for(api, interface: str) -> dict | None:
    for client in list(api("/ip/dhcp-client/print")):
        if client.get("interface") == interface:
            return client
    return None


def resolve_dhcp_gateways(load_balancer, wan_links: list[WanLink]) -> list[WanLink]:
    """
    Devuelve los enlaces con el gateway de los que están en modo DHCP completado desde
    el cliente DHCP de la interfaz en el equipo (lease vigente). Los enlaces fijos pasan
    sin cambios. Falla si una interfaz DHCP no tiene cliente o no tiene gateway vigente,
    para no aplicar un balanceo con rutas rotas.
    """
    if not any(link.mode == "dhcp" for link in wan_links):
        return wan_links

    resolved: list[WanLink] = []
    try:
        with router_pool.connect_to(load_balancer) as api:
            for link in wan_links:
                if link.mode != "dhcp":
                    resolved.append(link)
                    continue
                client = _dhcp_client_for(api, link.interface)
                if client is None:
                    raise LoadBalancerScriptError(_NO_DHCP_CLIENT.format(iface=link.interface))
                gateway = (client.get("gateway") or "").strip()
                if not gateway:
                    raise LoadBalancerScriptError(_NO_DHCP_LEASE.format(iface=link.interface))
                resolved.append(WanLink(
                    interface=link.interface,
                    name=link.name,
                    gateway=gateway,
                    mode=link.mode,
                    weight=link.weight,
                    priority=link.priority,
                    address=link.address,
                    speed_mbps=link.speed_mbps,
                ))
    except LoadBalancerScriptError:
        raise
    except Exception as exc:
        logger.exception("No se pudo resolver el gateway DHCP en %s", load_balancer.name)
        raise LoadBalancerScriptError(str(exc)) from exc
    return resolved
