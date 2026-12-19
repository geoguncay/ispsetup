"""Aplica los modos operativos de un Router en RouterOS de forma idempotente."""
import logging
import time

from librouteros.query import Key

from app.core.config import settings
from app.models.router import Router
from app.services.router.address_list import get_clean_list_name, get_suspend_list_name
from app.services.router.router_resources import get_router_resource_config
from app.services.router.router_pool import router_pool
from app.services.router.queue import get_clean_parent_name

logger = logging.getLogger(__name__)

_ISPSETUP_IP_TTL = 60  # segundos de vida del caché de ispsetup_server_ip
_ispsetup_ip_cache: dict = {"value": None, "loaded_at": 0.0}


class RouterConfigurationError(RuntimeError):
    """La configuración solicitada no pudo aplicarse de forma segura."""


def _load_ispsetup_ip_from_db() -> str | None:
    """Lee SystemSettings.ispsetup_server_ip de la DB. Devuelve None si no está configurado."""
    from app.core.database import SessionLocal
    from app.models.system_settings import SystemSettings

    db = SessionLocal()
    try:
        cfg = db.query(SystemSettings).first()
        return cfg.ispsetup_server_ip if cfg else None
    except Exception:
        logger.warning("No se pudo leer SystemSettings.ispsetup_server_ip", exc_info=True)
        return None
    finally:
        db.close()


def invalidate_ispsetup_cache() -> None:
    """Fuerza a releer ispsetup_server_ip de la DB en la próxima llamada."""
    _ispsetup_ip_cache["loaded_at"] = 0.0


def _get_ispsetup_ip() -> str | None:
    """IP del ISPSETUP configurada en Ajustes ▸ Integraciones, o None si no está definida."""
    now = time.monotonic()
    if now - _ispsetup_ip_cache["loaded_at"] > _ISPSETUP_IP_TTL:
        _ispsetup_ip_cache["value"] = _load_ispsetup_ip_from_db()
        _ispsetup_ip_cache["loaded_at"] = now
    return _ispsetup_ip_cache["value"]


def _ispsetup_ip() -> str:
    ip = _get_ispsetup_ip()
    if not ip:
        raise RouterConfigurationError(
            "Configure la IP del ISPSETUP en Ajustes ▸ Integraciones antes de habilitar Accounting o Traffic Flow."
        )
    return ip


PPP_SECURITY_MODES = ('ppp_api', 'ppp_static_api')
# Modos con clientes de IP estática: son los que suspenden con la lista de suspendidos.
STATIC_SECURITY_MODES = ('none_api', 'ppp_static_api')
SUSPEND_RULE_COMMENT = 'ISPSETUP suspendidos'


def _remove_suspend_firewall_rule(api) -> None:
    for entry in list(api.path('/ip/firewall/filter').select().where(Key('comment') == SUSPEND_RULE_COMMENT)):
        list(api('/ip/firewall/filter/remove', **{'.id': entry['.id']}))


def configure_suspend_firewall_rule(api, router: Router) -> None:
    """Crea (o retira) la regla que bloquea el tráfico de la lista de suspendidos."""
    security = get_router_resource_config(router)['security']
    wanted = router.security_mode in STATIC_SECURITY_MODES and bool(security['suspend_firewall_rule'])
    if not wanted:
        _remove_suspend_firewall_rule(api)
        return

    params = {
        'chain': 'forward',
        'src-address-list': get_suspend_list_name(router),
        'action': 'drop',
        'disabled': 'no',
    }
    existing = list(api.path('/ip/firewall/filter').select().where(Key('comment') == SUSPEND_RULE_COMMENT))
    if existing:
        list(api('/ip/firewall/filter/set', **{'.id': existing[0]['.id'], **params}))
        return
    # Al inicio de la cadena, antes de las reglas que aceptan el tráfico.
    first_rule = list(api.path('/ip/firewall/filter'))
    if first_rule and first_rule[0].get('.id'):
        params['place-before'] = first_rule[0]['.id']
    list(api('/ip/firewall/filter/add', comment=SUSPEND_RULE_COMMENT, **params))


