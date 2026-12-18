"""
Alertas: historial de eventos (activas / resueltas), reglas de umbral y canales de notificación.
"""
import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, HTTPException, Query, status
from sqlalchemy import func, or_

from app.core.deps import AdminOnly, AdminOrTechnician, DBSession
from app.core.security import encrypt_secret
from app.models.alert import (
    REVIEW_DONE,
    REVIEW_IN_PROGRESS,
    REVIEW_PENDING,
    SEVERITY_CRITICAL,
    SEVERITY_WARNING,
    AlertEvent,
    AlertNote,
    AlertRule,
)
from app.models.router import Router
from app.models.system_settings import SystemSettings
from app.schemas.alert import (
    AlertChannelsRead,
    AlertChannelsUpdate,
    AlertChannelTest,
    AlertChannelTestResult,
    AlertEventDetail,
    AlertEventPage,
    AlertEventRead,
    AlertNoteCreate,
    AlertNoteRead,
    AlertReviewPayload,
    AlertRuleCreate,
    AlertRuleRead,
    AlertRuleUpdate,
    AlertSummary,
    DigestSettings,
    DigestSettingsRead,
)
from app.services.audit_service import AuditAction, audit_detail, changed_fields, log_event
from app.services.notifications.channels import send_via_channel, telegram_ready

router = APIRouter(prefix="/alerts", tags=["alerts"])


# ── Eventos ──────────────────────────────────────────────────────────────────
@router.get("/events", response_model=AlertEventPage)
def list_events(
    db: DBSession,
    _: AdminOrTechnician,
    state: str = Query("active", pattern="^(active|resolved|all)$"),
    alert_type: str | None = None,
    severity: str | None = None,
    entity_type: str | None = None,
    entity_id: str | None = Query(None, max_length=64),
    review_status: str | None = Query(None, pattern="^(pending|in_progress|reviewed)$"),
    search: str | None = Query(None, max_length=100),
    page: int = Query(1, ge=1),
    page_size: int = Query(25, ge=1, le=200),
) -> AlertEventPage:
    q = db.query(AlertEvent)
    if state == "active":
        q = q.filter(AlertEvent.resolved_at.is_(None))
    elif state == "resolved":
        q = q.filter(AlertEvent.resolved_at.isnot(None))
    if alert_type:
        q = q.filter(AlertEvent.alert_type == alert_type)
    if severity:
        q = q.filter(AlertEvent.severity == severity)
    if entity_type:
        q = q.filter(AlertEvent.entity_type == entity_type)
    if entity_id:
        q = q.filter(AlertEvent.entity_id == entity_id)
    if review_status:
        q = q.filter(AlertEvent.review_status == review_status)
    if search and search.strip():
        like = f"%{search.strip()}%"
        q = q.filter(or_(AlertEvent.entity_name.ilike(like), AlertEvent.title.ilike(like)))
    total = q.count()
    items = (
        q.order_by(AlertEvent.started_at.desc())
        .offset((page - 1) * page_size)
        .limit(page_size)
        .all()
    )
    counts = dict(
        db.query(AlertNote.event_id, func.count(AlertNote.id))
        .filter(AlertNote.event_id.in_([e.id for e in items]))
        .group_by(AlertNote.event_id)
        .all()
    ) if items else {}
    reads = []
    for e in items:
        r = AlertEventRead.model_validate(e)
        r.notes_count = counts.get(e.id, 0)
        reads.append(r)
    return AlertEventPage(items=reads, total=total, page=page, page_size=page_size)


@router.get("/summary", response_model=AlertSummary)
def alerts_summary(db: DBSession, _: AdminOrTechnician) -> AlertSummary:
    rows = (
        db.query(AlertEvent.severity, func.count(), func.count(AlertEvent.acknowledged_at))
        .filter(AlertEvent.resolved_at.is_(None))
        .group_by(AlertEvent.severity)
        .all()
    )
    by_sev = {sev: (total, acked) for sev, total, acked in rows}
    active = sum(t for t, _ in by_sev.values())
    acked = sum(a for _, a in by_sev.values())
    pending_review = db.query(func.count(AlertEvent.id)).filter(
        AlertEvent.review_status != REVIEW_DONE).scalar() or 0
    return AlertSummary(
        active=active,
        critical=by_sev.get(SEVERITY_CRITICAL, (0, 0))[0],
        warning=by_sev.get(SEVERITY_WARNING, (0, 0))[0],
        unacknowledged=active - acked,
        pending_review=pending_review,
    )


def _get_event(db, event_id: uuid.UUID) -> AlertEvent:
    event = db.get(AlertEvent, event_id)
    if not event:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Alerta no encontrada")
    return event


