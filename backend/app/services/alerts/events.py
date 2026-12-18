"""Historial de alertas: abrir, actualizar y cerrar `AlertEvent` por `dedup_key`.

Hay a lo sumo un evento abierto (sin `resolved_at`) por clave. Cada cambio de estado (apertura,
escalada, recuperación) se agrega a `timeline`. Las funciones hacen commit propio porque las
llaman tareas en segundo plano con su propia sesión.
"""
from __future__ import annotations

import logging
from datetime import datetime
from typing import Any

from sqlalchemy.orm import Session

from app.models.alert import AlertEvent
from app.services.notifications.email import html_to_text

logger = logging.getLogger(__name__)


def find_open(db: Session, dedup_key: str) -> AlertEvent | None:
    return (
        db.query(AlertEvent)
        .filter(AlertEvent.dedup_key == dedup_key, AlertEvent.resolved_at.is_(None))
        .order_by(AlertEvent.started_at.desc())
        .first()
    )


TIMELINE_LIMIT = 50


def append_timeline(event: AlertEvent, at: datetime, label: str, severity: str | None = None) -> bool:
    """Agrega un cambio de estado si difiere del último. Devuelve True si se agregó."""
    timeline = list(event.timeline or [])
    if timeline and timeline[-1].get("label") == label:
        return False
    entry = {"at": at.isoformat(), "label": label}
    if severity:
        entry["severity"] = severity
    timeline.append(entry)
    event.timeline = timeline[-TIMELINE_LIMIT:]  # reasignar: JSON no detecta mutaciones in situ
    return True


def open_or_update(
    db: Session,
    *,
    dedup_key: str,
    alert_type: str,
    severity: str,
    entity_type: str,
    entity_id: Any,
    entity_name: str,
    title: str,
    now: datetime,
    message: str | None = None,
    details: dict | None = None,
    rule_id=None,
    notified: bool | None = None,
    status_label: str | None = None,
) -> tuple[AlertEvent, bool]:
    """Abre un evento o actualiza el abierto. Devuelve (evento, creado).

    `status_label` (p. ej. "Fuera de línea") se registra en la línea de tiempo cuando cambia.
    """
    event = find_open(db, dedup_key)
    created = event is None
    if created:
        event = AlertEvent(
            dedup_key=dedup_key,
            rule_id=rule_id,
            entity_type=entity_type,
            entity_id=str(entity_id),
            started_at=now,
            notified=False,
        )
        db.add(event)
    event.alert_type = alert_type
    event.severity = severity
    event.entity_name = (entity_name or "")[:200]
    event.title = title[:200]
    if message is not None:
        # `message` llega con el HTML de Telegram (<b>, <code>); se guarda como texto plano.
        event.message = html_to_text(message)
    if details is not None:
        event.details = details
    if notified:
        event.notified = True
    append_timeline(event, now, status_label or title, severity)
    event.last_seen_at = now
    db.commit()
    return event, created


def close_event(event: AlertEvent, now: datetime, label: str = "Recuperado") -> None:
    """Marca el evento como resuelto y registra la recuperación (sin commit)."""
    append_timeline(event, now, label, "ok")
    event.resolved_at = now
    event.last_seen_at = now


def resolve(db: Session, dedup_key: str, now: datetime, label: str = "Recuperado") -> AlertEvent | None:
    """Cierra el evento abierto de la clave (si hay). Devuelve el evento cerrado."""
    event = find_open(db, dedup_key)
    if event is None:
        return None
    close_event(event, now, label)
    db.commit()
    return event


def safe(fn, *args, **kwargs):
    """Ejecuta una operación de historial sin dejar que un fallo corte el flujo de alertas."""
    try:
        return fn(*args, **kwargs)
    except Exception as exc:
        logger.warning("No se pudo registrar el evento de alerta: %s", exc)
        try:
            args[0].rollback()
        except Exception:
            pass
        return None
