"""Tarea Celery: despacho asíncrono de alertas por Telegram Bot."""
from __future__ import annotations

import logging

from app.core.database import SessionLocal
from app.core.security import decrypt_secret
from app.models.system_settings import SystemSettings
from app.services.audit_service import AuditAction, audit_detail, log_event
from app.services.notifications.telegram import TelegramError, send_telegram_message
from app.workers.celery_app import celery_app

logger = logging.getLogger(__name__)


@celery_app.task(
    name="app.workers.notifications.send_telegram_alert",
    bind=True,
    max_retries=2,
    default_retry_delay=15,
)
def send_telegram_alert(
    self,
    *,
    kind: str,
    device_id: str,
    device_name: str,
    event_type: str,
    html_text: str,
) -> bool:
    """Envía una alerta HTML por Telegram usando la configuración guardada y registra auditoría."""
    entity_type = "LoadBalancer" if kind == "load_balancer" else "Router"
    with SessionLocal() as db:
        cfg = db.query(SystemSettings).first()
        if not cfg or not cfg.tg_enabled or not cfg.tg_bot_token_encrypted or not (cfg.tg_chat_id or "").strip():
            logger.debug("Alerta Telegram omitida (canal no habilitado): %s (%s)", device_name, event_type)
            return False

        try:
            bot_token = decrypt_secret(cfg.tg_bot_token_encrypted)
        except Exception as exc:
            logger.error("No se pudo descifrar el token del bot de Telegram: %s", exc)
            return False

        try:
            send_telegram_message(
                bot_token,
                cfg.tg_chat_id,
                html_text,
                thread_id=cfg.tg_thread_id,
            )
            log_event(
                db,
                AuditAction.ALERT_SENT,
                entity_type=entity_type,
                entity_id=device_id,
                entity_name=device_name,
                detail=audit_detail("Alerta enviada por Telegram", channel="telegram", event=event_type),
            )
            return True
        except TelegramError as exc:
            logger.warning("Fallo al enviar alerta Telegram para %s (%s): %s", device_name, event_type, exc)
            if self.request.retries < self.max_retries:
                raise self.retry(exc=exc)
            log_event(
                db,
                AuditAction.ALERT_FAILED,
                entity_type=entity_type,
                entity_id=device_id,
                entity_name=device_name,
                detail=audit_detail(
                    "Error al enviar alerta por Telegram",
                    channel="telegram",
                    event=event_type,
                    error=str(exc),
                ),
            )
            return False
