from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from app.services.router.router_configuration import (
    ensure_pcq_parent_rules,
    migrate_router_resource_names,
)
from app.services.router.router_inventory import list_router_resources


def _api(paths: dict):
    """API de RouterOS simulada: `api.path(p).select().where(...)` devuelve las filas de `paths[p]`."""
    api = MagicMock()
    api.side_effect = lambda command, **_: []

    def path(name):
        rows = paths.get(name, [])
        node = MagicMock()
        node.__iter__ = lambda self: iter(rows)
        node.select.return_value.where.side_effect = lambda cond: rows_for(rows, cond)
        return node

    def rows_for(rows, cond):
        # Key('x') == value es un generador que produce el filtro de la API, p. ej. '?=name=pcq_mio'.
        filters = [item.removeprefix('?=').split('=', 1) for item in cond if item.startswith('?=')]
        return [row for row in rows if all(row.get(key) == value for key, value in filters)]

    api.path.side_effect = path
    return api


def test_list_router_resources_returns_sorted_unique_names():
    api = _api({
        '/ip/firewall/address-list': [{'list': 'Suspendidos'}, {'list': 'Clientes'}, {'list': 'Clientes'}],
        '/queue/type': [{'name': 'pcq_mio', 'kind': 'pcq'}, {'name': 'default-small', 'kind': 'pfifo'}],
        '/queue/simple': [
            {'name': 'Clientes', 'parent': 'none'},
            {'name': 'Otra', 'parent': 'none'},
            {'name': 'Juan', 'parent': 'Clientes'},  # hija: no puede ser cola padre
        ],
    })

    result = list_router_resources(api)

    assert result['address_lists'] == ['Clientes', 'Suspendidos']
    assert result['queue_types'] == [
        {'name': 'default-small', 'kind': 'pfifo'},
        {'name': 'pcq_mio', 'kind': 'pcq'},
    ]
    assert result['simple_queues'] == ['Clientes', 'Otra']


def test_existing_pcq_queue_type_is_adopted_without_modifying_it():
    api = _api({'/queue/type': [{'.id': '*1', 'name': 'pcq_mio', 'kind': 'pcq'}]})
    names = {
        'pcq_upload_type': 'pcq_mio', 'pcq_download_type': 'pcq_nuevo',
        'upload_packet_mark': 'mu', 'download_packet_mark': 'md',
        'upload_queue_tree': 'tu', 'download_queue_tree': 'td',
        'upload_mangle_comment': 'cu', 'download_mangle_comment': 'cd',
    }

    ensure_pcq_parent_rules(api, 'Clientes', names)

    calls = [(c.args[0], c.kwargs) for c in api.call_args_list]
    assert not any(cmd == '/queue/type/set' for cmd, _ in calls)  # el existente no se toca
    added = [kw for cmd, kw in calls if cmd == '/queue/type/add']
    assert [kw['name'] for kw in added] == ['pcq_nuevo']  # el nuevo sí se crea


def _config(**speed):
    base = {
        'pcq_upload_type': 'a', 'pcq_download_type': 'b',
        'upload_queue_tree': 'c', 'download_queue_tree': 'd',
        'upload_mangle_comment': 'e', 'download_mangle_comment': 'f',
        'upload_packet_mark': 'g', 'download_packet_mark': 'h',
        'client_address_list': 'Clientes',
    }
    base.update(speed)
    return {'security': {'suspend_list': 'Suspendidos'}, 'speed_control': base}


def test_migration_does_not_merge_into_an_existing_address_list():
    api = _api({'/ip/firewall/address-list': [
        {'.id': '*1', 'list': 'Clientes'},
        {'.id': '*2', 'list': 'OtraLista'},
    ]})
    router = SimpleNamespace(name='r', resource_config=None)
    new = _config(client_address_list='OtraLista')
    with patch('app.services.router.router_configuration.router_pool.connect_to') as connect, \
         patch('app.services.router.router_configuration.get_router_resource_config', return_value=new):
        connect.return_value.__enter__.return_value = api
        migrate_router_resource_names(router, _config(client_address_list='Clientes'))

    assert not [c for c in api.call_args_list if c.args[0] == '/ip/firewall/address-list/set']


def test_migration_still_renames_when_the_new_name_does_not_exist():
    api = _api({'/ip/firewall/address-list': [{'.id': '*1', 'list': 'Clientes'}]})
    router = SimpleNamespace(name='r', resource_config=None)
    new = _config(client_address_list='ListaNueva')
    with patch('app.services.router.router_configuration.router_pool.connect_to') as connect, \
         patch('app.services.router.router_configuration.get_router_resource_config', return_value=new):
        connect.return_value.__enter__.return_value = api
        migrate_router_resource_names(router, _config(client_address_list='Clientes'))

    sets = [c for c in api.call_args_list if c.args[0] == '/ip/firewall/address-list/set']
    assert len(sets) == 1 and sets[0].kwargs['list'] == 'ListaNueva'