def _detail(db, event: AlertEvent) -> AlertEventDetail:
    notes = db.query(AlertNote).filter(AlertNote.event_id == event.id).order_by(AlertNote.created_at).all()
    data = AlertEventDetail.model_validate(event)
    data.notes = [AlertNoteRead.model_validate(n) for n in notes]
    data.notes_count = len(notes)
    return data


@router.get("/events/{event_id}", response_model=AlertEventDetail)
def get_event(event_id: uuid.UUID, db: DBSession, _: AdminOrTechnician) -> AlertEventDetail:
    return _detail(db, _get_event(db, event_id))


@router.post("/events/{event_id}/acknowledge", response_model=AlertEventDetail)
def acknowledge_event(event_id: uuid.UUID, db: DBSession, current_user: AdminOrTechnician) -> AlertEventDetail:
    """"Tomar" la alerta: el técnico se hace cargo (pasa a revisión en curso)."""
    event = _get_event(db, event_id)
    if event.acknowledged_at is None or event.acknowledged_by != current_user.name:
        event.acknowledged_at = datetime.now(timezone.utc)
        event.acknowledged_by = current_user.name
        if event.review_status == REVIEW_PENDING:
            event.review_status = REVIEW_IN_PROGRESS
        db.commit()
        db.refresh(event)
        log_event(
            db, AuditAction.ACKNOWLEDGE_ALERT,
            entity_type="AlertEvent", entity_id=event.id, entity_name=event.title,
            user_id=current_user.id, user_name=current_user.name,
            detail=audit_detail("Alerta tomada", alert_type=event.alert_type, entity=event.entity_name),
        )
    return _detail(db, event)


@router.post("/events/{event_id}/notes", response_model=AlertEventDetail, status_code=status.HTTP_201_CREATED)
def add_note(event_id: uuid.UUID, payload: AlertNoteCreate, db: DBSession,
             current_user: AdminOrTechnician) -> AlertEventDetail:
    event = _get_event(db, event_id)
    db.add(AlertNote(event_id=event.id, user_name=current_user.name, text=payload.text.strip()))
    if event.review_status == REVIEW_PENDING:
        event.review_status = REVIEW_IN_PROGRESS
    db.commit()
    db.refresh(event)
    return _detail(db, event)


@router.post("/events/{event_id}/review", response_model=AlertEventDetail)
def review_event(event_id: uuid.UUID, payload: AlertReviewPayload, db: DBSession,
                 current_user: AdminOrTechnician) -> AlertEventDetail:
    """Cierra la revisión técnica con un comentario (o la reabre). No cambia el estado de la alerta."""
    event = _get_event(db, event_id)
    now = datetime.now(timezone.utc)
    if payload.status == "reviewed":
        event.review_status = REVIEW_DONE
        event.reviewed_at = now
        event.reviewed_by = current_user.name
        event.review_note = payload.note.strip()
        if event.acknowledged_at is None:
            event.acknowledged_at = now
            event.acknowledged_by = current_user.name
    else:
        event.review_status = REVIEW_IN_PROGRESS
        event.reviewed_at = None
        event.reviewed_by = None
    db.commit()
    db.refresh(event)
    log_event(
        db, AuditAction.REVIEW_ALERT,
        entity_type="AlertEvent", entity_id=event.id, entity_name=event.title,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Revisión de alerta cerrada" if payload.status == "reviewed" else "Revisión reabierta",
                            note=payload.note),
    )
    return _detail(db, event)


# ── Reglas ───────────────────────────────────────────────────────────────────
def _rule_read(db, rule: AlertRule, active_counts: dict | None = None) -> AlertRuleRead:
    router_name = None
    if rule.router_id:
        r = db.get(Router, rule.router_id)
        router_name = r.name if r else None
    if active_counts is None:
        active = db.query(func.count(AlertEvent.id)).filter(
            AlertEvent.rule_id == rule.id, AlertEvent.resolved_at.is_(None)).scalar() or 0
    else:
        active = active_counts.get(rule.id, 0)
    data = AlertRuleRead.model_validate(rule)
    data.router_name = router_name
    data.active_events = active
    return data


def _check_router(db, router_id: uuid.UUID | None) -> None:
    if router_id and not db.get(Router, router_id):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Router no encontrado")


@router.get("/rules", response_model=list[AlertRuleRead])
def list_rules(db: DBSession, _: AdminOrTechnician) -> list[AlertRuleRead]:
    counts = dict(
        db.query(AlertEvent.rule_id, func.count(AlertEvent.id))
        .filter(AlertEvent.resolved_at.is_(None), AlertEvent.rule_id.isnot(None))
        .group_by(AlertEvent.rule_id)
        .all()
    )
    rules = db.query(AlertRule).order_by(AlertRule.created_at).all()
    return [_rule_read(db, r, counts) for r in rules]


