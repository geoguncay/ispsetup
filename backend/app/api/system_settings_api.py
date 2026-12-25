"""
Endpoints para configuración global del sistema (SystemSettings).
"""
from datetime import datetime

from fastapi import APIRouter, HTTPException, Request, status

from app.core.database import _is_sqlite
from app.core.deps import AdminOnly, CurrentUser, DBSession
from app.core.security import decrypt_secret, encrypt_secret
from app.models.system_settings import SystemSettings
from app.schemas.client_health import ClientHealthConfig, parse_config
from app.schemas.system_settings import (
    DEFAULT_INTERNET_TARGETS,
    BackupResult,
    BillingDueDateSettingsRead,
    BillingSettings,
    BillingSettingsRead,
    CatalogSettings,
    CatalogSettingsRead,
    CollectionSettings,
    CollectionSettingsRead,
    DeviceModulesSettings,
    DeviceModulesSettingsRead,
    FiscalSettings,
    FiscalSettingsRead,
    IntegrationSettings,
    IntegrationSettingsRead,
    LocalizationSettings,
    LocalizationSettingsRead,
    MaintenanceSettings,
    MaintenanceSettingsRead,
    NmsSettings,
    NmsSettingsRead,
    SecuritySettings,
    SecuritySettingsRead,
    SmtpSettings,
    SmtpSettingsRead,
    SnmpSettings,
    SnmpSettingsRead,
    SnmpTestRequest,
    SuspensionSettings,
    SuspensionSettingsRead,
    SystemSettingsRead,
    TelegramSettings,
    TelegramSettingsRead,
    TelegramTestPayload,
    TelegramTestResult,
)
from app.services.audit_service import AuditAction, audit_detail, log_event
from app.services.ip_whitelist import asegurar_acceso_propio, ip_del_cliente, normalizar_lista

router = APIRouter(prefix="/settings", tags=["settings"])


def _get_or_create(db) -> SystemSettings:
    cfg = db.query(SystemSettings).first()
    if not cfg:
        cfg = SystemSettings()
        db.add(cfg)
        db.commit()
        db.refresh(cfg)
    return cfg


# ── Lectura agregada de Ajustes de Sistema ──────────────────────────────────
def _to_smtp_read(cfg: SystemSettings) -> SmtpSettingsRead:
    return SmtpSettingsRead(
        smtp_host=cfg.smtp_host,
        smtp_port=cfg.smtp_port,
        smtp_user=cfg.smtp_user,
        smtp_password_set=bool(cfg.smtp_password_encrypted),
        smtp_from_email=cfg.smtp_from_email,
        smtp_from_name=cfg.smtp_from_name,
        smtp_use_tls=cfg.smtp_use_tls,
    )


def _to_security_read(cfg: SystemSettings) -> SecuritySettingsRead:
    return SecuritySettingsRead(
        sec_password_min_length=cfg.sec_password_min_length,
        sec_password_expiration_days=cfg.sec_password_expiration_days,
        sec_default_session_timeout_minutes=cfg.sec_default_session_timeout_minutes,
        sec_max_login_attempts=cfg.sec_max_login_attempts,
        sec_lockout_duration_minutes=cfg.sec_lockout_duration_minutes,
        sec_ip_whitelist=cfg.sec_ip_whitelist or [],
    )


def _to_integrations_read(cfg: SystemSettings) -> IntegrationSettingsRead:
    return IntegrationSettingsRead(
        pg_api_key=cfg.pg_api_key,
        pg_api_secret_set=bool(cfg.pg_api_secret_encrypted),
    )


def _to_ispsetup_read(cfg: SystemSettings) -> NmsSettingsRead:
    return NmsSettingsRead(ispsetup_server_ip=cfg.ispsetup_server_ip)


def _to_snmp_read(cfg: SystemSettings) -> SnmpSettingsRead:
    return SnmpSettingsRead(
        snmp_enabled=bool(cfg.snmp_enabled),
        snmp_community_set=bool(cfg.snmp_community_encrypted),
        snmp_port=cfg.snmp_port or 161,
        snmp_timeout_seconds=cfg.snmp_timeout_seconds or 2,
        snmp_interval_minutes=cfg.snmp_interval_minutes or 5,
    )


def _to_suspension_read(cfg: SystemSettings) -> SuspensionSettingsRead:
    return SuspensionSettingsRead(
        suspension_automatic=cfg.suspension_automatic,
        suspension_hour=cfg.suspension_hour,
        suspension_delay_days=cfg.suspension_delay_days,
        suspension_allow_deferral=cfg.suspension_allow_deferral,
        suspension_reasons=cfg.suspension_reasons or [],
    )


