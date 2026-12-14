"""Cliente HTTP para Telegram Bot API (sendMessage) con formato HTML seguro."""
from __future__ import annotations

import html
import logging
from typing import Any

import httpx

logger = logging.getLogger(__name__)

TELEGRAM_API_BASE = "https://api.telegram.org"
TELEGRAM_TIMEOUT_SECONDS = 8.0


class TelegramError(RuntimeError):
    """Error al enviar un mensaje mediante Telegram Bot API."""


def escape_html(value: Any) -> str:
    """Escapa texto arbitrario para incrustarlo con seguridad en `parse_mode=HTML`."""
    return html.escape("" if value is None else str(value), quote=False)


def parse_chat_ids(raw: str | None) -> list[str]:
    """Divide una lista de Chat IDs separados por coma o espacio."""
    if not raw:
        return []
    parts = [p.strip() for p in raw.replace(";", ",").split(",")]
    return [p for p in parts if p]


def _human_telegram_error(status_code: int, description: str) -> str:
    lower = description.lower()
    if status_code == 401 or "unauthorized" in lower:
        return "Token del bot inválido o revocado (verifica el token en @BotFather)."
    if "chat not found" in lower:
        return "Chat ID no encontrado: asegúrate de iniciar conversación con el bot o agregarlo al grupo."
    if "bot was blocked" in lower or "bot was kicked" in lower:
        return "El bot fue bloqueado o expulsado del chat/grupo."
    if "message thread not found" in lower:
        return "Topic / Thread ID no encontrado en el grupo."
    if "not enough rights" in lower or "have no rights" in lower:
        return "El bot no tiene permisos para escribir en el grupo/canal."
    return description or f"Error HTTP {status_code} de Telegram"


def send_telegram_message(
    bot_token: str,
    chat_id: str,
    html_text: str,
    *,
    thread_id: int | None = None,
    timeout: float = TELEGRAM_TIMEOUT_SECONDS,
) -> list[dict]:
    """Envía un mensaje HTML a uno o varios `chat_id` (separados por coma).

    Lanza `TelegramError` si falta configuración o si falla algún envío.
    """
    token = (bot_token or "").strip()
    if not token:
        raise TelegramError("Falta el Bot Token de Telegram.")
    chat_ids = parse_chat_ids(chat_id)
    if not chat_ids:
        raise TelegramError("Falta al menos un Chat ID de destino.")

    url = f"{TELEGRAM_API_BASE}/bot{token}/sendMessage"
    responses: list[dict] = []
    errors: list[str] = []

    with httpx.Client(timeout=timeout) as client:
        for target in chat_ids:
            payload: dict[str, Any] = {
                "chat_id": target,
                "text": html_text,
                "parse_mode": "HTML",
                "disable_web_page_preview": True,
            }
            if thread_id is not None:
                payload["message_thread_id"] = thread_id
            try:
                resp = client.post(url, json=payload)
            except httpx.TimeoutException as exc:
                errors.append(f"{target}: tiempo de espera agotado ({exc})")
                continue
            except httpx.HTTPError as exc:
                errors.append(f"{target}: error de red al contactar Telegram ({exc})")
                continue

            try:
                body = resp.json()
            except ValueError:
                body = {}

            if resp.status_code == 200 and body.get("ok") is True:
                responses.append(body)
            else:
                desc = str(body.get("description") or resp.text[:200])
                errors.append(f"{target}: {_human_telegram_error(resp.status_code, desc)}")

    if errors and not responses:
        raise TelegramError("; ".join(errors))
    if errors:
        logger.warning("Telegram: algunos destinatarios fallaron: %s", "; ".join(errors))
    return responses


def send_telegram_test(
    bot_token: str,
    chat_id: str,
    *,
    thread_id: int | None = None,
    company_name: str | None = None,
) -> None:
    """Envía un mensaje de prueba para validar credenciales y permisos del bot."""
    header = f"<b>✅ Prueba de alertas — {escape_html(company_name or 'ISPSETUP')}</b>"
    text = (
        f"{header}\n"
        "La conexión con el bot de Telegram funciona correctamente.\n"
        "Recibirás aquí las alertas de conectividad, caída de WAN y pérdida de Internet "
        "de tus routers y balanceadores."
    )
    send_telegram_message(bot_token, chat_id, text, thread_id=thread_id)
