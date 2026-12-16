"""Diagnóstico remoto: herramientas de RouterOS ejecutadas desde un router gestionado.

Solo lectura sobre la configuración del router. Cada ejecución queda en la auditoría.
"""
import uuid
from typing import Literal

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, Field

from app.core.deps import AdminOrTechnician, DBSession
from app.models.router import Router
from app.services.audit_service import AuditAction, audit_detail, log_event
from app.services.router import diagnostics
from app.services.router.router_pool import RouterConnectionError, router_pool

router = APIRouter(prefix="/diagnostics", tags=["Diagnóstico remoto"])


class PingRequest(BaseModel):
    address: str = Field(min_length=1, max_length=253)
    count: int = Field(default=5, ge=1, le=diagnostics.MAX_PING_COUNT)
    size: int = Field(default=64, ge=28, le=diagnostics.MAX_PING_SIZE)
    src_address: str | None = Field(default=None, max_length=45)


class TracerouteRequest(BaseModel):
    address: str = Field(min_length=1, max_length=253)
    max_hops: int = Field(default=20, ge=1, le=diagnostics.MAX_TRACEROUTE_HOPS)


class TorchRequest(BaseModel):
    interface: str = Field(min_length=1, max_length=64)
    seconds: int = Field(default=5, ge=1, le=diagnostics.MAX_TORCH_SECONDS)
    ip: str | None = Field(default=None, max_length=45)


class IpStatusRequest(BaseModel):
    ip: str = Field(min_length=1, max_length=45)


Tool = Literal["ping", "traceroute", "torch", "ip_status", "interfaces"]


def _get_router(db, router_id: uuid.UUID) -> Router:
    r = db.get(Router, router_id)
    if not r:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Router no encontrado")
    if not r.active:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="El router está desactivado")
    return r


def _run(db, user, router_id: uuid.UUID, tool: Tool, target: str | None, fn):
    r = _get_router(db, router_id)
    try:
        with router_pool.connect_to(r) as api:
            result = fn(api)
    except diagnostics.DiagnosticError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc
    except RouterConnectionError as exc:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc
    except Exception as exc:  # error de RouterOS (comando no soportado, interfaz inexistente…)
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"El router respondió con un error: {exc}",
        ) from exc

    if tool != "interfaces":
        log_event(
            db, AuditAction.RUN_ROUTER_DIAGNOSTIC,
            entity_type="Router", entity_id=str(r.id), entity_name=r.name,
            user_id=user.id, user_name=user.name,
            detail=audit_detail("Diagnóstico remoto ejecutado", tool=tool, target=target),
        )
    return result


@router.get("/routers/{router_id}/interfaces")
def router_interfaces(router_id: uuid.UUID, db: DBSession, user: AdminOrTechnician) -> list[dict]:
    return _run(db, user, router_id, "interfaces", None, diagnostics.list_interfaces)


@router.post("/routers/{router_id}/ping")
def router_ping(router_id: uuid.UUID, payload: PingRequest, db: DBSession, user: AdminOrTechnician) -> dict:
    return _run(
        db, user, router_id, "ping", payload.address,
        lambda api: diagnostics.run_ping(api, payload.address, payload.count, payload.size, payload.src_address),
    )


@router.post("/routers/{router_id}/traceroute")
def router_traceroute(router_id: uuid.UUID, payload: TracerouteRequest, db: DBSession, user: AdminOrTechnician) -> dict:
    return _run(
        db, user, router_id, "traceroute", payload.address,
        lambda api: diagnostics.run_traceroute(api, payload.address, payload.max_hops),
    )


@router.post("/routers/{router_id}/torch")
def router_torch(router_id: uuid.UUID, payload: TorchRequest, db: DBSession, user: AdminOrTechnician) -> dict:
    return _run(
        db, user, router_id, "torch", f"{payload.interface} {payload.ip or ''}".strip(),
        lambda api: diagnostics.run_torch(api, payload.interface, payload.seconds, payload.ip),
    )


@router.post("/routers/{router_id}/ip-status")
def router_ip_status(router_id: uuid.UUID, payload: IpStatusRequest, db: DBSession, user: AdminOrTechnician) -> dict:
    return _run(db, user, router_id, "ip_status", payload.ip, lambda api: diagnostics.ip_status(api, payload.ip))