def _to_catalogs_read(cfg: SystemSettings) -> CatalogSettingsRead:
    return CatalogSettingsRead(
        payment_methods=cfg.payment_methods or [],
        cutoff_dates=cfg.cutoff_dates or [],
    )


@router.get("/localization", response_model=LocalizationSettingsRead)
def get_localization_settings(db: DBSession, _: CurrentUser) -> LocalizationSettingsRead:
    """Configuración de localización (formato de fecha, moneda, zona horaria) para cualquier usuario autenticado."""
    cfg = _get_or_create(db)
    return LocalizationSettingsRead.model_validate(cfg)


@router.get("/billing-due-date", response_model=BillingDueDateSettingsRead)
def get_billing_due_date_settings(db: DBSession, _: CurrentUser) -> BillingDueDateSettingsRead:
    """Reglas de cálculo de vencimiento de facturas, para cualquier usuario autenticado (usado por el simulador de facturación del formulario de cliente)."""
    cfg = _get_or_create(db)
    return BillingDueDateSettingsRead.model_validate(cfg)


@router.get("/catalogs", response_model=CatalogSettingsRead)
def get_catalog_settings(db: DBSession, _: CurrentUser) -> CatalogSettingsRead:
    """Catálogos (métodos de pago, fechas de corte, etc.) para cualquier usuario autenticado (usado por el formulario de cliente)."""
    cfg = _get_or_create(db)
    return _to_catalogs_read(cfg)


@router.get("/fiscal", response_model=FiscalSettingsRead)
def get_fiscal_settings(db: DBSession, _: CurrentUser) -> FiscalSettingsRead:
    """Configuración fiscal (tasa de impuesto global), para cualquier usuario autenticado (usado por Planes para calcular el precio total)."""
    cfg = _get_or_create(db)
    return FiscalSettingsRead.model_validate(cfg)


def _to_devices_read(cfg: SystemSettings) -> DeviceModulesSettingsRead:
    return DeviceModulesSettingsRead(
        devices_aps_enabled=bool(cfg.devices_aps_enabled),
        devices_load_balancers_enabled=bool(cfg.devices_load_balancers_enabled),
    )


@router.get("/devices", response_model=DeviceModulesSettingsRead)
def get_device_modules_settings(db: DBSession, _: CurrentUser) -> DeviceModulesSettingsRead:
    """Módulos opcionales visibles en Dispositivos (APs y Balanceadores), accesible para cualquier usuario autenticado."""
    cfg = _get_or_create(db)
    return _to_devices_read(cfg)


@router.put("/system/devices", response_model=DeviceModulesSettingsRead)
def update_device_modules_settings(
    payload: DeviceModulesSettings, db: DBSession, current_user: AdminOnly
) -> DeviceModulesSettingsRead:
    cfg = _get_or_create(db)
    for field, value in payload.model_dump(exclude_unset=True).items():
        if value is not None:
            setattr(cfg, field, value)
    db.commit()
    db.refresh(cfg)
    log_event(
        db, AuditAction.UPDATE_DEVICES_SETTINGS,
        entity_type="SystemSettings",
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail(
            "Módulos de dispositivos actualizados",
            fields_changed=sorted(payload.model_fields_set),
            devices_aps_enabled=bool(cfg.devices_aps_enabled),
            devices_load_balancers_enabled=bool(cfg.devices_load_balancers_enabled),
        ),
    )
    return _to_devices_read(cfg)


@router.get("/system", response_model=SystemSettingsRead)
def get_system_settings(db: DBSession, _: AdminOnly) -> SystemSettingsRead:
    cfg = _get_or_create(db)
    return SystemSettingsRead(
        localization=LocalizationSettingsRead.model_validate(cfg),
        fiscal=FiscalSettingsRead.model_validate(cfg),
        notifications=_to_smtp_read(cfg),
        security=_to_security_read(cfg),
        maintenance=MaintenanceSettingsRead.model_validate(cfg),
        integrations=_to_integrations_read(cfg),
        ispsetup=_to_ispsetup_read(cfg),
        snmp=_to_snmp_read(cfg),
        devices=_to_devices_read(cfg),
        billing=BillingSettingsRead.model_validate(cfg),
        suspension=_to_suspension_read(cfg),
        catalogs=_to_catalogs_read(cfg),
        updated_at=cfg.updated_at,
    )


