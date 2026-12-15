"""
Respaldos: ajustes de los respaldos automáticos, historial (`BackupRun`), descarga y respaldo
manual de la configuración de un router. El respaldo manual de la BD sigue en
`POST /settings/system/backup` (y ahora también queda en este historial).
"""
import os
import uuid

from fastapi import APIRouter, HTTPException, Query, status
from fastapi.responses import FileResponse

from app.core.deps import AdminOnly, DBSession
from app.models.alert import BackupRun
from app.models.router import Router
from app.models.system_settings import SystemSettings
from app.schemas.alert import BackupRunPage, BackupRunRead, BackupSettings
from app.services import backup_jobs
from app.services.audit_service import AuditAction, audit_detail, log_event

router = APIRouter(prefix="/backups", tags=["backups"])

ROUTER_BACKUP_WAIT_SECONDS = 120


def _settings(db) -> SystemSettings:
    cfg = db.query(SystemSettings).first()
    if cfg is None:
        cfg = SystemSettings()
        db.add(cfg)
        db.commit()
        db.refresh(cfg)
    return cfg


@router.get("/settings", response_model=BackupSettings)
def get_backup_settings(db: DBSession, _: AdminOnly) -> BackupSettings:
    cfg = _settings(db)
    return BackupSettings(
        backup_auto_enabled=bool(cfg.backup_auto_enabled), router_backup_enabled=bool(cfg.router_backup_enabled),
        backup_hour=cfg.backup_hour, backup_retention=cfg.backup_retention,
    )


@router.put("/settings", response_model=BackupSettings)
def update_backup_settings(payload: BackupSettings, db: DBSession, current_user: AdminOnly) -> BackupSettings:
    cfg = _settings(db)
    for k, v in payload.model_dump().items():
        setattr(cfg, k, v)
    db.commit()
    log_event(
        db, AuditAction.UPDATE_BACKUP_SETTINGS,
        entity_type="SystemSettings", user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Ajustes de respaldos actualizados", **payload.model_dump()),
    )
    return get_backup_settings(db, current_user)


@router.get("/runs", response_model=BackupRunPage)
def list_runs(
    db: DBSession,
    _: AdminOnly,
    kind: str | None = Query(None, pattern="^(system|router)$"),
    target_id: str | None = None,
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=200),
) -> BackupRunPage:
    q = db.query(BackupRun)
    if kind:
        q = q.filter(BackupRun.kind == kind)
    if target_id:
        q = q.filter(BackupRun.target_id == target_id)
    total = q.count()
    items = q.order_by(BackupRun.created_at.desc()).offset((page - 1) * page_size).limit(page_size).all()
    return BackupRunPage(items=items, total=total, page=page, page_size=page_size)


@router.get("/runs/{run_id}/download")
def download_run(run_id: uuid.UUID, db: DBSession, _: AdminOnly) -> FileResponse:
    run = db.get(BackupRun, run_id)
    if not run or not run.filename:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Respaldo no disponible")
    try:
        path = backup_jobs.full_path(run.filename)
    except ValueError:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Ruta de respaldo inválida") from None
    if not os.path.exists(path):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="El archivo ya no existe en el servidor")
    if run.kind == "router":
        download_name = f"{run.target_name}_{run.created_at.strftime('%Y%m%d_%H%M')}.rsc"
        media = "text/plain"
    else:
        download_name = os.path.basename(run.filename)
        media = "application/sql"
    return FileResponse(path, media_type=media, filename=download_name)


@router.post("/routers/{router_id}", response_model=BackupRunRead)
def run_router_backup_now(router_id: uuid.UUID, db: DBSession, current_user: AdminOnly) -> BackupRun:
    """Exporta ahora la configuración del router (lo ejecuta el worker, que tiene BACKUP_DIR)."""
    router_row = db.get(Router, router_id)
    if not router_row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Router no encontrado")
    from celery.exceptions import TimeoutError as CeleryTimeoutError

    from app.workers.backup import run_router_backup

    try:
        outcome = run_router_backup.apply_async(args=[str(router_id)]).get(
            timeout=ROUTER_BACKUP_WAIT_SECONDS, disable_sync_subtasks=False)
    except CeleryTimeoutError:
        raise HTTPException(status_code=status.HTTP_504_GATEWAY_TIMEOUT,
                            detail="El respaldo sigue en curso; revisa el historial en unos minutos.") from None
    except Exception as exc:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                            detail=f"No se pudo ejecutar el respaldo en el worker: {exc}") from exc
    run = db.get(BackupRun, uuid.UUID(outcome["run_id"])) if outcome.get("run_id") else None
    log_event(
        db, AuditAction.RUN_ROUTER_BACKUP,
        entity_type="Router", entity_id=router_row.id, entity_name=router_row.name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Respaldo de configuración " + ("generado" if outcome["ok"] else "fallido"),
                            error=outcome.get("error")),
    )
    if run is None:
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=outcome.get("error"))
    return run
