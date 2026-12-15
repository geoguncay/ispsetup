"""Envío de alertas por correo (SMTP) con la configuración de Ajustes ▸ Notificaciones."""
from __future__ import annotations

import re
import smtplib
import ssl
from email.message import EmailMessage
from email.utils import formataddr

SMTP_TIMEOUT_SECONDS = 15


class EmailError(RuntimeError):
    """Error al enviar un correo por SMTP."""


def parse_recipients(raw: str | None) -> list[str]:
    if not raw:
        return []
    parts = re.split(r"[,;\s]+", raw)
    return [p.strip() for p in parts if p.strip() and "@" in p]


def html_to_text(html_text: str) -> str:
    """Convierte el HTML simple de las alertas (b, code, saltos) en texto plano."""
    import html as _html

    text = re.sub(r"<br\s*/?>", "\n", html_text)
    text = re.sub(r"<[^>]+>", "", text)
    return _html.unescape(text)


def send_email(
    *,
    host: str | None,
    port: int | None,
    user: str | None,
    password: str | None,
    use_tls: bool,
    from_email: str | None,
    from_name: str | None,
    recipients: list[str],
    subject: str,
    html_text: str,
    timeout: float = SMTP_TIMEOUT_SECONDS,
) -> None:
    """Envía un correo multiparte (texto + HTML). Lanza `EmailError` ante cualquier fallo."""
    if not host:
        raise EmailError("Falta el servidor SMTP (Ajustes ▸ Notificaciones ▸ Correo).")
    if not recipients:
        raise EmailError("No hay destinatarios configurados para las alertas por correo.")
    sender = from_email or user
    if not sender:
        raise EmailError("Falta el correo remitente.")

    msg = EmailMessage()
    msg["Subject"] = subject
    msg["From"] = formataddr((from_name or "ISPSETUP", sender))
    msg["To"] = ", ".join(recipients)
    msg.set_content(html_to_text(html_text))
    body = html_text.replace("\n", "<br>\n")
    msg.add_alternative(f"<html><body style=\"font-family:sans-serif\">{body}</body></html>", subtype="html")

    port = port or (465 if not use_tls else 587)
    try:
        if port == 465:
            with smtplib.SMTP_SSL(host, port, timeout=timeout, context=ssl.create_default_context()) as smtp:
                if user and password:
                    smtp.login(user, password)
                smtp.send_message(msg)
        else:
            with smtplib.SMTP(host, port, timeout=timeout) as smtp:
                if use_tls:
                    smtp.starttls(context=ssl.create_default_context())
                if user and password:
                    smtp.login(user, password)
                smtp.send_message(msg)
    except smtplib.SMTPAuthenticationError as exc:
        raise EmailError("Usuario o contraseña SMTP incorrectos.") from exc
    except (smtplib.SMTPException, OSError) as exc:
        raise EmailError(f"Error SMTP: {exc}") from exc
