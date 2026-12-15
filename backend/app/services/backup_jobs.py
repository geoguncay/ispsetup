"""Respaldos programados y su registro (`BackupRun`): base de datos de ISPSETUP y configuración
de los routers MikroTik.

- Sistema: `pg_dump` (ver `services/backup.py`) en `BACKUP_DIR`.
- Routers: `/export terse` por la API de RouterOS (`/execute ... as-string`, RouterOS 7.8+),
  guardado como `.rsc` en `BACKUP_DIR/routers/<router>/`. El export no incluye contraseñas ni
  claves (no se pide `show-sensitive`). Se marca `changed` si difiere del respaldo anterior.

La retención conserva los últimos `backup_retention` archivos por destino; los registros de
respaldos podados quedan en el historial sin archivo.
"""
from __future__ import annotations

import logging
import os
import re
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

from sqlalchemy.orm import Session

from app.core.config import settings
from app.models.alert import BACKUP_KIND_ROUTER, BACKUP_KIND_SYSTEM, BackupRun
from app.models.router import Router
from app.models.system_settings import SystemSettings
from app.services.backup import BackupError, create_backup

logger = logging.getLogger(__name__)

ROUTER_BACKUP_SUBDIR = "routers"
# Primera línea del export: "# 2026-12-15 20:09:05 by RouterOS 7.25.1" — cambia en cada export.
_EXPORT_HEADER_RE = re.compile(r"^# \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} by RouterOS.*$", re.MULTILINE)


class RouterBackupError(RuntimeError):
    """No se pudo exportar la configuración del router."""


def _local(now: datetime, tz_name: str | None) -> datetime:
    try:
        return now.astimezone(ZoneInfo(tz_name or "UTC"))
    except Exception:
        return now


def _slug(text: str) -> str:
    return re.sub(r"[^A-Za-z0-9_-]+", "-", text).strip("-")[:40] or "router"


def full_path(relative: str) -> str:
    """Ruta absoluta de un archivo de respaldo, sin permitir salir de BACKUP_DIR."""
    base = os.path.realpath(settings.BACKUP_DIR)
    path = os.path.realpath(os.path.join(base, relative))
    if not path.startswith(base + os.sep):
        raise ValueError("Ruta de respaldo inválida")
    return path


def record_run(db: Session, *, kind: str, target_id: str, target_name: str, status: str, trigger: str,
               now: datetime, filename: str | None = None, size_bytes: int | None = None,
               changed: bool | None = None, error: str | None = None) -> BackupRun:
    run = BackupRun(kind=kind, target_id=target_id, target_name=target_name, status=status, trigger=trigger,
                    filename=filename, size_bytes=size_bytes, changed=changed, error=error, created_at=now)
    db.add(run)
    db.commit()
    return run


def prune(db: Session, kind: str, target_id: str, keep: int) -> int:
    """Borra los archivos más antiguos de un destino y conserva `keep` (registros sin archivo)."""
    runs = (
        db.query(BackupRun)
        .filter(BackupRun.kind == kind, BackupRun.target_id == target_id,
                BackupRun.status == "ok", BackupRun.filename.isnot(None))
        .order_by(BackupRun.created_at.desc())
        .all()
    )
    removed = 0
    for run in runs[max(1, keep):]:
        try:
            path = full_path(run.filename)
            if os.path.exists(path):
                os.remove(path)
        except (OSError, ValueError) as exc:
            logger.warning("No se pudo borrar el respaldo %s: %s", run.filename, exc)
        run.filename = None
        removed += 1
    if removed:
        db.commit()
    return removed


def _retention(db: Session) -> int:
    cfg = db.query(SystemSettings).first()
    return max(1, int(cfg.backup_retention if cfg else 14))


# ── Sistema ──────────────────────────────────────────────────────────────────
def run_system_backup(db: Session, trigger: str = "auto", now: datetime | None = None) -> BackupRun:
    now = now or datetime.now(timezone.utc)
    try:
        info = create_backup()
    except BackupError as exc:
        return record_run(db, kind=BACKUP_KIND_SYSTEM, target_id="system", target_name="Base de datos ISPSETUP",
                          status="error", trigger=trigger, now=now, error=str(exc))
    run = record_run(db, kind=BACKUP_KIND_SYSTEM, target_id="system", target_name="Base de datos ISPSETUP",
                     status="ok", trigger=trigger, now=info.created_at, filename=info.filename,
                     size_bytes=info.size_bytes)
    prune(db, BACKUP_KIND_SYSTEM, "system", _retention(db))
    return run


