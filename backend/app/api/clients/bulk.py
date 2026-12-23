"""Clientes: operaciones masivas (cambio de plan, migración de router, importación completa)."""

import logging
import uuid

from fastapi import APIRouter, HTTPException, status

from app.api.clients.imports import _import_job_dict
from app.core.deps import AdminOnly, AdminOrTechnician, DBSession
from app.schemas.bulk_full_import import FullImportSpec
from app.schemas.bulk_migrate_router import MigrationSpec
from app.schemas.bulk_plan_change import PlanChangeSpec

logger = logging.getLogger(__name__)

router = APIRouter()




@router.post("/bulk/plan-change/preview")
def preview_bulk_plan_change(spec: PlanChangeSpec, db: DBSession, _: AdminOrTechnician) -> dict:
    """Simula el cambio de plan masivo sin aplicar nada: qué cambia, qué se omite y el monto de los ajustes."""
    from app.services.bulk.change_plan import SelectionTooLargeError, build_plan_changes, summarize

    try:
        return summarize(build_plan_changes(db, spec))
    except SelectionTooLargeError as e:
        raise HTTPException(status_code=413, detail=str(e)) from e



def _enqueue_job(db, job, task_args: list) -> dict:
    from app.workers.client_import import run_client_import

    try:
        run_client_import.apply_async(args=task_args)
    except Exception:
        job.status, job.error, job.payload = "failed", "No se pudo encolar la operación (¿Redis/Celery no disponible?).", []
        db.commit()
        raise HTTPException(status_code=503, detail=job.error) from None
    return _import_job_dict(job)



@router.post("/bulk/plan-change/jobs", status_code=status.HTTP_202_ACCEPTED)
def create_bulk_plan_change_job(spec: PlanChangeSpec, db: DBSession, current_user: AdminOrTechnician) -> dict:
    """Encola el cambio de plan masivo. Recalcula la selección en el servidor al crear el trabajo."""
    from app.models.client_import_job import ClientImportJob
    from app.services.bulk.change_plan import SelectionTooLargeError, build_plan_changes, summarize

    try:
        build = build_plan_changes(db, spec)
    except SelectionTooLargeError as e:
        raise HTTPException(status_code=413, detail=str(e)) from e
    if not build.items:
        raise HTTPException(status_code=400, detail="No hay clientes a los que aplicar el cambio de plan.")
    summary = summarize(build, sample=0)
    job = ClientImportJob(
        user_id=current_user.id, kind="change_plan", total=len(build.items), payload=build.items,
        params={
            "apply": spec.apply,
            "summary": {k: summary[k] for k in ("to_change", "skipped", "adjustments_count", "adjustment_total", "transitions")},
        },
    )
    db.add(job)
    db.commit()
    return _enqueue_job(db, job, [str(job.id)])



@router.post("/bulk/plan-change/jobs/{job_id}/retry", status_code=status.HTTP_202_ACCEPTED)
def retry_bulk_plan_change_job(job_id: uuid.UUID, db: DBSession, current_user: AdminOrTechnician) -> dict:
    """Crea un trabajo nuevo solo con los clientes que fallaron en `job_id`."""
    from app.models.client_import_job import ClientImportJob

    old = db.get(ClientImportJob, job_id)
    if old is None or old.kind != "change_plan" or (old.user_id != current_user.id and current_user.role != "admin"):
        raise HTTPException(status_code=404, detail="Operación no encontrada.")
    if old.status != "done" or not old.failures:
        raise HTTPException(status_code=400, detail="No hay clientes fallidos para reintentar.")
    items = [{k: f.get(k) for k in ("client_id", "new_plan_id", "name", "cedula", "old_plan", "new_plan")} for f in old.failures]
    job = ClientImportJob(
        user_id=current_user.id, kind="change_plan", total=len(items), payload=items,
        params={"apply": (old.params or {}).get("apply", "immediate"), "retry_of": str(old.id)},
    )
    db.add(job)
    db.commit()
    return _enqueue_job(db, job, [str(job.id)])



@router.post("/bulk/router-migration/preview")
def preview_router_migration(spec: MigrationSpec, db: DBSession, _: AdminOnly) -> dict:
    """Simula la migración entre routers sin tocar nada: qué se migra y qué tiene conflictos."""
    from app.services.bulk.migrate_router import (
        MigrationSpecError,
        SelectionTooLargeError,
        build_migration,
        summarize,
    )

    try:
        return summarize(build_migration(db, spec))
    except MigrationSpecError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except SelectionTooLargeError as e:
        raise HTTPException(status_code=413, detail=str(e)) from e



