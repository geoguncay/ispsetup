"""Recursos de un router que el usuario puede elegir al configurar sus ajustes."""


def list_router_resources(api) -> dict:
    """Address-lists, Queue Types y colas simples de nivel superior existentes en el router."""
    address_lists = sorted({
        entry.get('list') for entry in api.path('/ip/firewall/address-list') if entry.get('list')
    })
    queue_types = sorted(
        (
            {'name': entry.get('name'), 'kind': entry.get('kind')}
            for entry in api.path('/queue/type') if entry.get('name')
        ),
        key=lambda item: item['name'],
    )
    # Solo colas de nivel superior (parent=none): son las únicas que pueden ser cola padre.
    simple_queues = sorted({
        entry.get('name') for entry in api.path('/queue/simple')
        if entry.get('name') and entry.get('parent') in (None, '', 'none')
    })
    return {
        'address_lists': address_lists,
        'queue_types': queue_types,
        'simple_queues': simple_queues,
    }
