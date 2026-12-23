"""
Modelo SQLAlchemy: SystemSettings (singleton — siempre un único registro).
"""
import uuid
from datetime import datetime

from sqlalchemy import (
    JSON,
    Boolean,
    DateTime,
    Integer,
    Numeric,
    String,
    Text,
    Uuid,
    false,
    func,
    true,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class SystemSettings(Base):
    __tablename__ = "system_settings"

    id: Mapped[uuid.UUID] = mapped_column(
        Uuid(native_uuid=False), primary_key=True, default=uuid.uuid4
    )

    # Localización
    loc_timezone: Mapped[str] = mapped_column(String(60), nullable=False, default="UTC")
    loc_locale: Mapped[str] = mapped_column(String(10), nullable=False, default="es")
    loc_currency_code: Mapped[str] = mapped_column(String(10), nullable=False, default="USD")
    loc_currency_symbol: Mapped[str] = mapped_column(String(5), nullable=False, default="$")
    loc_date_format: Mapped[str] = mapped_column(String(20), nullable=False, default="DD/MM/YYYY")
    loc_time_format: Mapped[str] = mapped_column(String(10), nullable=False, default="24H")

    # Fiscal
    fiscal_tax_rate: Mapped[float] = mapped_column(Numeric(5, 2), nullable=False, default=0)
    fiscal_tax_name: Mapped[str] = mapped_column(String(20), nullable=False, default="IVA")
    fiscal_invoice_prefix: Mapped[str] = mapped_column(String(20), nullable=False, default="FAC-")
    fiscal_invoice_next_number: Mapped[int] = mapped_column(Integer, nullable=False, default=1)

    # Notificaciones por correo (SMTP) — lo usan las alertas cuando `alert_email_enabled`
    smtp_host: Mapped[str | None] = mapped_column(String(255), nullable=True)
    smtp_port: Mapped[int | None] = mapped_column(Integer, nullable=True, default=587)
    smtp_user: Mapped[str | None] = mapped_column(String(255), nullable=True)
    smtp_password_encrypted: Mapped[str | None] = mapped_column(Text, nullable=True)
    smtp_from_email: Mapped[str | None] = mapped_column(String(255), nullable=True)
    smtp_from_name: Mapped[str | None] = mapped_column(String(120), nullable=True)
    smtp_use_tls: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)

    # Notificaciones Telegram Bot y verificación de salida a Internet
    tg_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=false())
    tg_bot_token_encrypted: Mapped[str | None] = mapped_column(Text, nullable=True)
    tg_chat_id: Mapped[str | None] = mapped_column(String(200), nullable=True)
    tg_thread_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    tg_notify_router_down: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default=true())
    tg_notify_lb_down: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default=true())
    tg_notify_no_internet: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default=true())
    tg_notify_wan_degraded: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default=true())
    tg_notify_recovery: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default=true())
    internet_check_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default=true())
    internet_check_targets: Mapped[list | None] = mapped_column(JSON, nullable=True)
    internet_check_interval_seconds: Mapped[int] = mapped_column(Integer, nullable=False, default=60, server_default="60")

    # Canales adicionales de alertas: campana interna ISPSETUP, correo (usa el SMTP de arriba) y webhook genérico (JSON POST)
    in_app_notifications_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default=true())
    notification_preferences: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    alert_email_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=false())
    alert_email_recipients: Mapped[str | None] = mapped_column(String(500), nullable=True)
    webhook_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=false())
    webhook_url: Mapped[str | None] = mapped_column(String(500), nullable=True)
    webhook_secret_encrypted: Mapped[str | None] = mapped_column(Text, nullable=True)  # Fernet; firma HMAC

    # Resumen periódico de alertas por los canales elegidos
    digest_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=false())
    digest_frequency: Mapped[str] = mapped_column(String(10), nullable=False, default="daily", server_default="daily")
    digest_hour: Mapped[int] = mapped_column(Integer, nullable=False, default=8, server_default="8")
    digest_weekday: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")  # 0 = lunes
    digest_channels: Mapped[list | None] = mapped_column(JSON, nullable=True)
    digest_last_sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    # Respaldos automáticos (hora local de `loc_timezone`)
    backup_auto_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=false())
    router_backup_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=false())
    backup_hour: Mapped[int] = mapped_column(Integer, nullable=False, default=3, server_default="3")
    backup_retention: Mapped[int] = mapped_column(Integer, nullable=False, default=14, server_default="14")

    # Seguridad
    sec_password_min_length: Mapped[int] = mapped_column(Integer, nullable=False, default=8)
    sec_password_expiration_days: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    sec_default_session_timeout_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=30)
    sec_max_login_attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=5)
    sec_lockout_duration_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=15)
    sec_ip_whitelist: Mapped[list | None] = mapped_column(JSON, nullable=True)

    # Mantenimiento
    maint_audit_log_retention_days: Mapped[int] = mapped_column(Integer, nullable=False, default=90)
    maint_maintenance_mode: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    maint_maintenance_message: Mapped[str | None] = mapped_column(String(500), nullable=True)

    # Integraciones (pasarela de pago)
    pg_api_key: Mapped[str | None] = mapped_column(String(255), nullable=True)
    pg_api_secret_encrypted: Mapped[str | None] = mapped_column(Text, nullable=True)

    # Integración ZeroTier (acceso remoto a routers vía ZeroTier Central)
    zt_network_id: Mapped[str | None] = mapped_column(String(32), nullable=True)
    zt_api_token_encrypted: Mapped[str | None] = mapped_column(Text, nullable=True)
    zt_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")

    # ISPSETUP (IP alcanzable desde los routers para Traffic Flow)
    ispsetup_server_ip: Mapped[str | None] = mapped_column(String(255), nullable=True)

    # ── Módulos opcionales en Dispositivos ──
    # Controlan qué secciones aparecen en Dispositivos y si corren sus tareas de monitoreo.
    devices_aps_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=false())
    devices_load_balancers_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default=true())

    # ── SNMP de los equipos de clientes (worker cpe_snmp) ──
    snmp_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    snmp_community_encrypted: Mapped[str | None] = mapped_column(Text, nullable=True)  # Fernet
    snmp_port: Mapped[int] = mapped_column(Integer, nullable=False, default=161, server_default="161")
    snmp_timeout_seconds: Mapped[int] = mapped_column(Integer, nullable=False, default=2, server_default="2")
    # Cada cuántos minutos se sondean los equipos (Beat dispara cada minuto; la tarea decide).
    snmp_interval_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=5, server_default="5")

    # ── Salud de clientes: pesos y umbrales del puntaje y de las alertas ──
    # None: valores por defecto (app/schemas/client_health.py::ClientHealthConfig).
    client_health_config: Mapped[dict | None] = mapped_column(JSON, nullable=True)

    # Facturación 
    billing_generation_time: Mapped[str] = mapped_column(String(5), nullable=False, default="08:00")
    billing_default_payment_day: Mapped[int] = mapped_column(Integer, nullable=False, default=5)
    billing_default_grace_days: Mapped[int] = mapped_column(Integer, nullable=False, default=10)
    
    # Cómo se genera la factura: "fixed_day" (día fijo del mes, billing_default_payment_day) o
    # "cutoff_day" (día de corte del cliente, billing_period_start_day).
    billing_generation_mode: Mapped[str] = mapped_column(String(20), nullable=False, default="fixed_day")

    # Cómo se determina la fecha de vencimiento de la factura: "fixed_term" (plazo fijo, billing_default_grace_days)
    # o "cutoff_term" (plazo desde el día de corte del cliente, billing_period_start_day + billing_default_grace_days).
    billing_due_mode: Mapped[str] = mapped_column(String(20), nullable=False, default="fixed_term")
    
    # Hora del día en que vence la factura: "start_of_day" (00:00:00) o "end_of_day" (23:59:59).
    billing_due_time: Mapped[str] = mapped_column(String(20), nullable=False, default="end_of_day")

    # Suspensión automática de clientes morosos
    suspension_automatic: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    suspension_hour: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    suspension_delay_days: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    suspension_allow_deferral: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    suspension_reasons: Mapped[list | None] = mapped_column(JSON, nullable=True)

    # Cobranza: recargo por mora (una línea "late_fee" por factura, `late_fee_after_days` después del
    # vencimiento; "fixed" = monto, "percent" = % del saldo pendiente) y promesas de pago (plazo máximo).
    late_fee_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=false())
    late_fee_mode: Mapped[str] = mapped_column(String(10), nullable=False, default="fixed", server_default="fixed")
    late_fee_value: Mapped[float] = mapped_column(Numeric(10, 2), nullable=False, default=0, server_default="0")
    late_fee_after_days: Mapped[int] = mapped_column(Integer, nullable=False, default=5, server_default="5")
    promise_max_days: Mapped[int] = mapped_column(Integer, nullable=False, default=7, server_default="7")
    # Cargo por reconexión al reactivar a un cliente suspendido por mora; va en su próxima factura
    # mensual. El plan puede tener su propio valor (`Plan.reconnection_fee`).
    reconnection_fee_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=false())
    reconnection_fee_value: Mapped[float] = mapped_column(Numeric(10, 2), nullable=False, default=0, server_default="0")
    # IVA del cargo por cancelación anticipada (decisión 6: configurable, 15 % por defecto).
    early_termination_tax_rate: Mapped[float] = mapped_column(Numeric(5, 2), nullable=False, default=15, server_default="15")

    # Catálogos
    payment_methods: Mapped[list | None] = mapped_column(JSON, nullable=True)
    cutoff_dates: Mapped[list | None] = mapped_column(JSON, nullable=True)

    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    def __repr__(self) -> str:
        return f"<SystemSettings id={self.id}>"