@router.put("/system/localization", response_model=LocalizationSettingsRead)
def update_localization_settings(
    payload: LocalizationSettings, db: DBSession, current_user: AdminOnly
) -> LocalizationSettingsRead:
    cfg = _get_or_create(db)
    for field, value in payload.model_dump(exclude_unset=True).items():
        setattr(cfg, field, value)
    db.commit()
    db.refresh(cfg)
    log_event(
        db, AuditAction.UPDATE_LOCALIZATION_SETTINGS,
        entity_type="SystemSettings",
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Ajustes de localización actualizados", fields_changed=sorted(payload.model_fields_set)),
    )
    return LocalizationSettingsRead.model_validate(cfg)


@router.put("/system/fiscal", response_model=FiscalSettingsRead)
def update_fiscal_settings(
    payload: FiscalSettings, db: DBSession, current_user: AdminOnly
) -> FiscalSettingsRead:
    cfg = _get_or_create(db)
    for field, value in payload.model_dump(exclude_unset=True).items():
        setattr(cfg, field, value)
    db.commit()
    db.refresh(cfg)
    log_event(
        db, AuditAction.UPDATE_FISCAL_SETTINGS,
        entity_type="SystemSettings",
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Ajustes fiscales actualizados", fields_changed=sorted(payload.model_fields_set)),
    )
    return FiscalSettingsRead.model_validate(cfg)


@router.put("/system/notifications", response_model=SmtpSettingsRead)
def update_notification_settings(
    payload: SmtpSettings, db: DBSession, current_user: AdminOnly
) -> SmtpSettingsRead:
    cfg = _get_or_create(db)
    data = payload.model_dump(exclude_unset=True, exclude={"smtp_password"})
    for field, value in data.items():
        setattr(cfg, field, value)
    if "smtp_password" in payload.model_fields_set:
        cfg.smtp_password_encrypted = (
            encrypt_secret(payload.smtp_password) if payload.smtp_password else None
        )
    db.commit()
    db.refresh(cfg)
    log_event(
        db, AuditAction.UPDATE_SMTP_SETTINGS,
        entity_type="SystemSettings",
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Ajustes de notificaciones actualizados", fields_changed=sorted(payload.model_fields_set)),
    )
    return _to_smtp_read(cfg)


@router.put("/system/security", response_model=SecuritySettingsRead)
def update_security_settings(
    payload: SecuritySettings, request: Request, db: DBSession, current_user: AdminOnly
) -> SecuritySettingsRead:
    cfg = _get_or_create(db)
    cambios = payload.model_dump(exclude_unset=True)
    if cambios.get("sec_ip_whitelist") is not None:
        cambios["sec_ip_whitelist"] = normalizar_lista(cambios["sec_ip_whitelist"])
        asegurar_acceso_propio(ip_del_cliente(request), cambios["sec_ip_whitelist"])
    for field, value in cambios.items():
        setattr(cfg, field, value)
    db.commit()
    db.refresh(cfg)
    log_event(
        db, AuditAction.UPDATE_SECURITY_SETTINGS,
        entity_type="SystemSettings",
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Ajustes de seguridad actualizados", fields_changed=sorted(payload.model_fields_set)),
    )
    return _to_security_read(cfg)


@router.put("/system/maintenance", response_model=MaintenanceSettingsRead)
def update_maintenance_settings(
    payload: MaintenanceSettings, db: DBSession, current_user: AdminOnly
) -> MaintenanceSettingsRead:
    cfg = _get_or_create(db)
    for field, value in payload.model_dump(exclude_unset=True).items():
        setattr(cfg, field, value)
    db.commit()
    db.refresh(cfg)
    log_event(
        db, AuditAction.UPDATE_MAINTENANCE_SETTINGS,
        entity_type="SystemSettings",
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Ajustes de mantenimiento actualizados", fields_changed=sorted(payload.model_fields_set)),
    )
    return MaintenanceSettingsRead.model_validate(cfg)


