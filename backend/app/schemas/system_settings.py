"""
Schemas Pydantic: SystemSettings.
"""
from datetime import datetime

from typing import Literal

from pydantic import BaseModel, EmailStr, Field


# ── Localización ────────────────────────────────────────────────────────────
class LocalizationSettings(BaseModel):
    loc_timezone: str | None = Field(default=None, max_length=60)
    loc_locale: str | None = Field(default=None, max_length=10)
    loc_currency_code: str | None = Field(default=None, max_length=10)
    loc_currency_symbol: str | None = Field(default=None, max_length=5)
    loc_date_format: str | None = Field(default=None, max_length=20)
    loc_time_format: str | None = Field(default=None, max_length=10)


class LocalizationSettingsRead(BaseModel):
    model_config = {"from_attributes": True}

    loc_timezone: str
    loc_locale: str
    loc_currency_code: str
    loc_currency_symbol: str
    loc_date_format: str
    loc_time_format: str


# ── Fiscal ──────────────────────────────────────────────────────────────────
class FiscalSettings(BaseModel):
    fiscal_tax_rate: float | None = Field(default=None, ge=0, le=100)
    fiscal_tax_name: str | None = Field(default=None, max_length=20)
    fiscal_invoice_prefix: str | None = Field(default=None, max_length=20)
    fiscal_invoice_next_number: int | None = Field(default=None, ge=1)


class FiscalSettingsRead(BaseModel):
    model_config = {"from_attributes": True}

    fiscal_tax_rate: float
    fiscal_tax_name: str
    fiscal_invoice_prefix: str
    fiscal_invoice_next_number: int


# ── Notificaciones (SMTP — solo configuración, sin envío real aún) ──────────
class SmtpSettings(BaseModel):
    smtp_host: str | None = Field(default=None, max_length=255)
    smtp_port: int | None = Field(default=None, ge=1, le=65535)
    smtp_user: str | None = Field(default=None, max_length=255)
    smtp_password: str | None = Field(default=None, max_length=255)
    smtp_from_email: EmailStr | None = None
    smtp_from_name: str | None = Field(default=None, max_length=120)
    smtp_use_tls: bool | None = None


class SmtpSettingsRead(BaseModel):
    smtp_host: str | None
    smtp_port: int | None
    smtp_user: str | None
    smtp_password_set: bool
    smtp_from_email: str | None
    smtp_from_name: str | None
    smtp_use_tls: bool


# ── Notificaciones Telegram Bot y verificación de salida a Internet ──────────
DEFAULT_INTERNET_TARGETS = ["1.1.1.1", "8.8.8.8"]


class TelegramSettings(BaseModel):
    tg_enabled: bool | None = None
    # Ausente: conserva el token actual; '' lo borra.
    tg_bot_token: str | None = Field(default=None, max_length=255)
    tg_chat_id: str | None = Field(default=None, max_length=200)
    tg_thread_id: int | None = Field(default=None, ge=1)
    tg_notify_router_down: bool | None = None
    tg_notify_lb_down: bool | None = None
    tg_notify_no_internet: bool | None = None
    tg_notify_wan_degraded: bool | None = None
    tg_notify_recovery: bool | None = None
    internet_check_enabled: bool | None = None
    internet_check_targets: list[str] | None = None
    internet_check_interval_seconds: int | None = Field(default=None, ge=30, le=600)


class TelegramSettingsRead(BaseModel):
    tg_enabled: bool = False
    tg_bot_token_set: bool = False
    tg_chat_id: str | None = None
    tg_thread_id: int | None = None
    tg_notify_router_down: bool = True
    tg_notify_lb_down: bool = True
    tg_notify_no_internet: bool = True
    tg_notify_wan_degraded: bool = True
    tg_notify_recovery: bool = True
    internet_check_enabled: bool = True
    internet_check_targets: list[str] = Field(default_factory=lambda: list(DEFAULT_INTERNET_TARGETS))
    internet_check_interval_seconds: int = 60


class TelegramTestPayload(BaseModel):
    tg_bot_token: str | None = Field(default=None, max_length=255)
    tg_chat_id: str | None = Field(default=None, max_length=200)
    tg_thread_id: int | None = Field(default=None, ge=1)


class TelegramTestResult(BaseModel):
    success: bool
    message: str
    error: str | None = None


# ── Seguridad ───────────────────────────────────────────────────────────────
class SecuritySettings(BaseModel):
    sec_password_min_length: int | None = Field(default=None, ge=4, le=64)
    sec_password_expiration_days: int | None = Field(default=None, ge=0, le=3650)
    sec_default_session_timeout_minutes: int | None = Field(default=None, ge=1, le=1440)
    sec_max_login_attempts: int | None = Field(default=None, ge=1, le=20)
    sec_lockout_duration_minutes: int | None = Field(default=None, ge=1, le=1440)
    sec_ip_whitelist: list[str] | None = None


class SecuritySettingsRead(BaseModel):
    sec_password_min_length: int
    sec_password_expiration_days: int
    sec_default_session_timeout_minutes: int
    sec_max_login_attempts: int
    sec_lockout_duration_minutes: int
    sec_ip_whitelist: list[str]


# ── Mantenimiento ───────────────────────────────────────────────────────────
class MaintenanceSettings(BaseModel):
    maint_audit_log_retention_days: int | None = Field(default=None, ge=1, le=3650)
    maint_maintenance_mode: bool | None = None
    maint_maintenance_message: str | None = Field(default=None, max_length=500)


class MaintenanceSettingsRead(BaseModel):
    model_config = {"from_attributes": True}

    maint_audit_log_retention_days: int
    maint_maintenance_mode: bool
    maint_maintenance_message: str | None


