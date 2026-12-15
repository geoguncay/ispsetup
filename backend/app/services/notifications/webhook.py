"""Webhook genérico de alertas: POST JSON firmado con HMAC-SHA256 (opcional).

Cabeceras: `Content-Type: application/json`, `User-Agent: ISPSETUP-Alerts/1.0` y, si hay
secreto, `X-ISPSETUP-Signature: sha256=<hex>` calculado sobre el cuerpo exacto.
El cuerpo incluye `text` (texto plano), útil para Slack/Discord/Mattermost compatibles.
"""
from __future__ import annotations

import hashlib
import hmac
import json
from typing import Any

import httpx

WEBHOOK_TIMEOUT_SECONDS = 8.0


class WebhookError(RuntimeError):
    """Error al enviar una alerta por webhook."""


def sign_body(secret: str, body: bytes) -> str:
    return "sha256=" + hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()


def send_webhook(url: str | None, payload: dict[str, Any], *, secret: str | None = None,
                 timeout: float = WEBHOOK_TIMEOUT_SECONDS) -> int:
    if not url or not url.lower().startswith(("http://", "https://")):
        raise WebhookError("URL de webhook inválida (debe empezar por http:// o https://).")
    body = json.dumps(payload, ensure_ascii=False, default=str).encode()
    headers = {"Content-Type": "application/json", "User-Agent": "ISPSETUP-Alerts/1.0"}
    if secret:
        headers["X-ISPSETUP-Signature"] = sign_body(secret, body)
    try:
        with httpx.Client(timeout=timeout) as client:
            resp = client.post(url, content=body, headers=headers)
    except httpx.TimeoutException as exc:
        raise WebhookError(f"Tiempo de espera agotado ({exc})") from exc
    except httpx.HTTPError as exc:
        raise WebhookError(f"Error de red: {exc}") from exc
    if resp.status_code >= 400:
        raise WebhookError(f"El webhook respondió HTTP {resp.status_code}: {resp.text[:200]}")
    return resp.status_code
