"""Clientes: importación de archivos y trabajos de importación."""

import ipaddress
import logging
import re
import uuid
from datetime import datetime

from fastapi import APIRouter, File, HTTPException, UploadFile, status

from app.core.deps import AdminOrTechnician, DBSession
from app.models.client import Client
from app.schemas.client_import import BulkImportPayload, ImportValidationResponse
from app.services.audit_service import AuditAction, audit_detail, log_event

logger = logging.getLogger(__name__)


router = APIRouter()





MAX_IMPORT_FILE_BYTES = 5 * 1024 * 1024

MAX_IMPORT_ROWS = 5000



def _xlsx_cell_to_str(value) -> str:
    """Convierte una celda de Excel a texto sin perder cédulas/teléfonos numéricos."""
    from datetime import date
    if value is None:
        return ""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    if isinstance(value, datetime):
        return value.date().isoformat() if value.time().replace(microsecond=0).isoformat() == "00:00:00" else value.isoformat(sep=" ")
    if isinstance(value, date):
        return value.isoformat()
    return str(value).strip()



@router.post("/import/parse")
async def parse_import_file(_: AdminOrTechnician, file: UploadFile = File(...)) -> dict:
    """Lee la primera hoja de un .xlsx y devuelve encabezados y filas como texto."""
    import io

    from openpyxl import load_workbook

    if not (file.filename or "").lower().endswith(".xlsx"):
        raise HTTPException(status_code=400, detail="Solo se admiten archivos .xlsx (o CSV).")
    content = await file.read(MAX_IMPORT_FILE_BYTES + 1)
    if len(content) > MAX_IMPORT_FILE_BYTES:
        raise HTTPException(status_code=413, detail="El archivo supera el máximo de 5 MB.")
    try:
        wb = load_workbook(io.BytesIO(content), read_only=True, data_only=True)
        ws = wb.worksheets[0]
        rows = [[_xlsx_cell_to_str(c) for c in r] for r in ws.iter_rows(values_only=True)]
        wb.close()
    except Exception:
        raise HTTPException(status_code=400, detail="No se pudo leer el archivo Excel. Verifica que no esté dañado ni protegido con contraseña.") from None
    rows = [r for r in rows if any(v != "" for v in r)]
    if not rows:
        raise HTTPException(status_code=400, detail="El archivo está vacío.")
    if len(rows) - 1 > MAX_IMPORT_ROWS:
        raise HTTPException(status_code=413, detail=f"El archivo supera el máximo de {MAX_IMPORT_ROWS} clientes por importación.")
    width = max(len(r) for r in rows)
    rows = [r + [""] * (width - len(r)) for r in rows]
    return {"headers": rows[0], "rows": rows[1:]}