def configure_security(api, router: Router) -> None:
    """Configura el accounting local de PPP y la regla de suspendidos según el modo de seguridad."""
    list(api('/ppp/aaa/set', **{
        'use-radius': 'no',
        'accounting': 'yes' if router.security_mode in PPP_SECURITY_MODES else 'no',
    }))
    configure_suspend_firewall_rule(api, router)


def _ensure_traffic_flow_target(api) -> None:
    ip = _ispsetup_ip()
    existing = list(
        api.path('/ip/traffic-flow/target').select().where(Key('dst-address') == ip)
    )
    params = {
        'dst-address': ip,
        'port': str(settings.TRAFFIC_FLOW_PORT),
        'version': '9',
        'disabled': 'no',
    }
    if existing:
        list(api('/ip/traffic-flow/target/set', **{'.id': existing[0]['.id'], **params}))
    else:
        list(api('/ip/traffic-flow/target/add', **params))


def _disable_traffic_flow_target(api) -> None:
    ip = _get_ispsetup_ip()
    if not ip:
        return
    existing = list(
        api.path('/ip/traffic-flow/target').select().where(Key('dst-address') == ip)
    )
    for entry in existing:
        list(api('/ip/traffic-flow/target/set', **{'.id': entry['.id'], 'disabled': 'yes'}))


def _routeros_major_version(api) -> int | None:
    resources = list(api('/system/resource/print'))
    if not resources:
        return None
    version = str(resources[0].get('version', '')).split('.', maxsplit=1)[0]
    return int(version) if version.isdigit() else None


def _missing_accounting_menu(exc: Exception) -> bool:
    message = str(exc).lower()
    return 'no such command' in message or 'no such command prefix' in message


def configure_traffic_accounting(api, traffic_accounting: str) -> None:
    """Activa el modo de accounting seleccionado y desactiva los mecanismos alternativos.

    `api` no crea nada en el router: ISPSETUP lee sus conexiones y contadores por la API,
    así que no requiere la IP de ISPSETUP ni ningún target de exportación.
    """
    routeros_major = _routeros_major_version(api)
    if traffic_accounting in ('api', 'queue_accounting', 'none'):
        if routeros_major is None or routeros_major < 7:
            try:
                list(api('/ip/accounting/set', enabled='no'))
                list(api('/ip/accounting/web-access/set', **{'accessible-via-web': 'no'}))
            except Exception as exc:
                if not _missing_accounting_menu(exc):
                    raise
        list(api('/ip/traffic-flow/set', enabled='no'))
        _disable_traffic_flow_target(api)
        return

    # /ip/accounting fue retirado de RouterOS 7. Solo intentamos desactivarlo
    # en V6 o cuando el Router no informa una versión reconocible.
    _ispsetup_ip()
    if routeros_major is None or routeros_major < 7:
        try:
            list(api('/ip/accounting/set', enabled='no'))
            list(api('/ip/accounting/web-access/set', **{'accessible-via-web': 'no'}))
        except Exception as exc:
            if not _missing_accounting_menu(exc):
                raise
    list(api('/ip/traffic-flow/set', enabled='yes'))
    _ensure_traffic_flow_target(api)


def _ensure_named_resource(
    api, path: str, add_command: str, name: str, params: dict, *, update_existing: bool = True
) -> None:
    """Crea el recurso si falta. Si ya existe lo actualiza, salvo `update_existing=False`
    (el recurso es del usuario: se adopta tal cual, sin modificar su definición)."""
    existing = list(api.path(path).select().where(Key('name') == name))
    if existing:
        if update_existing:
            list(api(add_command.replace('/add', '/set'), **{'.id': existing[0]['.id'], **params}))
    else:
        list(api(add_command, name=name, **params))


def _ensure_mangle_rule(api, comment: str, params: dict) -> None:
    existing = list(
        api.path('/ip/firewall/mangle').select().where(Key('comment') == comment)
    )
    if existing:
        list(api('/ip/firewall/mangle/set', **{'.id': existing[0]['.id'], **params}))
    else:
        list(api('/ip/firewall/mangle/add', comment=comment, **params))


