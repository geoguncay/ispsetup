from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from app.services.router.queue import (
    apply_simple_queue_structure,
    sync_client_queue,
)


def _router(structure: str = 'standalone'):
    return SimpleNamespace(
        name='Router CAKE',
        settings_configured=True,
        speed_control=True,
        speed_control_type='simple_queues',
        resource_config={
            'speed_control': {
                'simple_queue_structure': structure,
                'parent_queue': 'isp_padre',
                'client_queue_name_template': '{plan_name} | {client_name}',
            },
        },
    )


def _connection(api):
    connection = MagicMock()
    connection.__enter__.return_value = api
    return connection


def test_standalone_queue_is_created_without_parent(monkeypatch):
    api = MagicMock()
    api.path.return_value.select.return_value.where.return_value = []
    monkeypatch.setattr(
        'app.services.router.queue.router_pool.connect_to',
        MagicMock(return_value=_connection(api)),
    )

    sync_client_queue(
        router=_router(),
        client_name='Cliente Uno',
        ip='192.0.2.10',
        speed_up=10000,
        speed_down=20000,
        plan_name='Plan 20M',
    )

    add_calls = [call for call in api.call_args_list if call.args[0] == '/queue/simple/add']
    assert len(add_calls) == 1
    params = add_calls[0].kwargs
    assert params['name'] == 'Plan 20M | Cliente Uno'
    assert params['target'] == '192.0.2.10/32'
    assert 'queue' not in params  # el tipo de cola lo decide RouterOS
    assert 'parent' not in params


def test_standalone_transition_detaches_existing_client_queues(monkeypatch):
    api = MagicMock()

    def path_entries(path):
        if path == '/queue/type':
            return [{'name': 'cake'}]
        if path == '/queue/simple':
            return [
                {'.id': '*1', 'target': '192.0.2.10/32', 'parent': 'isp_padre'},
                {'.id': '*2', 'target': '198.51.100.20/32', 'parent': 'otra'},
            ]
        return []

    api.path.side_effect = path_entries
    monkeypatch.setattr(
        'app.services.router.queue.router_pool.connect_to',
        MagicMock(return_value=_connection(api)),
    )

    apply_simple_queue_structure(_router(), ['192.0.2.10'])

    api.assert_any_call(
        '/queue/simple/set',
        **{'.id': '*1', 'parent': 'none'},
    )
    changed_ids = [call.kwargs.get('.id') for call in api.call_args_list if call.args[0] == '/queue/simple/set']
    assert '*2' not in changed_ids


def test_parented_transition_assigns_configured_parent(monkeypatch):
    router = _router('parented')
    api = MagicMock()

    def path_entries(path):
        if path == '/queue/type':
            return [{'name': 'default-small'}]
        if path == '/queue/simple':
            return [{'.id': '*1', 'target': '192.0.2.10/32', 'parent': 'none'}]
        return []

    api.path.side_effect = path_entries
    monkeypatch.setattr(
        'app.services.router.queue.get_or_create_parent_queue',
        MagicMock(return_value='isp_padre'),
    )
    monkeypatch.setattr(
        'app.services.router.queue.router_pool.connect_to',
        MagicMock(return_value=_connection(api)),
    )

    apply_simple_queue_structure(router, ['192.0.2.10'])

    api.assert_any_call(
        '/queue/simple/set',
        **{'.id': '*1', 'parent': 'isp_padre'},
    )


def _parent_router(parent='Nueva', bandwidth=(0, 0)):
    router = _router('parented')
    router.resource_config['speed_control']['parent_queue'] = parent
    router.bandwidth_up, router.bandwidth_down = bandwidth
    return router


def _queue_api(rows):
    """API simulada: `where(Key('name') == x)` devuelve las colas con ese nombre."""
    api = MagicMock()

    def path(_):
        node = MagicMock()
        node.select.return_value.where.side_effect = lambda cond: [
            row for row in rows
            if all(row.get(k) == v for k, v in (i.removeprefix('?=').split('=', 1) for i in cond if i.startswith('?=')))
        ]
        return node

    api.path.side_effect = path
    return api


def _run_parent_sync(monkeypatch, router, rows, old):
    from app.services.router.queue import sync_router_parent_queue
    api = _queue_api(rows)
    monkeypatch.setattr('app.services.router.queue.router_pool.connect_to', MagicMock(return_value=_connection(api)))
    sync_router_parent_queue(router, old_parent_name=old)
    return [(c.args[0], c.kwargs) for c in api.call_args_list]


def test_parent_queue_is_renamed_when_the_new_name_is_free(monkeypatch):
    calls = _run_parent_sync(monkeypatch, _parent_router('Nueva'), [{'.id': '*1', 'name': 'Vieja'}], 'Vieja')
    assert ('/queue/simple/set', {'.id': '*1', 'name': 'Nueva', 'max-limit': '0/0'}) in calls


def test_parent_queue_is_adopted_instead_of_renamed_when_the_new_name_exists(monkeypatch):
    rows = [{'.id': '*1', 'name': 'Vieja'}, {'.id': '*2', 'name': 'Nueva'}]
    calls = _run_parent_sync(monkeypatch, _parent_router('Nueva'), rows, 'Vieja')
    # Sin renombrar (chocaría con "already have such name") y sin tocar el límite de la adoptada.
    assert calls == []


def test_adopted_parent_queue_gets_the_router_bandwidth_when_configured(monkeypatch):
    rows = [{'.id': '*1', 'name': 'Vieja'}, {'.id': '*2', 'name': 'Nueva'}]
    calls = _run_parent_sync(monkeypatch, _parent_router('Nueva', (50, 100)), rows, 'Vieja')
    assert calls == [('/queue/simple/set', {'.id': '*2', 'max-limit': '50M/100M'})]