class BackupResult(BaseModel):
    filename: str
    size_bytes: int
    created_at: datetime


# ── Integraciones (pasarela de pago) ────────────────────────────────────────
class IntegrationSettings(BaseModel):
    pg_api_key: str | None = Field(default=None, max_length=255)
    pg_api_secret: str | None = Field(default=None, max_length=255)


class IntegrationSettingsRead(BaseModel):
    pg_api_key: str | None
    pg_api_secret_set: bool


# ── ISPSETUP (IP alcanzable desde los routers para Traffic Flow) ─────────────
class NmsSettings(BaseModel):
    ispsetup_server_ip: str | None = Field(default=None, max_length=255)


class NmsSettingsRead(BaseModel):
    model_config = {"from_attributes": True}

    ispsetup_server_ip: str | None


# ── Módulos opcionales de Dispositivos ──────────────────────────────────────
class DeviceModulesSettings(BaseModel):
    devices_aps_enabled: bool | None = None
    devices_load_balancers_enabled: bool | None = None


class DeviceModulesSettingsRead(BaseModel):
    model_config = {"from_attributes": True}

    devices_aps_enabled: bool
    devices_load_balancers_enabled: bool


# ── SNMP de los equipos de clientes ─────────────────────────────────────────
class SnmpSettings(BaseModel):
    snmp_enabled: bool | None = None
    # None/ausente: se conserva; "" la borra.
    snmp_community: str | None = Field(default=None, max_length=64)
    snmp_port: int | None = Field(default=None, ge=1, le=65535)
    snmp_timeout_seconds: int | None = Field(default=None, ge=1, le=10)
    snmp_interval_minutes: int | None = Field(default=None, ge=1, le=60)


class SnmpSettingsRead(BaseModel):
    snmp_enabled: bool
    snmp_community_set: bool
    snmp_port: int
    snmp_timeout_seconds: int
    snmp_interval_minutes: int


class SnmpTestRequest(BaseModel):
    ip: str = Field(max_length=45)
    # Opcional: probar una community antes de guardarla.
    community: str | None = Field(default=None, max_length=64)


# ── Facturación (migrado desde localStorage isp_billing_*) ────────────────
class BillingSettings(BaseModel):
    billing_generation_time: str | None = Field(default=None, max_length=5)
    billing_default_payment_day: int | None = Field(default=None, ge=1, le=28)
    billing_default_grace_days: int | None = Field(default=None, ge=0, le=90)
    billing_generation_mode: Literal["fixed_day", "cutoff_date", "billing_start"] | None = None
    billing_due_mode: Literal["fixed_term", "cutoff_date"] | None = None
    billing_due_time: Literal["start_of_day", "end_of_day"] | None = None


class BillingDueDateSettingsRead(BaseModel):
    model_config = {"from_attributes": True}

    billing_due_mode: str
    billing_due_time: str
    billing_default_grace_days: int


class BillingSettingsRead(BaseModel):
    model_config = {"from_attributes": True}

    billing_generation_time: str
    billing_default_payment_day: int
    billing_default_grace_days: int
    billing_generation_mode: str
    billing_due_mode: str
    billing_due_time: str


# ── Suspensión (migrado desde localStorage isp_suspension_*) ──────────────
class SuspensionSettings(BaseModel):
    suspension_automatic: bool | None = None
    suspension_hour: int | None = Field(default=None, ge=0, le=23)
    suspension_delay_days: int | None = Field(default=None, ge=0, le=90)
    suspension_allow_deferral: bool | None = None
    suspension_reasons: list[str] | None = None


class SuspensionSettingsRead(BaseModel):
    suspension_automatic: bool
    suspension_hour: int
    suspension_delay_days: int
    suspension_allow_deferral: bool
    suspension_reasons: list[str]


# ── Cobranza: recargo por mora y promesas de pago ─────────────────────────
class CollectionSettings(BaseModel):
    late_fee_enabled: bool | None = None
    late_fee_mode: Literal["fixed", "percent"] | None = None
    late_fee_value: float | None = Field(default=None, ge=0, le=10000)
    late_fee_after_days: int | None = Field(default=None, ge=0, le=180)
    promise_max_days: int | None = Field(default=None, ge=1, le=60)
    reconnection_fee_enabled: bool | None = None
    reconnection_fee_value: float | None = Field(default=None, ge=0, le=10000)
    early_termination_tax_rate: float | None = Field(default=None, ge=0, le=100)


class CollectionSettingsRead(BaseModel):
    model_config = {"from_attributes": True}

    late_fee_enabled: bool
    late_fee_mode: Literal["fixed", "percent"]
    late_fee_value: float
    late_fee_after_days: int
    promise_max_days: int
    reconnection_fee_enabled: bool
    reconnection_fee_value: float
    early_termination_tax_rate: float


# ── Catálogos generales ────────────────────────────────────────────────────
class CatalogSettings(BaseModel):
    payment_methods: list[dict] | None = None
    cutoff_dates: list[int] | None = None


class CatalogSettingsRead(BaseModel):
    payment_methods: list[dict]
    cutoff_dates: list[int]


# ── Agregado para GET /settings/system ──────────────────────────────────────
class SystemSettingsRead(BaseModel):
    localization: LocalizationSettingsRead
    fiscal: FiscalSettingsRead
    notifications: SmtpSettingsRead
    security: SecuritySettingsRead
    maintenance: MaintenanceSettingsRead
    integrations: IntegrationSettingsRead
    ispsetup: NmsSettingsRead
    snmp: SnmpSettingsRead
    devices: DeviceModulesSettingsRead
    billing: BillingSettingsRead
    suspension: SuspensionSettingsRead
    catalogs: CatalogSettingsRead
    updated_at: datetime