@router.put("/system/integrations", response_model=IntegrationSettingsRead)
def update_integration_settings(
    payload: IntegrationSettings, db: DBSession, current_user: AdminOnly
) -> IntegrationSettingsRead:
    cfg = _get_or_create(db)
    if "pg_api_key" in payload.model_fields_set:
        cfg.pg_api_key = payload.pg_api_key
    if "pg_api_secret" in payload.model_fields_set:
        cfg.pg_api_secret_encrypted = (
            encrypt_secret(payload.pg_api_secret) if payload.pg_api_secret else None
        )
    db.commit()
    db.refresh(cfg)
    log_event(
        db, AuditAction.UPDATE_INTEGRATION_SETTINGS,
        entity_type="SystemSettings",
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Ajustes de integraciones actualizados", fields_changed=sorted(payload.model_fields_set)),
    )
    return _to_integrations_read(cfg)


@router.put("/system/ispsetup", response_model=NmsSettingsRead)
def update_ispsetup_settings(
    payload: NmsSettings, db: DBSession, current_user: AdminOnly
) -> NmsSettingsRead:
    cfg = _get_or_create(db)
    for field, value in payload.model_dump(exclude_unset=True).items():
        setattr(cfg, field, value)
    db.commit()
    db.refresh(cfg)
    from app.services.router.router_configuration import invalidate_ispsetup_cache
    invalidate_ispsetup_cache()
    log_event(
        db, AuditAction.UPDATE_ISPSETUP_SETTINGS,
        entity_type="SystemSettings",
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Ajustes de ISPSETUP actualizados", fields_changed=sorted(payload.model_fields_set)),
    )
    return _to_ispsetup_read(cfg)


@router.put("/system/snmp", response_model=SnmpSettingsRead)
def update_snmp_settings(payload: SnmpSettings, db: DBSession, current_user: AdminOnly) -> SnmpSettingsRead:
    cfg = _get_or_create(db)
    data = payload.model_dump(exclude_unset=True)
    if "snmp_community" in data:
        community = (data.pop("snmp_community") or "").strip()
        cfg.snmp_community_encrypted = encrypt_secret(community) if community else None
    for field, value in data.items():
        if value is not None:
            setattr(cfg, field, value)
    if cfg.snmp_enabled and not cfg.snmp_community_encrypted:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST,
                            detail="Para activar el monitoreo SNMP hay que indicar la community.")
    db.commit()
    db.refresh(cfg)
    log_event(
        db, AuditAction.UPDATE_SNMP_SETTINGS,
        entity_type="SystemSettings",
        user_id=current_user.id, user_name=current_user.name,
        # La community no se registra: solo que cambió.
        detail=audit_detail("Ajustes de SNMP actualizados", fields_changed=sorted(payload.model_fields_set)),
    )
    return _to_snmp_read(cfg)


@router.post("/system/snmp/test")
async def test_snmp_device(payload: SnmpTestRequest, db: DBSession, _: AdminOnly) -> dict:
    """Lee un equipo por SNMP con la community guardada (o la indicada) para comprobar la activación."""
    import ipaddress

    from app.services.snmp.cpe import SnmpClient

    try:
        ip = str(ipaddress.ip_address(payload.ip.strip()))
    except ValueError:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="La IP no es válida") from None
    cfg = _get_or_create(db)
    community = (payload.community or "").strip() or (
        decrypt_secret(cfg.snmp_community_encrypted) if cfg.snmp_community_encrypted else ""
    )
    if not community:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Indica una community para probar.")
    client = SnmpClient(community, port=cfg.snmp_port or 161, timeout=cfg.snmp_timeout_seconds or 2)
    try:
        reading = (await client.read_many([ip]))[ip]
    finally:
        client.close()
    return {"ip": ip, **reading.as_dict()}


@router.get("/system/client-health", response_model=ClientHealthConfig)
def get_client_health_settings(db: DBSession, _: AdminOnly) -> ClientHealthConfig:
    """Pesos y umbrales del puntaje de salud de clientes y de sus alertas."""
    return parse_config(_get_or_create(db).client_health_config)


@router.put("/system/client-health", response_model=ClientHealthConfig)
def update_client_health_settings(payload: ClientHealthConfig, db: DBSession, current_user: AdminOnly) -> ClientHealthConfig:
    cfg = _get_or_create(db)
    before = parse_config(cfg.client_health_config).model_dump()
    cfg.client_health_config = payload.model_dump()
    db.commit()
    changed = sorted(k for k, v in payload.model_dump().items() if before.get(k) != v)
    log_event(
        db, AuditAction.UPDATE_INTEGRATION_SETTINGS,
        entity_type="SystemSettings",
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Ajustes de salud de clientes actualizados", fields_changed=changed),
    )
    return payload