@router.post("/import/validate", response_model=ImportValidationResponse)
def validate_import_data(
    payload: list[dict],
    db: DBSession,
    _: AdminOrTechnician,
    on_duplicate: str = "skip",
) -> ImportValidationResponse:
    """
    Valida un listado de filas JSON provenientes del CSV mapeado en el frontend.
    Verifica campos requeridos, duplicados de cédula, validez de cédula ecuatoriana,
    disponibilidad de IP o usuario PPPoE en el router, etc.
    """
    import uuid

    from app.core.validators import normalize_person_name, validate_ecuadorian_cedula
    from app.models.plan import Plan
    from app.models.pppoe_secret import PPPoESecret
    from app.models.router import Router
    from app.models.static_ip import StaticIP
    from app.schemas.client_import import CSVRowValidation, ImportValidationResponse

    def split_name_helper(full_name: str) -> tuple[str, str]:
        trimmed = (full_name or "").strip()
        if ',' in trimmed:
            parts = trimmed.split(',')
            return parts[0].strip(), ",".join(parts[1:]).strip()
        words = trimmed.split()
        if len(words) <= 1:
            return "", trimmed
        elif len(words) == 2:
            return words[1], words[0]
        elif len(words) == 3:
            return " ".join(words[1:]), words[0]
        else:
            middle = len(words) // 2
            return " ".join(words[middle:]), " ".join(words[:middle])

    rows_validation = []
    detected_routers = set()
    detected_plans = set()
    
    seen_cedulas = set()
    seen_ips = {}  # router_id/name -> set
    seen_ppp_users = {}  # router_id/name -> set

    for idx, row in enumerate(payload):
        errors = []
        warnings = []
        is_update = False
        
        last_name = row.get("apellidos", "").strip() if row.get("apellidos") else ""
        first_name = row.get("nombres", "").strip() if row.get("nombres") else ""

        if not last_name and not first_name and row.get("nombre"):
            last_name, first_name = split_name_helper(row.get("nombre"))

        last_name = normalize_person_name(last_name)
        first_name = normalize_person_name(first_name)
        name = f"{last_name} {first_name}".strip()
        row["nombre"] = name
        row["apellidos"] = last_name
        row["nombres"] = first_name
        cedula = row.get("cedula", "").strip() if row.get("cedula") else ""
        phone = row.get("telefono", "").strip() if row.get("telefono") else ""
        address = row.get("direccion", "").strip() if row.get("direccion") else ""
        access_method = row.get("tipo", "static").strip().lower() if row.get("tipo") else "static"
        medium = row.get("medio", "unspecified").strip().lower() if row.get("medio") else "unspecified"

        if not last_name:
            errors.append("Apellidos son requeridos.")
        if not first_name:
            errors.append("Nombres son requeridos.")
        if not cedula:
            errors.append("La cédula es requerida.")
        if not address:
            errors.append("La dirección es requerida.")

        row["tipo"] = access_method
        row["medio"] = medium

        if len(phone) > 40:
            errors.append("El teléfono no puede superar 40 caracteres.")
        if address and len(address) < 5:
            errors.append("La dirección debe tener al menos 5 caracteres.")
        if len(address) > 255:
            errors.append("La dirección no puede superar 255 caracteres.")
        if len(last_name) > 60 or len(first_name) > 60:
            errors.append("Apellidos y nombres no pueden superar 60 caracteres cada uno.")
        _email = (row.get("email") or "").strip()
        if _email and ("@" not in _email or len(_email) > 100):
            errors.append("El correo electrónico no es válido.")
        _day = str(row.get("dia_inicio_periodo") or "").strip()
        if _day and not (_day.isdigit() and 1 <= int(_day) <= 31):
            errors.append("El día de inicio de período debe ser un número entre 1 y 31.")
        _bs = str(row.get("inicio_facturacion") or "").strip()
        if _bs:
            try:
                datetime.fromisoformat(_bs)
            except ValueError:
                errors.append("La fecha de inicio de facturación debe tener formato AAAA-MM-DD.")

        if access_method not in ("static", "pppoe"):
            errors.append("El método de aprovisionamiento debe ser 'static' o 'pppoe'.")
        if medium not in ("radio", "fiber", "unspecified"):
            errors.append("El medio debe ser 'radio', 'fiber' o 'unspecified'.")

        if cedula:
            if not validate_ecuadorian_cedula(cedula):
                errors.append(f"La cédula o RUC '{cedula}' no es una cédula ecuatoriana válida.")
            elif cedula in seen_cedulas:
                errors.append(f"La cédula '{cedula}' está duplicada dentro del archivo de importación.")
            else:
                seen_cedulas.add(cedula)
                exists_cedula = db.query(Client).filter(Client.cedula == cedula).first()
                if exists_cedula and on_duplicate == "update":
                    is_update = True
                    row["accion"] = "actualizar"
                    warnings.append(f"Ya existe ({exists_cedula.full_name}): se actualizarán sus datos de contacto.")
                elif exists_cedula:
                    errors.append(f"La cédula '{cedula}' ya está registrada en el sistema (pertenece a {exists_cedula.full_name}).")

        router_raw = row.get("router", "").strip() if row.get("router") else ""
        plan_raw = row.get("plan", "").strip() if row.get("plan") else ""

        if router_raw:
            detected_routers.add(router_raw)
        else:
            errors.append("El router es requerido.")

        if plan_raw:
            detected_plans.add(plan_raw)

        router = None
        if router_raw:
            try:
                router_uuid = uuid.UUID(router_raw)
                router = db.get(Router, router_uuid)
            except ValueError:
                router = db.query(Router).filter(Router.name.ilike(router_raw)).first()

            if not router:
                errors.append(f"El router '{router_raw}' no existe en el sistema.")
            elif not router.active:
                errors.append(f"El router '{router.name}' está inactivo.")

        plan = None
        if plan_raw:
            try:
                plan_uuid = uuid.UUID(plan_raw)
                plan = db.get(Plan, plan_uuid)
            except ValueError:
                plan = db.query(Plan).filter(Plan.name.ilike(plan_raw)).first()
            
            if not plan:
                warnings.append(f"El plan '{plan_raw}' no fue encontrado. Se requerirá mapeo.")

        if router and not is_update and access_method == "static":
            ip = row.get("ip", "").strip() if row.get("ip") else ""
            mac = row.get("mac", "").strip() if row.get("mac") else ""
            if not ip:
                errors.append("La dirección IP es requerida para conexiones con IP Estática.")
            else:
                try:
                    ipaddress.ip_address(ip)
                except ValueError:
                    errors.append(f"La IP '{ip}' no tiene un formato válido.")
                router_key = str(router.id)
                if router_key not in seen_ips:
                    seen_ips[router_key] = set()

                if ip in seen_ips[router_key]:
                    errors.append(f"La IP '{ip}' está duplicada en este router dentro del archivo de importación.")
                else:
                    seen_ips[router_key].add(ip)
                    exists_ip = db.query(StaticIP).filter(
                        StaticIP.router_id == router.id,
                        StaticIP.ip == ip
                    ).first()
                    if exists_ip:
                        errors.append(f"La dirección IP '{ip}' ya está asignada a otro cliente en este router.")

            if mac and not re.fullmatch(r"([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}", mac):
                errors.append("La dirección MAC debe tener formato XX:XX:XX:XX:XX:XX.")

        elif router and not is_update and access_method == "pppoe":
            ppp_username = row.get("ppp_username", "").strip() if row.get("ppp_username") else ""
            ppp_password = row.get("ppp_password", "").strip() if row.get("ppp_password") else ""

            if not ppp_username:
                errors.append("El usuario PPPoE es requerido.")
            else:
                router_key = str(router.id)
                if router_key not in seen_ppp_users:
                    seen_ppp_users[router_key] = set()

                if ppp_username in seen_ppp_users[router_key]:
                    errors.append(f"El usuario PPPoE '{ppp_username}' está duplicado en este router dentro del archivo.")
                else:
                    seen_ppp_users[router_key].add(ppp_username)
                    exists_user = db.query(PPPoESecret).filter(
                        PPPoESecret.router_id == router.id,
                        PPPoESecret.ppp_username == ppp_username
                    ).first()
                    if exists_user:
                        errors.append(f"El usuario PPPoE '{ppp_username}' ya está asignado en este router.")

            if not ppp_password:
                errors.append("La contraseña PPPoE es requerida.")
            if not plan_raw:
                errors.append("El plan es obligatorio para conexiones PPPoE.")

        rows_validation.append(
            CSVRowValidation(
                index=idx,
                data=row,
                valid=len(errors) == 0,
                errors=errors,
                warnings=warnings
            )
        )

    valid_count = sum(1 for r in rows_validation if r.valid)
    return ImportValidationResponse(
        rows=rows_validation,
        total_rows=len(payload),
        valid_rows=valid_count,
        invalid_rows=len(payload) - valid_count,
        detected_routers=sorted(detected_routers),
        detected_plans=sorted(detected_plans)
    )