def ensure_pcq_parent_rules(api, address_list: str, names: dict | None = None) -> None:
    """Verifica tipos PCQ, marcado de paquetes y reglas parentales de Queue Tree."""
    names = names or {
        'pcq_upload_type': 'pcq_upload',
        'pcq_download_type': 'pcq_download',
        'upload_packet_mark': 'pcq_upload',
        'download_packet_mark': 'pcq_download',
        'upload_queue_tree': 'pcq_upload',
        'download_queue_tree': 'pcq_download',
        'upload_mangle_comment': 'PCQ upload',
        'download_mangle_comment': 'PCQ download',
    }
    _ensure_named_resource(
        api, '/queue/type', '/queue/type/add', names['pcq_upload_type'],
        {'kind': 'pcq', 'pcq-classifier': 'src-address'},
        update_existing=False,
    )
    _ensure_named_resource(
        api, '/queue/type', '/queue/type/add', names['pcq_download_type'],
        {'kind': 'pcq', 'pcq-classifier': 'dst-address'},
        update_existing=False,
    )
    _ensure_mangle_rule(api, names['upload_mangle_comment'], {
        'chain': 'forward',
        'src-address-list': address_list,
        'action': 'mark-packet',
        'new-packet-mark': names['upload_packet_mark'],
        'passthrough': 'no',
        'disabled': 'no',
    })
    _ensure_mangle_rule(api, names['download_mangle_comment'], {
        'chain': 'forward',
        'dst-address-list': address_list,
        'action': 'mark-packet',
        'new-packet-mark': names['download_packet_mark'],
        'passthrough': 'no',
        'disabled': 'no',
    })
    _ensure_named_resource(
        api, '/queue/tree', '/queue/tree/add', names['upload_queue_tree'],
        {'parent': 'global', 'packet-mark': names['upload_packet_mark'], 'queue': names['pcq_upload_type'], 'disabled': 'no'},
    )
    _ensure_named_resource(
        api, '/queue/tree', '/queue/tree/add', names['download_queue_tree'],
        {'parent': 'global', 'packet-mark': names['download_packet_mark'], 'queue': names['pcq_download_type'], 'disabled': 'no'},
    )


def configure_speed_control(api, router: Router) -> None:
    names = get_router_resource_config(router)['speed_control']
    if router.speed_control_type == 'pcq_addresslist':
        ensure_pcq_parent_rules(api, names['client_address_list'], names)
        return

    for comment in ('PCQ upload', 'PCQ download'):
        entries = list(
            api.path('/ip/firewall/mangle').select().where(Key('comment') == comment)
        )
        for entry in entries:
            list(api('/ip/firewall/mangle/set', **{'.id': entry['.id'], 'disabled': 'yes'}))
    for name in ('pcq_upload', 'pcq_download'):
        entries = list(api.path('/queue/tree').select().where(Key('name') == name))
        for entry in entries:
            list(api('/queue/tree/set', **{'.id': entry['.id'], 'disabled': 'yes'}))


def apply_router_configuration(router: Router, changed_fields: set[str]) -> None:
    """Aplica únicamente los modos que cambiaron en la petición de actualización."""
    configurable = {'security_mode', 'traffic_accounting', 'speed_control_type', 'resource_config'}
    changes = configurable.intersection(changed_fields)
    if not changes:
        return

    try:
        with router_pool.connect_to(router) as api:
            if {'security_mode', 'resource_config'}.intersection(changes):
                configure_security(api, router)
            if 'traffic_accounting' in changes:
                configure_traffic_accounting(api, router.traffic_accounting)
            if {'speed_control_type', 'resource_config'}.intersection(changes):
                configure_speed_control(api, router)
    except RouterConfigurationError:
        raise
    except Exception as exc:
        logger.exception('No se pudo configurar el Router %s', router.name)
        raise RouterConfigurationError(str(exc)) from exc