@router.post("/rules", response_model=AlertRuleRead, status_code=status.HTTP_201_CREATED)
def create_rule(payload: AlertRuleCreate, db: DBSession, current_user: AdminOnly) -> AlertRuleRead:
    _check_router(db, payload.router_id)
    rule = AlertRule(**payload.model_dump())
    rule.name = rule.name.strip()
    db.add(rule)
    db.commit()
    db.refresh(rule)
    log_event(
        db, AuditAction.CREATE_ALERT_RULE,
        entity_type="AlertRule", entity_id=rule.id, entity_name=rule.name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Regla de alerta creada", rule_type=rule.rule_type,
                            threshold=rule.threshold, duration_minutes=rule.duration_minutes),
    )
    return _rule_read(db, rule)


@router.put("/rules/{rule_id}", response_model=AlertRuleRead)
def update_rule(rule_id: uuid.UUID, payload: AlertRuleUpdate, db: DBSession, current_user: AdminOnly) -> AlertRuleRead:
    rule = db.get(AlertRule, rule_id)
    if not rule:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Regla no encontrada")
    _check_router(db, payload.router_id)
    data = payload.model_dump()
    data["name"] = data["name"].strip()
    before = {k: getattr(rule, k) for k in data}
    for k, v in data.items():
        setattr(rule, k, v)
    db.commit()
    db.refresh(rule)
    log_event(
        db, AuditAction.UPDATE_ALERT_RULE,
        entity_type="AlertRule", entity_id=rule.id, entity_name=rule.name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Regla de alerta actualizada", changes=changed_fields(before, data)),
    )
    return _rule_read(db, rule)