MAX_IMPORT_JOB_ROWS = 5000



def _import_job_dict(job) -> dict:
    return {
        "id": str(job.id),
        "kind": job.kind,
        "status": job.status,
        "created_at": job.created_at.isoformat() if job.created_at else None,
        "finished_at": job.finished_at.isoformat() if job.finished_at else None,
        "total": job.total,
        "processed": job.processed,
        "imported_count": job.imported_count,
        "updated_count": job.updated_count,
        "failed_count": job.failed_count,
        "sync_pending_count": job.sync_pending_count,
        "params": {k: v for k, v in (job.params or {}).items() if k != "results"},
        "has_results": bool((job.params or {}).get("results")),
        "failures": job.failures if job.status in ("done", "failed") else [],
        "error": job.error,
    }



@router.post("/import/jobs", status_code=status.HTTP_202_ACCEPTED)
def create_import_job(payload: BulkImportPayload, db: DBSession, current_user: AdminOrTechnician) -> dict:
    """Encola la importación en segundo plano y devuelve el trabajo para consultar su avance."""
    from app.models.client_import_job import ClientImportJob
    from app.workers.client_import import run_client_import

    if not payload.clients:
        raise HTTPException(status_code=400, detail="No hay clientes para importar.")
    if len(payload.clients) > MAX_IMPORT_JOB_ROWS:
        raise HTTPException(status_code=413, detail=f"Máximo {MAX_IMPORT_JOB_ROWS} clientes por importación.")
    job = ClientImportJob(
        user_id=current_user.id, total=len(payload.clients), payload=payload.clients, on_duplicate=payload.on_duplicate,
    )
    db.add(job)
    db.commit()
    try:
        run_client_import.apply_async(args=[str(job.id)])
    except Exception:
        job.status, job.error, job.payload = "failed", "No se pudo encolar la importación (¿Redis/Celery no disponible?).", []
        db.commit()
        raise HTTPException(status_code=503, detail=job.error) from None
    return _import_job_dict(job)