def migrate_router_resource_names(router: Router, old_config: dict) -> None:
    """Renombra recursos administrados y conserva sus entradas al cambiar la configuración."""
    new_config = get_router_resource_config(router)
    old_security = old_config['security']
    new_security = new_config['security']
    old_speed = old_config['speed_control']
    new_speed = new_config['speed_control']

    try:
        with router_pool.connect_to(router) as api:
            list_key = Key('list')
            for old_name, new_name in (
                (old_security['suspend_list'], new_security['suspend_list']),
                (old_speed['client_address_list'], new_speed['client_address_list']),
            ):
                if old_name == new_name:
                    continue
                if list(api.path('/ip/firewall/address-list').select().where(list_key == new_name)):
                    # La lista elegida ya existe en el router: se adopta; no se mezclan entradas.
                    continue
                for entry in list(api.path('/ip/firewall/address-list').select().where(list_key == old_name)):
                    list(api('/ip/firewall/address-list/set', **{'.id': entry['.id'], 'list': new_name}))

            for path, set_command, keys in (
                ('/queue/type', '/queue/type/set', ('pcq_upload_type', 'pcq_download_type')),
                ('/queue/tree', '/queue/tree/set', ('upload_queue_tree', 'download_queue_tree')),
            ):
                for key in keys:
                    old_name, new_name = old_speed[key], new_speed[key]
                    if old_name == new_name:
                        continue
                    if list(api.path(path).select().where(Key('name') == new_name)):
                        continue  # el recurso elegido ya existe: se adopta, no se renombra otro sobre él
                    entries = list(api.path(path).select().where(Key('name') == old_name))
                    for entry in entries:
                        list(api(set_command, **{'.id': entry['.id'], 'name': new_name}))

            for comment_key, mark_key in (
                ('upload_mangle_comment', 'upload_packet_mark'),
                ('download_mangle_comment', 'download_packet_mark'),
            ):
                old_comment = old_speed[comment_key]
                entries = list(
                    api.path('/ip/firewall/mangle').select().where(Key('comment') == old_comment)
                )
                for entry in entries:
                    list(api('/ip/firewall/mangle/set', **{
                        '.id': entry['.id'],
                        'comment': new_speed[comment_key],
                        'new-packet-mark': new_speed[mark_key],
                    }))
    except Exception as exc:
        logger.exception('No se pudieron migrar nombres de recursos en %s', router.name)
        raise RouterConfigurationError(str(exc)) from exc


def _remove_entries(api, path: str, remove_command: str, predicate) -> int:
    removed = 0
    for entry in list(api.path(path)):
        entry_id = entry.get('.id')
        if entry_id and predicate(entry):
            list(api(remove_command, **{'.id': entry_id}))
            removed += 1
    return removed