@router.post("/bulk/router-migration/jobs", status_code=status.HTTP_202_ACCEPTED)
def create_router_migration_job(spec: MigrationSpec, db: DBSession, current_user: AdminOnly) -> dict:
    """Encola la migración de los clientes sin conflicto; los que tienen conflicto no se tocan."""
    from app.models.client_import_job import ClientImportJob
    from app.services.bulk.migrate_router import (
        MigrationSpecError,
        SelectionTooLargeError,
        build_migration,
    )

    try:
        build = build_migration(db, spec)
    except MigrationSpecError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except SelectionTooLargeError as e:
        raise HTTPException(status_code=413, detail=str(e)) from e
    if not build.items:
        raise HTTPException(status_code=400, detail="No hay clientes que migrar (revisa los conflictos de la simulación).")
    job = ClientImportJob(
        user_id=current_user.id, kind="migrate_router", total=len(build.items), payload=build.items,
        params={
            "from_router_id": str(spec.from_router_id), "to_router_id": str(spec.to_router_id),
            "from_router": build.from_router.name, "to_router": build.to_router.name,
            "conflicts_skipped": len(build.conflicts),
        },
    )
    db.add(job)
    db.commit()
    return _enqueue_job(db, job, [str(job.id)])



def _migration_job_for(db, job_id: uuid.UUID, current_user):
    from app.models.client_import_job import ClientImportJob

    old = db.get(ClientImportJob, job_id)
    if old is None or old.kind != "migrate_router" or (old.user_id != current_user.id and current_user.role != "admin"):
        raise HTTPException(status_code=404, detail="Operación no encontrada.")
    if old.status != "done":
        raise HTTPException(status_code=400, detail="La migración todavía no terminó.")
    return old



@router.post("/bulk/router-migration/jobs/{job_id}/retry", status_code=status.HTTP_202_ACCEPTED)
def retry_router_migration_job(job_id: uuid.UUID, db: DBSession, current_user: AdminOnly) -> dict:
    """Nuevo trabajo solo con los clientes que fallaron (se revalidan al ejecutar)."""
    from app.models.client_import_job import ClientImportJob
    from app.services.bulk.migrate_router import ITEM_KEYS

    old = _migration_job_for(db, job_id, current_user)
    if not old.failures:
        raise HTTPException(status_code=400, detail="No hay clientes fallidos para reintentar.")
    items = [{k: f.get(k) for k in ITEM_KEYS} for f in old.failures]
    params = {k: v for k, v in (old.params or {}).items() if k in ("from_router_id", "to_router_id", "from_router", "to_router")}
    job = ClientImportJob(user_id=current_user.id, kind="migrate_router", total=len(items), payload=items,
                          params={**params, "retry_of": str(old.id)})
    db.add(job)
    db.commit()
    return _enqueue_job(db, job, [str(job.id)])



@router.post("/bulk/router-migration/jobs/{job_id}/revert", status_code=status.HTTP_202_ACCEPTED)
def revert_router_migration_job(job_id: uuid.UUID, db: DBSession, current_user: AdminOnly) -> dict:
    """Migración inversa de los clientes migrados con éxito por `job_id` (origen y destino intercambiados)."""
    from app.models.client_import_job import ClientImportJob
    from app.services.bulk.migrate_router import ITEM_KEYS

    old = _migration_job_for(db, job_id, current_user)
    results = (old.params or {}).get("results") or []
    if not results:
        raise HTTPException(status_code=400, detail="Esta migración no movió clientes; no hay nada que revertir.")
    items = [{**{k: r.get(k) for k in ITEM_KEYS}, "from_ip": r.get("to_ip"), "to_ip": r.get("from_ip")} for r in results]
    p = old.params or {}
    job = ClientImportJob(
        user_id=current_user.id, kind="migrate_router", total=len(items), payload=items,
        params={
            "from_router_id": p["to_router_id"], "to_router_id": p["from_router_id"],
            "from_router": p.get("to_router"), "to_router": p.get("from_router"), "revert_of": str(old.id),
        },
    )
    db.add(job)
    db.commit()
    return _enqueue_job(db, job, [str(job.id)])



@router.post("/bulk/full-import/preview")
def preview_full_import(spec: FullImportSpec, db: DBSession, _: AdminOnly) -> dict:
    """Compara el archivo con la base: «Antes → Después» por cliente, sin aplicar nada."""
    from app.services.bulk.full_import import FullImportError, build_full_import, summarize

    try:
        return summarize(build_full_import(db, spec), list(spec.groups))
    except FullImportError as e:
        raise HTTPException(status_code=413, detail=str(e)) from e



@router.post("/bulk/full-import/jobs", status_code=status.HTTP_202_ACCEPTED)
def create_full_import_job(spec: FullImportSpec, db: DBSession, current_user: AdminOnly) -> dict:
    """Encola solo los cambios de los grupos autorizados; recalcula la comparación en el servidor."""
    from app.models.client_import_job import ClientImportJob
    from app.services.bulk.full_import import FullImportError, build_full_import, select_items

    try:
        build = build_full_import(db, spec)
    except FullImportError as e:
        raise HTTPException(status_code=413, detail=str(e)) from e
    items = select_items(build, list(spec.groups))
    if not items:
        raise HTTPException(status_code=400, detail="No hay cambios que aplicar con los grupos elegidos.")
    job = ClientImportJob(
        user_id=current_user.id, kind="import_full", total=len(items), payload=items,
        params={"groups": list(spec.groups), "plan_apply": spec.plan_apply, "unchanged": build["unchanged"]},
    )
    db.add(job)
    db.commit()
    return _enqueue_job(db, job, [str(job.id)])
