"""Reutilizar una conexión API de RouterOS entre varias operaciones."""
from contextlib import contextmanager

from app.services.router.router_pool import router_pool


@contextmanager
def use_api(router, api=None):
    """Entrega `api` si ya hay una conexión abierta; si no, abre una para esta operación.

    Permite que una sincronización masiva (todos los clientes de un router) use una sola
    conexión en vez de abrir una por cliente, que con API-SSL tarda más de un segundo cada una.
    """
    if api is not None:
        yield api
    else:
        with router_pool.connect_to(router) as connection:
            yield connection