def cleanup_router_configuration(
    router: Router,
    client_ips: list[str],
    ppp_usernames: list[str],
    ppp_profile_names: list[str],
) -> dict[str, int]:
    """Elimina de RouterOS únicamente recursos identificables administrados por el ISPSETUP."""
    summary = {
        'address_list_entries': 0,
        'simple_queues': 0,
        'pcq_rules': 0,
        'ppp_secrets': 0,
        'ppp_profiles': 0,
        'traffic_targets': 0,
        'radius_clients': 0,
        'suspend_firewall_rules': 0,
    }
    targets = {f'{ip}/32' for ip in client_ips}
    configured_resources = get_router_resource_config(router)
    managed_lists = {
        configured_resources['speed_control']['client_address_list'],
        configured_resources['security']['suspend_list'],
    }
    parent_name = configured_resources['speed_control']['parent_queue']
    uses_parent_queue = (
        configured_resources['speed_control']['simple_queue_structure'] == 'parented'
    )

    ispsetup_ip = _get_ispsetup_ip()
    try:
        with router_pool.connect_to(router) as api:
            # Autenticación creada por el ISPSETUP.
            list(api('/ppp/aaa/set', **{'use-radius': 'no', 'accounting': 'no'}))
            # Limpieza legacy: versiones anteriores podían dejar RADIUS activo en
            # los perfiles Hotspot y una entrada /radius apuntando al ISPSETUP.
            for profile in list(api.path('/ip/hotspot/profile')):
                entry_id = profile.get('.id')
                if entry_id:
                    list(api('/ip/hotspot/profile/set', **{
                        '.id': entry_id, 'use-radius': 'no', 'radius-accounting': 'no',
                    }))
            if ispsetup_ip:
                summary['radius_clients'] = _remove_entries(
                    api,
                    '/radius',
                    '/radius/remove',
                    lambda entry: entry.get('address') == ispsetup_ip,
                )

            summary['suspend_firewall_rules'] = _remove_entries(
                api,
                '/ip/firewall/filter',
                '/ip/firewall/filter/remove',
                lambda entry: entry.get('comment') == SUSPEND_RULE_COMMENT,
            )

            # Exportadores de tráfico del ISPSETUP. Accounting no existe en RouterOS 7.
            remaining_traffic_targets = list(api.path('/ip/traffic-flow/target'))
            if ispsetup_ip:
                summary['traffic_targets'] = _remove_entries(
                    api,
                    '/ip/traffic-flow/target',
                    '/ip/traffic-flow/target/remove',
                    lambda entry: entry.get('dst-address') == ispsetup_ip
                    and str(entry.get('port', settings.TRAFFIC_FLOW_PORT)) == str(settings.TRAFFIC_FLOW_PORT),
                )
                remaining_traffic_targets = [
                    entry for entry in remaining_traffic_targets
                    if not (
                        entry.get('dst-address') == ispsetup_ip
                        and str(entry.get('port', settings.TRAFFIC_FLOW_PORT)) == str(settings.TRAFFIC_FLOW_PORT)
                    )
                ]
            if not remaining_traffic_targets:
                list(api('/ip/traffic-flow/set', enabled='no'))
            try:
                list(api('/ip/accounting/set', enabled='no'))
                list(api('/ip/accounting/web-access/set', **{'accessible-via-web': 'no'}))
            except Exception as exc:
                if not _missing_accounting_menu(exc):
                    raise

            # Clientes estáticos, listas y control de velocidad.
            summary['simple_queues'] += _remove_entries(
                api,
                '/queue/simple',
                '/queue/simple/remove',
                lambda entry: entry.get('target') in targets
                or (uses_parent_queue and entry.get('name') == parent_name),
            )
            summary['address_list_entries'] = _remove_entries(
                api,
                '/ip/firewall/address-list',
                '/ip/firewall/address-list/remove',
                lambda entry: entry.get('list') in managed_lists
                and entry.get('address') in client_ips,
            )
            for lease in list(api.path('/ip/dhcp-server/lease')):
                if lease.get('address') in client_ips and lease.get('.id'):
                    list(api('/ip/dhcp-server/lease/set', **{
                        '.id': lease['.id'],
                        'rate-limit': '0/0',
                    }))

            summary['pcq_rules'] += _remove_entries(
                api,
                '/queue/tree',
                '/queue/tree/remove',
                lambda entry: entry.get('name') in {
                    configured_resources['speed_control']['upload_queue_tree'],
                    configured_resources['speed_control']['download_queue_tree'],
                },
            )
            summary['pcq_rules'] += _remove_entries(
                api,
                '/ip/firewall/mangle',
                '/ip/firewall/mangle/remove',
                lambda entry: entry.get('comment') in {
                    configured_resources['speed_control']['upload_mangle_comment'],
                    configured_resources['speed_control']['download_mangle_comment'],
                },
            )
            summary['pcq_rules'] += _remove_entries(
                api,
                '/queue/type',
                '/queue/type/remove',
                lambda entry: entry.get('name') in {
                    configured_resources['speed_control']['pcq_upload_type'],
                    configured_resources['speed_control']['pcq_download_type'],
                },
            )

            # Usuarios y perfiles PPPoE registrados desde el ISPSETUP.
            usernames = set(ppp_usernames)
            profile_names = set(ppp_profile_names)
            _remove_entries(
                api,
                '/ppp/active',
                '/ppp/active/remove',
                lambda entry: entry.get('name') in usernames,
            )
            summary['ppp_secrets'] = _remove_entries(
                api,
                '/ppp/secret',
                '/ppp/secret/remove',
                lambda entry: entry.get('name') in usernames,
            )
            summary['ppp_profiles'] = _remove_entries(
                api,
                '/ppp/profile',
                '/ppp/profile/remove',
                lambda entry: entry.get('name') in profile_names,
            )
    except Exception as exc:
        logger.exception('No se pudo limpiar la configuración del Router %s', router.name)
        raise RouterConfigurationError(str(exc)) from exc

    return summary
