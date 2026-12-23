"""
Mapa de Conexiones: conexiones activas del firewall de un router, agrupadas por país/ciudad remota.
"""
import uuid

from fastapi import APIRouter, HTTPException, Query, status

from app.core.deps import AdminOrTechnician, DBSession
from app.models.router import Router
from app.services.connections.firewall import summarize_connections
from app.services.connections.geo import get_geoip
from app.services.router.router_pool import RouterConnectionError, router_pool

router = APIRouter(prefix="/maps", tags=["maps"])


@router.get("/connections", response_model=dict)
def get_connections_map(
    db: DBSession,
    _: AdminOrTechnician,
    router_id: uuid.UUID = Query(..., description="Router cuyo firewall se consulta"),
    top: int = Query(25, ge=1, le=200),
) -> dict:
    r = db.get(Router, router_id)
    if not r or not r.active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Router no encontrado")

    try:
        with router_pool.connect_to(r) as api_conn:
            # Solo los campos que usa el resumen: con 10 000 conexiones, pedir todo tarda ~16 s en el CCR2116
            connections = list(
                api_conn.path("/ip/firewall/connection").select(
                    "src-address", "dst-address", "protocol", "orig-bytes", "repl-bytes"
                )
            )
    except RouterConnectionError as e:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=str(e)) from e

    summary = summarize_connections(connections, top_n=top)
    geoip = get_geoip()
    geoip_available = geoip.available
    return {
        "router": {
            "id": str(r.id),
            "name": r.name,
            "latitude": r.latitude,
            "longitude": r.longitude,
        },
        "geoip_available": geoip_available,
        "geoip_error": None if geoip_available else geoip.error,
        "total_connections": summary.total_connections,
        "remote_connections": summary.remote_connections,
        "unlocated_connections": summary.unlocated_connections,
        "countries": sorted(
            (
                {"code": code, **data}
                for code, data in summary.by_country.items()
            ),
            key=lambda c: c["count"],
            reverse=True,
        ),
        "cities": summary.by_city,
        "protocols": dict(summary.protocols.most_common()),
        "top_remotes": summary.top_remotes,
    }