@router.get("/import/jobs")
def list_import_jobs(db: DBSession, current_user: AdminOrTechnician, limit: int = 10) -> list[dict]:
    """Operaciones masivas recientes (las propias; el administrador ve todas), sin el detalle de fallos."""
    from app.models.client_import_job import ClientImportJob

    q = db.query(ClientImportJob)
    if current_user.role != "admin":
        q = q.filter(ClientImportJob.user_id == current_user.id)
    jobs = q.order_by(ClientImportJob.created_at.desc()).limit(max(1, min(limit, 50))).all()
    return [{**_import_job_dict(j), "failures": []} for j in jobs]



@router.get("/import/jobs/{job_id}")
def get_import_job(job_id: uuid.UUID, db: DBSession, current_user: AdminOrTechnician) -> dict:
    from app.models.client_import_job import ClientImportJob

    job = db.get(ClientImportJob, job_id)
    if job is None or (job.user_id != current_user.id and current_user.role != "admin"):
        raise HTTPException(status_code=404, detail="Importación no encontrada.")
    return _import_job_dict(job)



@router.post("/import/commit")
def commit_import_clients(
    payload: BulkImportPayload,
    db: DBSession,
    current_user: AdminOrTechnician
) -> dict:
    """
    Importación definitiva, síncrona, de una lista de clientes pre-validados.
    Cada cliente se crea por separado: si uno falla se registra el error y se continúa.
    Para lotes grandes, el asistente usa `POST /clients/import/jobs` (segundo plano).
    """
    from app.services.client_import import import_clients

    successes, failures = import_clients(db, payload.clients, on_duplicate=payload.on_duplicate)
    updated_count = sum(1 for s in successes if s.get("updated"))

    sync_pending_count = sum(1 for s in successes if s.get("sync_pending"))
    log_event(
        db, AuditAction.IMPORT_CLIENT_FILE,
        entity_type="ClientImport", entity_id=uuid.uuid4(),
        entity_name="Importación masiva de clientes",
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail(
            "Importación masiva de clientes finalizada",
            total=len(payload.clients), imported_count=len(successes) - updated_count,
            updated_count=updated_count,
            failed_count=len(failures), sync_pending_count=sync_pending_count,
        ),
    )
    return {
        "success": len(failures) == 0,
        "total": len(payload.clients),
        "imported_count": len(successes) - updated_count,
        "updated_count": updated_count,
        "failed_count": len(failures),
        "sync_pending_count": sync_pending_count,
        "successes": successes,
        "failures": failures,
    }
