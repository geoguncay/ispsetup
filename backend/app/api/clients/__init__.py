"""Router de clientes: une los sub-routers por dominio.

El orden importa: las rutas literales de `crud` (p. ej. `/export`) deben
registrarse antes de `/{client_id}`.
"""

from fastapi import APIRouter

from app.api.clients import (
    billing,
    bulk,
    crud,
    documents,
    equipment,
    imports,
    plans,
    stats,
    suspension,
    tickets,
)
from app.api.clients.bulk import _enqueue_job

router = APIRouter()

for _module in (crud, plans, suspension, billing, tickets, documents, equipment, stats, imports, bulk):
    router.include_router(_module.router, prefix="/clients", tags=["clients"])

__all__ = ["router", "_enqueue_job"]
