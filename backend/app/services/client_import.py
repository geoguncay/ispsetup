"""
Servicio de importación masiva de clientes.

Lo usan el endpoint síncrono `POST /clients/import/commit` y el trabajo en segundo plano
(`app.workers.client_import`). Cada fila se valida con `ClientCreate` y se guarda en su propio
savepoint: una fila mala se reporta en `failures` y no detiene el resto. La sincronización con
MikroTik ocurre fuera del savepoint; si falla, se encola y el cliente se conserva.
"""
import logging
import uuid
from collections.abc import Callable
from datetime import datetime

from sqlalchemy.orm import Session

from app.services.router.plan_params import plan_burst_kwargs
from app.models.client import Client
from app.core.validators import normalize_person_name
from app.schemas.client import ClientCreate

_logger = logging.getLogger(__name__)


def import_clients(
    db: Session,
    rows: list[dict],
    on_progress: Callable[[int, int, int], None] | None = None,
    on_duplicate: str = "skip",
) -> tuple[list[dict], list[dict]]:
    """Importa `rows` (dicts con forma de ClientCreate). Devuelve (successes, failures).

    `on_progress(procesadas, importadas, fallidas)` se invoca tras cada fila.
    Con `on_duplicate="update"`, un cliente existente (misma cédula) recibe los datos de contacto
    no vacíos del archivo (nombres, teléfono, dirección, correo); no se tocan plan, IP ni PPPoE.
    Esas filas se devuelven en `successes` con `"updated": True`.
    """
    from pydantic import ValidationError
    from app.models.router import Router
    from app.models.plan import Plan
    from app.models.static_ip import StaticIP
    from app.models.pppoe_secret import PPPoESecret
    from app.models.pppoe_profile import PPPoEProfile
    from app.models.client_plan import ClientPlan
    from app.models.custom_service import CustomService
    from app.services.router.address_list import sync_ip_in_address_list, get_clean_list_name
    from app.services.router.queue import sync_client_queue, get_clean_parent_name
    from app.services.router.pppoe import sync_pppoe_secret_in_router, sync_pppoe_profile_in_router
    from app.core.security import encrypt_secret
    from app.services.router.sync_queue import enqueue_sync

    successes = []
    failures = []
    
    for idx, raw_row in enumerate(rows):
        _raw_name = (raw_row.get("full_name") or f"{raw_row.get('last_name') or ''} {raw_row.get('first_name') or ''}".strip() or f"Fila {idx + 1}")
        _raw_cedula = raw_row.get("cedula")
        try:
            # Nombres y apellidos siempre normalizados (el navegador no es la autoridad).
            raw_row = {
                **raw_row,
                **{k: normalize_person_name(raw_row[k]) for k in ("last_name", "first_name") if raw_row.get(k)},
            }
            try:
                client_data = ClientCreate.model_validate(raw_row)
            except ValidationError as ve:
                _msgs = "; ".join(
                    f"{'.'.join(str(x) for x in err['loc'])}: {err['msg'].removeprefix('Value error, ')}"
                    for err in ve.errors()
                )
                raise Exception(f"Datos inválidos: {_msgs}")
            if on_duplicate == "update":
                existing = db.query(Client).filter(Client.cedula == client_data.cedula).first()
                if existing:
                    with db.begin_nested():
                        if client_data.last_name:
                            existing.last_name = client_data.last_name
                        if client_data.first_name:
                            existing.first_name = client_data.first_name
                        if client_data.last_name or client_data.first_name:
                            existing.full_name = f"{existing.last_name or ''} {existing.first_name or ''}".strip() or existing.full_name
                        if client_data.phone:
                            existing.phone = client_data.phone
                        if client_data.address:
                            existing.address = client_data.address
                        if client_data.email:
                            existing.email = client_data.email
                    db.commit()
                    successes.append({
                        "name": existing.full_name,
                        "cedula": client_data.cedula,
                        "sync_pending": False,
                        "updated": True,
                    })
                    if on_progress:
                        on_progress(idx + 1, len(successes), len(failures))
                    continue
            with db.begin_nested():
                r = db.get(Router, client_data.router_id)
                if not r or not r.active:
                    raise Exception("El router especificado no existe o está inactivo.")
                
                exists = db.query(Client).filter(Client.cedula == client_data.cedula).first()
                if exists:
                    raise Exception(f"Ya existe un cliente con la cédula {client_data.cedula}.")
                
                if client_data.plan_id:
                    p = db.get(Plan, client_data.plan_id)
                    if not p:
                        raise Exception("El plan especificado no existe.")
                
                if client_data.access_method == "static":
                    if not client_data.ip:
                        raise Exception("La dirección IP es obligatoria para conexiones con IP Estática.")
                    exists_ip = db.query(StaticIP).filter(
                        StaticIP.router_id == client_data.router_id,
                        StaticIP.ip == client_data.ip
                    ).first()
                    if exists_ip:
                        raise Exception(f"La dirección IP {client_data.ip} ya está asignada en este router.")
                
                elif client_data.access_method == "pppoe":
                    if not client_data.ppp_username:
                        raise Exception("El usuario PPPoE es obligatorio para conexiones PPPoE.")
                    if not client_data.ppp_password:
                        raise Exception("La contraseña PPPoE es obligatoria para conexiones PPPoE.")
                    if not client_data.plan_id:
                        raise Exception("El plan es obligatorio para conexiones PPPoE.")
                    
                    exists_user = db.query(PPPoESecret).filter(
                        PPPoESecret.router_id == client_data.router_id,
                        PPPoESecret.ppp_username == client_data.ppp_username
                    ).first()
                    if exists_user:
                        raise Exception(f"El usuario PPPoE '{client_data.ppp_username}' ya está asignado en este router.")
                    
                    plan = db.get(Plan, client_data.plan_id)
                    profile = db.query(PPPoEProfile).filter(
                        PPPoEProfile.router_id == client_data.router_id,
                        PPPoEProfile.name == plan.name
                    ).first()
                    if not profile:
                        profile = PPPoEProfile(
                            name=plan.name,
                            speed_down_mbps=plan.speed_down_mbps,
                            speed_up_mbps=plan.speed_up_mbps,
                            router_id=client_data.router_id
                        )
                        db.add(profile)
                        db.flush()
                    
                client = Client(
                    full_name=f"{client_data.last_name} {client_data.first_name}".strip(),
                    last_name=client_data.last_name,
                    first_name=client_data.first_name,
                    cedula=client_data.cedula,
                    phone=client_data.phone,
                    address=client_data.address,
                    latitude=client_data.latitude,
                    longitude=client_data.longitude,
                    router_id=client_data.router_id,
                    access_method=client_data.access_method,
                    medium=client_data.medium,
                    active=True,
                    email=client_data.email,
                    billing_start=client_data.billing_start,
                    billing_period_start_day=client_data.billing_period_start_day,
                    invoice_advance_days=client_data.invoice_advance_days,
                    billing_type=client_data.billing_type,
                    auto_apply_payment=client_data.auto_apply_payment,
                    use_auto_credit=client_data.use_auto_credit,
                    separate_proration=client_data.separate_proration,
                )
                if client_data.custom_service_ids:
                    client.custom_services = db.query(CustomService).filter(CustomService.id.in_(client_data.custom_service_ids)).all()
                if client_data.created_at:
                    client.created_at = client_data.created_at
                db.add(client)
                db.flush()
                
                if client_data.plan_id:
                    client_plan = ClientPlan(
                        cliente_id=client.id,
                        plan_id=client_data.plan_id,
                        fecha_inicio=datetime.now(),
                        estado="activo",
                    )
                    db.add(client_plan)
                
                if client_data.access_method == "static" and client_data.ip:
                    static_ip = StaticIP(
                        client_id=client.id,
                        ip=client_data.ip,
                        mac=client_data.mac,
                        router_id=client_data.router_id,
                        notes=client_data.notes_ip,
                    )
                    db.add(static_ip)
                    # Precalcular addr_list_name aquí (solo acceso a BD, no MikroTik)
                    p = db.get(Plan, client_data.plan_id) if client_data.plan_id else None
                    addr_list_name = get_clean_list_name(r.address_list or (p.address_list if p else None))

                elif client_data.access_method == "pppoe" and client_data.ppp_username and client_data.ppp_password:
                    pppoe_sec = PPPoESecret(
                        client_id=client.id,
                        ppp_username=client_data.ppp_username,
                        ppp_password=encrypt_secret(client_data.ppp_password),
                        profile_id=profile.id,
                        router_id=client_data.router_id,
                    )
                    db.add(pppoe_sec)
                    db.flush()  # genera pppoe_sec.id antes del commit

            # ── Cliente en BD confirmado ──────────────────────────────────────
            db.commit()

            # ── Sync MikroTik (fuera del savepoint; falla → encolar, nunca revertir el cliente) ──
            _sync_pending = False

            if client_data.access_method == "static" and client_data.ip:
                try:
                    sync_ip_in_address_list(r, client_data.ip, client.full_name, list_name=addr_list_name)
                except Exception as _e:
                    enqueue_sync(db, client.router_id, client.id, "add_to_address_list", {
                        "ip": client_data.ip,
                        "client_name": client.full_name,
                        "list_name": addr_list_name or "isp_clientes",
                    })
                    _sync_pending = True
                    _logger.warning(f"[Import] address_list → encolado ({client_data.cedula}): {_e}")
                if p:
                    try:
                        sync_client_queue(
                            router=r,
                            client_name=client.full_name,
                            ip=client_data.ip,
                            speed_up=p.speed_up_kbps,
                            speed_down=p.speed_down_kbps,
                            plan_name=p.name,
                            limit_at_up=p.limit_at_up_kbps,
                            limit_at_down=p.limit_at_down_kbps,
                            burst_threshold_up=p.burst_threshold_up_kbps,
                            burst_threshold_down=p.burst_threshold_down_kbps,
                            **plan_burst_kwargs(p),
                            priority=p.priority,
                            parent=get_clean_parent_name(r.parent_queue or p.parent),
                        )
                    except Exception as _e:
                        enqueue_sync(db, client.router_id, client.id, "add_queue", {
                            "client_name": client.full_name,
                            "ip": client_data.ip,
                            "speed_up": p.speed_up_kbps,
                            "speed_down": p.speed_down_kbps,
                            "plan_name": p.name,
                            "limit_at_up": p.limit_at_up_kbps,
                            "limit_at_down": p.limit_at_down_kbps,
                            "burst_threshold_up": p.burst_threshold_up_kbps,
                            "burst_threshold_down": p.burst_threshold_down_kbps,
                            **plan_burst_kwargs(p),
                            "priority": p.priority,
                            "parent": get_clean_parent_name(r.parent_queue or p.parent),
                        })
                        _sync_pending = True
                        _logger.warning(f"[Import] queue → encolado ({client_data.cedula}): {_e}")

            elif client_data.access_method == "pppoe" and client_data.ppp_username:
                try:
                    sync_pppoe_profile_in_router(r, plan)
                except Exception as _e:
                    enqueue_sync(db, client.router_id, client.id, "add_pppoe_profile", {
                        "plan_id": str(plan.id),
                    })
                    _sync_pending = True
                    _logger.warning(f"[Import] pppoe_profile → encolado ({plan.name}): {_e}")
                try:
                    sync_pppoe_secret_in_router(
                        router=r,
                        username=client_data.ppp_username,
                        password=client_data.ppp_password,
                        profile_name=profile.name,
                        client_name=client.full_name,
                        disabled=False,
                    )
                except Exception as _e:
                    enqueue_sync(db, client.router_id, client.id, "add_pppoe_secret", {
                        "pppoe_secret_id": str(pppoe_sec.id),
                        "profile_name": profile.name,
                        "client_name": client.full_name,
                        "disabled": False,
                    })
                    _sync_pending = True
                    _logger.warning(f"[Import] pppoe_secret → encolado ({client_data.cedula}): {_e}")

            if _sync_pending:
                db.commit()

            successes.append({
                "name": client.full_name,
                "cedula": client_data.cedula,
                "sync_pending": _sync_pending,
            })
        except Exception as e:
            db.rollback()
            failures.append({
                "name": _raw_name,
                "cedula": _raw_cedula,
                "error": str(e)
            })
        if on_progress:
            on_progress(idx + 1, len(successes), len(failures))

    return successes, failures