@router.put("/system/billing", response_model=BillingSettingsRead)
def update_billing_settings(
    payload: BillingSettings, db: DBSession, current_user: AdminOnly
) -> BillingSettingsRead:
    cfg = _get_or_create(db)
    for field, value in payload.model_dump(exclude_unset=True).items():
        setattr(cfg, field, value)
    db.commit()
    db.refresh(cfg)
    log_event(
        db, AuditAction.UPDATE_BILLING_SETTINGS,
        entity_type="SystemSettings",
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Ajustes de facturación actualizados", fields_changed=sorted(payload.model_fields_set)),
    )
    return BillingSettingsRead.model_validate(cfg)


@router.put("/system/suspension", response_model=SuspensionSettingsRead)
def update_suspension_settings(
    payload: SuspensionSettings, db: DBSession, current_user: AdminOnly
) -> SuspensionSettingsRead:
    cfg = _get_or_create(db)
    for field, value in payload.model_dump(exclude_unset=True).items():
        setattr(cfg, field, value)
    db.commit()
    db.refresh(cfg)
    log_event(
        db, AuditAction.UPDATE_SUSPENSION_SETTINGS,
        entity_type="SystemSettings",
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Ajustes de suspensión actualizados", fields_changed=sorted(payload.model_fields_set)),
    )
    return _to_suspension_read(cfg)


@router.put("/system/catalogs", response_model=CatalogSettingsRead)
def update_catalog_settings(
    payload: CatalogSettings, db: DBSession, current_user: AdminOnly
) -> CatalogSettingsRead:
    cfg = _get_or_create(db)
    for field, value in payload.model_dump(exclude_unset=True).items():
        setattr(cfg, field, value)
    db.commit()
    db.refresh(cfg)
    log_event(
        db, AuditAction.UPDATE_CATALOG_SETTINGS,
        entity_type="SystemSettings",
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Ajustes de catálogos actualizados", fields_changed=sorted(payload.model_fields_set)),
    )
    return _to_catalogs_read(cfg)


BACKUP_WAIT_SECONDS = 330  # un poco más que el límite blando de la tarea


@router.post("/system/backup", response_model=BackupResult)
def run_manual_backup(db: DBSession, current_user: AdminOnly) -> BackupResult:
    """
    El volcado lo ejecuta el worker (tiene pg_dump y el directorio de respaldos); la API
    encola la tarea y espera su resultado para mantener la respuesta síncrona del botón.
    """
    if _is_sqlite:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="El backup manual requiere PostgreSQL; la base actual es SQLite.",
        )
    from celery.exceptions import TimeoutError as CeleryTimeoutError

    from app.workers.backup import run_backup

    job = run_backup.apply_async()
    try:
        outcome = job.get(timeout=BACKUP_WAIT_SECONDS, disable_sync_subtasks=False)
    except CeleryTimeoutError:
        raise HTTPException(
            status_code=status.HTTP_504_GATEWAY_TIMEOUT,
            detail="El backup sigue en curso; revisa la carpeta de respaldos en unos minutos.",
        ) from None
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=f"No se pudo ejecutar el backup en el worker: {exc}",
        ) from exc
    if not outcome["ok"]:
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=outcome["error"])
    created_at = datetime.fromisoformat(outcome["created_at"])
    log_event(
        db, AuditAction.SYSTEM_BACKUP,
        entity_type="SystemSettings",
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail(
            "Respaldo manual generado", filename=outcome["filename"], size_bytes=outcome["size_bytes"]
        ),
    )
    return BackupResult(filename=outcome["filename"], size_bytes=outcome["size_bytes"], created_at=created_at)


@router.get("/system/collection", response_model=CollectionSettingsRead)
def get_collection_settings(db: DBSession, _: CurrentUser) -> CollectionSettingsRead:
    """Recargo por mora y plazo máximo de las promesas de pago (lo usa también la pestaña Facturación)."""
    return CollectionSettingsRead.model_validate(_get_or_create(db))


@router.put("/system/collection", response_model=CollectionSettingsRead)
def update_collection_settings(
    payload: CollectionSettings, db: DBSession, current_user: AdminOnly
) -> CollectionSettingsRead:
    cfg = _get_or_create(db)
    for field, value in payload.model_dump(exclude_unset=True).items():
        setattr(cfg, field, value)
    db.commit()
    db.refresh(cfg)
    log_event(
        db, AuditAction.UPDATE_SUSPENSION_SETTINGS,
        entity_type="SystemSettings",
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Ajustes de cobranza actualizados", fields_changed=sorted(payload.model_fields_set)),
    )
    return CollectionSettingsRead.model_validate(cfg)


