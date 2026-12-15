"""Tarea Celery: despacho asíncrono de alertas por Telegram, correo y webhook."""
from __future__ import annotations

import logging

from app.core.database import SessionLocal
from app.models.system_settings import SystemSettings
from app.services.audit_service import AuditAction, audit_detail, log_event
from app.services.notifications.channels import deliver, enabled_channels
from app.workers.celery_app import celery_app

logger = logging.getLogger(__name__)

_ENTITY_TYPES = {"load_balancer": "LoadBalancer", "router": "Router", "client": "Client", "rule": "AlertRule", "digest": "SystemSettings"}


@celery_app.task(
    name="app.workers.notifications.send_alert",
    bind=True,
    max_retries=2,
    default_retry_delay=15,
)
def send_alert(
    self,
    *,
    kind: str,
    device_id: str,
    device_name: str,
    event_type: str,
    html_text: str,
    subject: str | None = None,
    channels: list[str] | None = None,
    payload: dict | None = None,
) -> dict:
    """Envía una alerta por los canales indicados (None = todos los habilitados).

    Registra auditoría por canal (ALERT_SENT / ALERT_FAILED) y reintenta solo los canales que fallaron.
    """
    entity_type = _ENTITY_TYPES.get(kind, kind)
    subject = subject or f"Alerta ISPSETUP: {device_name}"
    with SessionLocal() as db:
        cfg = db.query(SystemSettings).first()
        targets = enabled_channels(cfg, channels)
        if not targets:
            logger.debug("Alerta omitida (sin canales habilitados): %s (%s)", device_name, event_type)
            return {}

        results = deliver(
            cfg, targets, subject=subject, html_text=html_text,
            payload={
                "event": event_type,
                "entity_type": entity_type,
                "entity_id": device_id,
                "entity_name": device_name,
                **(payload or {}),
            },
        )
        failed = [c for c, err in results.items() if err]
        for channel, err in results.items():
            if err is None:
                log_event(
                    db, AuditAction.ALERT_SENT,
                    entity_type=entity_type, entity_id=device_id, entity_name=device_name,
                    detail=audit_detail(f"Alerta enviada por {channel}", channel=channel, event=event_type),
                )
            elif self.request.retries >= self.max_retries:
                log_event(
                    db, AuditAction.ALERT_FAILED,
                    entity_type=entity_type, entity_id=device_id, entity_name=device_name,
                    detail=audit_detail(
                        f"Error al enviar alerta por {channel}", channel=channel, event=event_type, error=err,
                    ),
                )

        if failed and self.request.retries < self.max_retries:
            raise self.retry(kwargs={
                "kind": kind, "device_id": device_id, "device_name": device_name,
                "event_type": event_type, "html_text": html_text, "subject": subject,
                "channels": failed, "payload": payload,
            })
        return results