@router.delete("/rules/{rule_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_rule(rule_id: uuid.UUID, db: DBSession, current_user: AdminOnly) -> None:
    rule = db.get(AlertRule, rule_id)
    if not rule:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Regla no encontrada")
    now = datetime.now(timezone.utc)
    db.query(AlertEvent).filter(AlertEvent.rule_id == rule.id, AlertEvent.resolved_at.is_(None)).update(
        {AlertEvent.resolved_at: now, AlertEvent.last_seen_at: now}, synchronize_session=False)
    name = rule.name
    db.delete(rule)
    db.commit()
    log_event(
        db, AuditAction.DELETE_ALERT_RULE,
        entity_type="AlertRule", entity_id=rule_id, entity_name=name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Regla de alerta eliminada"),
    )


RECOMMENDED_RULES: list[dict] = [
    {"name": "AP sin respuesta", "rule_type": "ap_down", "threshold": 0, "duration_minutes": 5},
    {"name": "Señal baja en AP", "rule_type": "ap_low_signal", "threshold": -75, "duration_minutes": 15},
    {"name": "CCQ bajo en AP", "rule_type": "ap_low_ccq", "threshold": 60, "duration_minutes": 15},
    {"name": "Caída de estaciones en AP", "rule_type": "ap_stations_drop", "threshold": 50, "duration_minutes": 15},
    {"name": "CPU alta en router", "rule_type": "device_cpu", "threshold": 90, "duration_minutes": 10},
    {"name": "Temperatura alta en router", "rule_type": "device_temperature", "threshold": 75, "duration_minutes": 10},
    {"name": "Memoria alta en router", "rule_type": "device_memory", "threshold": 90, "duration_minutes": 10},
    {"name": "Respaldo de la base de datos", "rule_type": "backup_system", "threshold": 26, "duration_minutes": 0},
    {"name": "Respaldo de routers", "rule_type": "backup_router", "threshold": 26, "duration_minutes": 0},
]


@router.post("/rules/recommended", response_model=list[AlertRuleRead])
def create_recommended_rules(db: DBSession, current_user: AdminOnly) -> list[AlertRuleRead]:
    """Crea las reglas recomendadas cuyo tipo aún no existe (por Telegram si está listo)."""
    existing = {t for (t,) in db.query(AlertRule.rule_type).all()}
    channels = ["telegram"] if telegram_ready(_settings(db)) else []
    created = []
    for spec in RECOMMENDED_RULES:
        if spec["rule_type"] in existing:
            continue
        rule = AlertRule(**spec, direction="down", channels=channels, notify_recovery=True, enabled=True)
        db.add(rule)
        created.append(rule)
    db.commit()
    for rule in created:
        db.refresh(rule)
        log_event(
            db, AuditAction.CREATE_ALERT_RULE,
            entity_type="AlertRule", entity_id=rule.id, entity_name=rule.name,
            user_id=current_user.id, user_name=current_user.name,
            detail=audit_detail("Regla de alerta recomendada creada", rule_type=rule.rule_type),
        )
    return [_rule_read(db, r) for r in created]


# ── Resumen periódico ────────────────────────────────────────────────────────
@router.get("/digest", response_model=DigestSettingsRead)
def get_digest(db: DBSession, _: AdminOnly) -> DigestSettingsRead:
    cfg = _settings(db)
    return DigestSettingsRead(
        digest_enabled=bool(cfg.digest_enabled), digest_frequency=cfg.digest_frequency or "daily",
        digest_hour=cfg.digest_hour, digest_weekday=cfg.digest_weekday,
        digest_channels=cfg.digest_channels or [], digest_last_sent_at=cfg.digest_last_sent_at,
    )


@router.put("/digest", response_model=DigestSettingsRead)
def update_digest(payload: DigestSettings, db: DBSession, current_user: AdminOnly) -> DigestSettingsRead:
    cfg = _settings(db)
    for k, v in payload.model_dump().items():
        setattr(cfg, k, v)
    db.commit()
    log_event(
        db, AuditAction.UPDATE_ALERT_CHANNELS,
        entity_type="SystemSettings", user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Resumen periódico de alertas actualizado", **payload.model_dump()),
    )
    return get_digest(db, current_user)


@router.post("/digest/test", response_model=AlertChannelTestResult)
def test_digest(db: DBSession, _: AdminOnly) -> AlertChannelTestResult:
    """Envía ahora el resumen del período configurado por los canales del resumen."""
    from app.services.alerts.digest import send_digest

    cfg = _settings(db)
    if not cfg.digest_channels:
        return AlertChannelTestResult(success=False, message="Elige al menos un canal para el resumen.")
    send_digest(db, datetime.now(timezone.utc), force=True)
    return AlertChannelTestResult(success=True, message="Resumen encolado; llegará en unos segundos.")


# ── Canales ──────────────────────────────────────────────────────────────────
def _settings(db) -> SystemSettings:
    cfg = db.query(SystemSettings).first()
    if cfg is None:
        cfg = SystemSettings()
        db.add(cfg)
        db.commit()
        db.refresh(cfg)
    return cfg


def _channels_read(cfg: SystemSettings) -> AlertChannelsRead:
    return AlertChannelsRead(
        telegram_ready=telegram_ready(cfg),
        alert_email_enabled=bool(cfg.alert_email_enabled),
        alert_email_recipients=cfg.alert_email_recipients,
        smtp_configured=bool((cfg.smtp_host or "").strip()),
        webhook_enabled=bool(cfg.webhook_enabled),
        webhook_url=cfg.webhook_url,
        webhook_secret_set=bool(cfg.webhook_secret_encrypted),
    )


@router.get("/channels", response_model=AlertChannelsRead)
def get_channels(db: DBSession, _: AdminOnly) -> AlertChannelsRead:
    return _channels_read(_settings(db))


@router.put("/channels", response_model=AlertChannelsRead)
def update_channels(payload: AlertChannelsUpdate, db: DBSession, current_user: AdminOnly) -> AlertChannelsRead:
    cfg = _settings(db)
    data = payload.model_dump(exclude_unset=True)
    if "webhook_secret" in data:
        secret = (data.pop("webhook_secret") or "").strip()
        cfg.webhook_secret_encrypted = encrypt_secret(secret) if secret else None
    if "alert_email_recipients" in data:
        data["alert_email_recipients"] = (data["alert_email_recipients"] or "").strip() or None
    for k, v in data.items():
        setattr(cfg, k, v)
    db.commit()
    db.refresh(cfg)
    log_event(
        db, AuditAction.UPDATE_ALERT_CHANNELS,
        entity_type="SystemSettings",
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail("Canales de alerta actualizados", fields_changed=sorted(payload.model_fields_set)),
    )
    return _channels_read(cfg)


@router.post("/channels/test", response_model=AlertChannelTestResult)
def test_channel(payload: AlertChannelTest, db: DBSession, _: AdminOnly) -> AlertChannelTestResult:
    """Envía un mensaje de prueba por el canal indicado con la configuración guardada."""
    from app.models.company import Company

    cfg = _settings(db)
    company = db.query(Company).first()
    name = company.name if company else "ISPSETUP"
    html_text = (
        f"<b>✅ Prueba de alertas — {name}</b>\n"
        "El canal de notificaciones funciona correctamente."
    )
    try:
        send_via_channel(
            cfg, payload.channel,
            subject=f"Prueba de alertas — {name}",
            html_text=html_text,
            payload={"event": "test", "entity_type": "SystemSettings", "entity_name": name},
        )
        return AlertChannelTestResult(success=True, message="Mensaje de prueba enviado correctamente.")
    except Exception as exc:
        return AlertChannelTestResult(success=False, message="No se pudo enviar el mensaje de prueba.", error=str(exc))
