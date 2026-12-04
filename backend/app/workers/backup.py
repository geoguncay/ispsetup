"""Tarea Celery: respaldo de la base de datos (cola `default`, donde está pg_dump y BACKUP_DIR)."""
from app.services.backup import BackupError, create_backup
from app.workers.celery_app import celery_app


@celery_app.task(name="app.workers.backup.run_backup", ignore_result=False)
def run_backup() -> dict:
    """Devuelve {ok, filename, size_bytes, created_at} o {ok: False, error}; no lanza por fallos esperados."""
    try:
        info = create_backup()
    except BackupError as exc:
        return {"ok": False, "error": str(exc)}
    return {
        "ok": True,
        "filename": info.filename,
        "size_bytes": info.size_bytes,
        "created_at": info.created_at.isoformat(),
    }