# ── Notificaciones Telegram Bot y verificación de salida a Internet ──────────
def _to_telegram_read(cfg: SystemSettings) -> TelegramSettingsRead:
    targets = cfg.internet_check_targets if isinstance(cfg.internet_check_targets, list) and cfg.internet_check_targets else list(DEFAULT_INTERNET_TARGETS)
    return TelegramSettingsRead(
        tg_enabled=bool(cfg.tg_enabled),
        tg_bot_token_set=bool(cfg.tg_bot_token_encrypted),
        tg_chat_id=cfg.tg_chat_id,
        tg_thread_id=cfg.tg_thread_id,
        tg_notify_router_down=bool(cfg.tg_notify_router_down),
        tg_notify_lb_down=bool(cfg.tg_notify_lb_down),
        tg_notify_no_internet=bool(cfg.tg_notify_no_internet),
        tg_notify_wan_degraded=bool(cfg.tg_notify_wan_degraded),
        tg_notify_recovery=bool(cfg.tg_notify_recovery),
        internet_check_enabled=bool(cfg.internet_check_enabled),
        internet_check_targets=[str(t).strip() for t in targets if str(t).strip()] or list(DEFAULT_INTERNET_TARGETS),
        internet_check_interval_seconds=cfg.internet_check_interval_seconds or 60,
    )


@router.get("/telegram", response_model=TelegramSettingsRead)
def get_telegram_settings(db: DBSession, _: AdminOnly) -> TelegramSettingsRead:
    """Configuración del bot de Telegram y verificación de salida a Internet."""
    return _to_telegram_read(_get_or_create(db))


@router.put("/telegram", response_model=TelegramSettingsRead)
def update_telegram_settings(
    payload: TelegramSettings, db: DBSession, current_user: AdminOnly
) -> TelegramSettingsRead:
    cfg = _get_or_create(db)
    data = payload.model_dump(exclude_unset=True)

    if "tg_bot_token" in data:
        raw_token = (data.pop("tg_bot_token") or "").strip()
        cfg.tg_bot_token_encrypted = encrypt_secret(raw_token) if raw_token else None

    if "tg_chat_id" in data:
        cfg.tg_chat_id = (data.pop("tg_chat_id") or "").strip() or None

    if "internet_check_targets" in data:
        raw_targets = data.pop("internet_check_targets") or []
        cleaned = [str(t).strip() for t in raw_targets if str(t).strip()][:5]
        cfg.internet_check_targets = cleaned or list(DEFAULT_INTERNET_TARGETS)

    for field, value in data.items():
        setattr(cfg, field, value)

    db.commit()
    db.refresh(cfg)
    log_event(
        db, AuditAction.UPDATE_TELEGRAM_SETTINGS,
        entity_type="SystemSettings",
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail(
            "Configuración de alertas Telegram actualizada",
            fields_changed=sorted(payload.model_fields_set),
        ),
    )
    return _to_telegram_read(cfg)


@router.post("/telegram/test", response_model=TelegramTestResult)
def test_telegram_settings(
    payload: TelegramTestPayload, db: DBSession, _: AdminOnly
) -> TelegramTestResult:
    """Envía un mensaje de prueba al bot/chat de Telegram indicado (o al guardado)."""
    from app.models.company import Company
    from app.services.notifications.telegram import TelegramError, send_telegram_test

    cfg = _get_or_create(db)
    token = (payload.tg_bot_token or "").strip()
    if not token and cfg.tg_bot_token_encrypted:
        try:
            token = decrypt_secret(cfg.tg_bot_token_encrypted)
        except Exception as exc:
            return TelegramTestResult(success=False, message="No se pudo descifrar el token guardado.", error=str(exc))

    chat_id = (payload.tg_chat_id or "").strip() or (cfg.tg_chat_id or "").strip()
    thread_id = payload.tg_thread_id if payload.tg_thread_id is not None else cfg.tg_thread_id
    company = db.query(Company).first()

    try:
        send_telegram_test(
            token,
            chat_id,
            thread_id=thread_id,
            company_name=company.name if company else "ISPSETUP",
        )
        return TelegramTestResult(success=True, message="Mensaje de prueba enviado correctamente a Telegram.")
    except TelegramError as exc:
        return TelegramTestResult(success=False, message="No se pudo enviar el mensaje de prueba.", error=str(exc))
