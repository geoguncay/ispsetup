"""Canales de notificación de alertas: Telegram, correo (SMTP) y webhook.

`enabled_channels` dice qué canales están listos según Ajustes; `deliver` envía un mensaje por
los canales pedidos y devuelve el error de cada uno (None = enviado). No lanza excepciones.
"""
from __future__ import annotations

import logging
from datetime import UTC, datetime
from typing import Any

from app.core.security import decrypt_secret
from app.models.alert import (
    CHANNEL_EMAIL,
    CHANNEL_IN_APP,
    CHANNEL_TELEGRAM,
    CHANNEL_WEBHOOK,
    EXTERNAL_CHANNELS,
)
from app.models.system_settings import SystemSettings
from app.services.notifications.email import html_to_text, parse_recipients, send_email
from app.services.notifications.telegram import send_telegram_message
from app.services.notifications.webhook import send_webhook

logger = logging.getLogger(__name__)


def telegram_ready(cfg: SystemSettings) -> bool:
    return bool(cfg.tg_enabled and cfg.tg_bot_token_encrypted and (cfg.tg_chat_id or "").strip())


def email_ready(cfg: SystemSettings) -> bool:
    return bool(
        getattr(cfg, "alert_email_enabled", False)
        and (cfg.smtp_host or "").strip()
        and parse_recipients(getattr(cfg, "alert_email_recipients", None))
    )


def webhook_ready(cfg: SystemSettings) -> bool:
    return bool(getattr(cfg, "webhook_enabled", False) and (getattr(cfg, "webhook_url", None) or "").strip())


_READY = {CHANNEL_TELEGRAM: telegram_ready, CHANNEL_EMAIL: email_ready, CHANNEL_WEBHOOK: webhook_ready}


def enabled_channels(cfg: SystemSettings | None, wanted: list[str] | None = None) -> list[str]:
    """Canales externos habilitados y configurados; si `wanted` se indica, solo los de esa lista."""
    if cfg is None:
        return []
    candidates = EXTERNAL_CHANNELS if wanted is None else [c for c in EXTERNAL_CHANNELS if c in wanted]
    return [c for c in candidates if _READY[c](cfg)]


def _decrypt(value: str | None) -> str | None:
    if not value:
        return None
    return decrypt_secret(value)


def send_via_channel(
    cfg: SystemSettings,
    channel: str,
    *,
    subject: str,
    html_text: str,
    payload: dict[str, Any],
) -> None:
    """Envía por un canal concreto. Lanza la excepción del canal si falla."""
    if channel == CHANNEL_TELEGRAM:
        send_telegram_message(
            _decrypt(cfg.tg_bot_token_encrypted) or "", cfg.tg_chat_id or "", html_text,
            thread_id=cfg.tg_thread_id,
        )
    elif channel == CHANNEL_EMAIL:
        send_email(
            host=cfg.smtp_host,
            port=cfg.smtp_port,
            user=cfg.smtp_user,
            password=_decrypt(cfg.smtp_password_encrypted),
            use_tls=bool(cfg.smtp_use_tls),
            from_email=cfg.smtp_from_email,
            from_name=cfg.smtp_from_name,
            recipients=parse_recipients(cfg.alert_email_recipients),
            subject=subject,
            html_text=html_text,
        )
    elif channel == CHANNEL_WEBHOOK:
        body = {
            **payload,
            "title": subject,
            "text": html_to_text(html_text),
            "sent_at": datetime.now(UTC).isoformat(),
        }
        send_webhook(cfg.webhook_url, body, secret=_decrypt(cfg.webhook_secret_encrypted))
    elif channel == CHANNEL_IN_APP:
        return
    else:
        raise ValueError(f"Canal desconocido: {channel}")


def deliver(
    cfg: SystemSettings,
    channels: list[str],
    *,
    subject: str,
    html_text: str,
    payload: dict[str, Any],
) -> dict[str, str | None]:
    """Envía por cada canal; devuelve {canal: None si se envió, o el mensaje de error}."""
    results: dict[str, str | None] = {}
    for channel in channels:
        try:
            send_via_channel(cfg, channel, subject=subject, html_text=html_text, payload=payload)
            results[channel] = None
        except Exception as exc:  # cada canal falla por su cuenta
            logger.warning("Fallo al enviar alerta por %s (%s): %s", channel, subject, exc)
            results[channel] = str(exc) or exc.__class__.__name__
    return results