# ── Routers ──────────────────────────────────────────────────────────────────
def export_router_config(router: Router) -> str:
    """Devuelve el `/export terse` del router como texto (RouterOS 7.8+)."""
    from app.services.router.router_pool import router_pool

    with router_pool.connect_to(router) as api:
        rows = list(api("/execute", script="/export terse", **{"as-string": ""}))
    text = (rows[0].get("ret") if rows else "") or ""
    if not text.strip():
        raise RouterBackupError("El router devolvió un export vacío (se requiere RouterOS 7.8 o superior).")
    return text


def _normalized(text: str) -> str:
    return _EXPORT_HEADER_RE.sub("", text).strip()


def _last_ok_content(db: Session, router_id: str) -> str | None:
    last = (
        db.query(BackupRun)
        .filter(BackupRun.kind == BACKUP_KIND_ROUTER, BackupRun.target_id == router_id,
                BackupRun.status == "ok", BackupRun.filename.isnot(None))
        .order_by(BackupRun.created_at.desc())
        .first()
    )
    if last is None:
        return None
    try:
        with open(full_path(last.filename), encoding="utf-8") as fh:
            return fh.read()
    except (OSError, ValueError):
        return None


def run_router_backup(db: Session, router: Router, trigger: str = "auto", now: datetime | None = None,
                      exporter=export_router_config) -> BackupRun:
    now = now or datetime.now(timezone.utc)
    router_id = str(router.id)
    try:
        text = exporter(router)
    except Exception as exc:
        return record_run(db, kind=BACKUP_KIND_ROUTER, target_id=router_id, target_name=router.name,
                          status="error", trigger=trigger, now=now, error=str(exc)[:1000] or exc.__class__.__name__)

    previous = _last_ok_content(db, router_id)
    changed = None if previous is None else _normalized(previous) != _normalized(text)
    folder = f"{_slug(router.name)}-{router_id[:8]}"
    relative = os.path.join(ROUTER_BACKUP_SUBDIR, folder, f"{now.strftime('%Y%m%d_%H%M%S')}.rsc")
    try:
        path = full_path(relative)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as fh:
            fh.write(text)
    except OSError as exc:
        return record_run(db, kind=BACKUP_KIND_ROUTER, target_id=router_id, target_name=router.name,
                          status="error", trigger=trigger, now=now, error=f"No se pudo guardar el archivo: {exc}")
    run = record_run(db, kind=BACKUP_KIND_ROUTER, target_id=router_id, target_name=router.name, status="ok",
                     trigger=trigger, now=now, filename=relative, size_bytes=len(text.encode()), changed=changed)
    prune(db, BACKUP_KIND_ROUTER, router_id, _retention(db))
    return run


# ── Programación ─────────────────────────────────────────────────────────────
def _ran_auto_today(db: Session, kind: str, local_now: datetime, tz_name: str | None) -> bool:
    last = (
        db.query(BackupRun)
        .filter(BackupRun.kind == kind, BackupRun.trigger == "auto")
        .order_by(BackupRun.created_at.desc())
        .first()
    )
    if last is None:
        return False
    created = last.created_at if last.created_at.tzinfo else last.created_at.replace(tzinfo=timezone.utc)
    return _local(created, tz_name).date() == local_now.date()


def run_scheduled(db: Session, now: datetime | None = None, exporter=export_router_config) -> dict[str, int]:
    """Ejecuta los respaldos automáticos del día si es la hora configurada y aún no corrieron."""
    now = now or datetime.now(timezone.utc)
    cfg = db.query(SystemSettings).first()
    result = {"system": 0, "routers": 0, "errors": 0}
    if cfg is None:
        return result
    local_now = _local(now, cfg.loc_timezone)
    if local_now.hour < cfg.backup_hour:
        return result

    if cfg.backup_auto_enabled and not _ran_auto_today(db, BACKUP_KIND_SYSTEM, local_now, cfg.loc_timezone):
        run = run_system_backup(db, "auto", now)
        result["system"] = 1
        result["errors"] += run.status != "ok"

    if cfg.router_backup_enabled and not _ran_auto_today(db, BACKUP_KIND_ROUTER, local_now, cfg.loc_timezone):
        for router in db.query(Router).filter(Router.active.is_(True)).order_by(Router.name).all():
            run = run_router_backup(db, router, "auto", now, exporter=exporter)
            result["routers"] += 1
            result["errors"] += run.status != "ok"
    return result
