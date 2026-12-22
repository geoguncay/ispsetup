"""Catálogo y matriz unificada de Alertas y Notificaciones en ISPSETUP.

Centraliza QUÉ tipos de eventos están activos y POR QUÉ CANALES se entregan
(`ispsetup`, `telegram`, `email`, `webhook`), manteniendo sincronizadas las reglas
globales `AlertRule` (`router_id IS NULL`) y permitiendo herencia o personalización
por equipo (Router / Balanceador) y filtro personal de campana por usuario.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any

from sqlalchemy.orm import Session

from app.models.alert import (
    CHANNEL_EMAIL,
    CHANNEL_IN_APP,
    CHANNEL_TELEGRAM,
    CHANNEL_WEBHOOK,
    CHANNELS,
    EXTERNAL_CHANNELS,
    AlertEvent,
    AlertRule,
)
from app.models.system_settings import SystemSettings
from app.models.user import User
from app.schemas.alert import (
    THRESHOLD_RANGES,
    NotificationEventPreference,
    NotificationPreferencesRead,
    NotificationPreferencesUpdate,
    UserBellPreferences,
)
from app.services.notifications.channels import email_ready, telegram_ready, webhook_ready

ALL_DEFAULT_CHANNELS = [CHANNEL_IN_APP, CHANNEL_TELEGRAM, CHANNEL_EMAIL, CHANNEL_WEBHOOK]
IN_APP_AND_TELEGRAM = [CHANNEL_IN_APP, CHANNEL_TELEGRAM]


@dataclass(frozen=True)
class EventCatalogEntry:
    code: str
    category: str  # connectivity | device_health | traffic_rf | system_backups | isp_operations
    label: str
    description: str
    kind: str  # connectivity | rule | operation
    severity: str  # critical | warning | info
    default_enabled: bool = True
    default_channels: tuple[str, ...] = tuple(ALL_DEFAULT_CHANNELS)
    only_in_app: bool = False
    supports_recovery: bool = False
    default_notify_recovery: bool = True
    supports_threshold: bool = False
    default_threshold: int | None = None
    unit: str | None = None
    supports_duration: bool = False
    default_duration: int | None = None
    supports_direction: bool = False
    default_direction: str | None = None


EVENT_CATALOG: tuple[EventCatalogEntry, ...] = (
    # ── 1. Conectividad e Internet ───────────────────────────────────────────
    EventCatalogEntry(
        code="router_down",
        category="connectivity",
        label="Router fuera de línea o túnel caído",
        description="Cuando un router deja de responder a la API de RouterOS o cae su túnel de gestión.",
        kind="connectivity",
        severity="critical",
        default_enabled=True,
        default_channels=tuple(ALL_DEFAULT_CHANNELS),
        supports_recovery=True,
    ),
    EventCatalogEntry(
        code="lb_down",
        category="connectivity",
        label="Balanceador fuera de línea o túnel caído",
        description="Cuando un balanceador de carga pierde conexión con ISPSETUP.",
        kind="connectivity",
        severity="critical",
        default_enabled=True,
        default_channels=tuple(ALL_DEFAULT_CHANNELS),
        supports_recovery=True,
    ),
    EventCatalogEntry(
        code="no_internet",
        category="connectivity",
        label="Sin salida a Internet",
        description="El router o balanceador responde a la API pero perdió salida real a Internet.",
        kind="connectivity",
        severity="critical",
        default_enabled=True,
        default_channels=tuple(ALL_DEFAULT_CHANNELS),
        supports_recovery=True,
    ),
    EventCatalogEntry(
        code="wan_degraded",
        category="connectivity",
        label="WAN degradada o en respaldo (Failover)",
        description="Una o más salidas WAN de un balanceador cayeron mientras el servicio sigue por otra.",
        kind="connectivity",
        severity="warning",
        default_enabled=True,
        default_channels=tuple(ALL_DEFAULT_CHANNELS),
        supports_recovery=True,
    ),
    EventCatalogEntry(
        code="ap_down",
        category="connectivity",
        label="Punto de acceso (AP) sin respuesta",
        description="Un AP monitoreado por SNMP deja de responder durante la ventana indicada.",
        kind="rule",
        severity="critical",
        default_enabled=False,
        default_channels=tuple(IN_APP_AND_TELEGRAM),
        supports_recovery=True,
        supports_duration=True,
        default_duration=5,
        default_threshold=0,
    ),
    # ── 2. Salud y Recursos de Equipos ───────────────────────────────────────
    EventCatalogEntry(
        code="device_cpu",
        category="device_health",
        label="CPU alta en router",
        description="Promedio sostenido de carga de CPU por encima del umbral.",
        kind="rule",
        severity="warning",
        default_enabled=False,
        default_channels=tuple(IN_APP_AND_TELEGRAM),
        supports_recovery=True,
        supports_threshold=True,
        default_threshold=90,
        unit="%",
        supports_duration=True,
        default_duration=10,
    ),
    EventCatalogEntry(
        code="device_memory",
        category="device_health",
        label="Memoria alta en router",
        description="Promedio sostenido de memoria RAM utilizada por encima del umbral.",
        kind="rule",
        severity="warning",
        default_enabled=False,
        default_channels=tuple(IN_APP_AND_TELEGRAM),
        supports_recovery=True,
        supports_threshold=True,
        default_threshold=90,
        unit="%",
        supports_duration=True,
        default_duration=10,
    ),
    EventCatalogEntry(
        code="device_temperature",
        category="device_health",
        label="Temperatura alta en router",
        description="Temperatura interna reportada por sensores del equipo sobre el límite seguro.",
        kind="rule",
        severity="warning",
        default_enabled=False,
        default_channels=tuple(IN_APP_AND_TELEGRAM),
        supports_recovery=True,
        supports_threshold=True,
        default_threshold=75,
        unit="°C",
        supports_duration=True,
        default_duration=10,
    ),
    EventCatalogEntry(
        code="device_disk",
        category="device_health",
        label="Almacenamiento casi lleno en router",
        description="Porcentaje de disco/flash ocupado en el router por encima del umbral.",
        kind="rule",
        severity="warning",
        default_enabled=False,
        default_channels=(CHANNEL_IN_APP,),
        supports_recovery=True,
        supports_threshold=True,
        default_threshold=90,
        unit="%",
        default_duration=0,
    ),
    # ── 3. Tráfico, Clientes y Radiofrecuencia ───────────────────────────────
    EventCatalogEntry(
        code="link_saturation",
        category="traffic_rf",
        label="Saturación de enlace de router",
        description="El tráfico agregado supera el porcentaje indicado respecto a la capacidad del router.",
        kind="rule",
        severity="warning",
        default_enabled=False,
        default_channels=tuple(IN_APP_AND_TELEGRAM),
        supports_recovery=True,
        supports_threshold=True,
        default_threshold=85,
        unit="%",
        supports_duration=True,
        default_duration=5,
        supports_direction=True,
        default_direction="down",
    ),
    EventCatalogEntry(
        code="client_high_usage",
        category="traffic_rf",
        label="Consumo alto sostenido de cliente",
        description="Un cliente utiliza de forma continua un porcentaje elevado de la velocidad de su plan.",
        kind="rule",
        severity="warning",
        default_enabled=False,
        default_channels=(CHANNEL_IN_APP,),
        supports_recovery=False,
        default_notify_recovery=False,
        supports_threshold=True,
        default_threshold=90,
        unit="%",
        supports_duration=True,
        default_duration=10,
        supports_direction=True,
        default_direction="down",
    ),
    EventCatalogEntry(
        code="ap_low_signal",
        category="traffic_rf",
        label="Señal baja en AP",
        description="Promedio de señal RF de las estaciones del AP inferior o igual al umbral.",
        kind="rule",
        severity="warning",
        default_enabled=False,
        default_channels=tuple(IN_APP_AND_TELEGRAM),
        supports_recovery=True,
        supports_threshold=True,
        default_threshold=-75,
        unit="dBm",
        supports_duration=True,
        default_duration=15,
    ),
    EventCatalogEntry(
        code="ap_low_ccq",
        category="traffic_rf",
        label="CCQ bajo en AP",
        description="Calidad de transmisión inalámbrica (CCQ) promedio por debajo del mínimo esperado.",
        kind="rule",
        severity="warning",
        default_enabled=False,
        default_channels=tuple(IN_APP_AND_TELEGRAM),
        supports_recovery=True,
        supports_threshold=True,
        default_threshold=60,
        unit="%",
        supports_duration=True,
        default_duration=15,
    ),
    EventCatalogEntry(
        code="ap_stations_drop",
        category="traffic_rf",
        label="Caída brusca de estaciones en AP",
        description="El AP pierde al menos el porcentaje indicado de sus estaciones conectadas.",
        kind="rule",
        severity="warning",
        default_enabled=False,
        default_channels=tuple(IN_APP_AND_TELEGRAM),
        supports_recovery=True,
        supports_threshold=True,
        default_threshold=50,
        unit="%",
        supports_duration=True,
        default_duration=15,
    ),
    # ── 4. Sistema y Respaldos ───────────────────────────────────────────────
    EventCatalogEntry(
        code="backup_system",
        category="system_backups",
        label="Respaldo de la base de datos",
        description="Avisa si el último respaldo automático falló o supera las horas sin copia válida.",
        kind="rule",
        severity="warning",
        default_enabled=False,
        default_channels=(CHANNEL_IN_APP, CHANNEL_TELEGRAM, CHANNEL_EMAIL),
        supports_recovery=True,
        supports_threshold=True,
        default_threshold=26,
        unit="h",
        default_duration=0,
    ),
    EventCatalogEntry(
        code="backup_router",
        category="system_backups",
        label="Respaldo de configuración de routers",
        description="Avisa si un router lleva más de las horas indicadas sin respaldo correcto.",
        kind="rule",
        severity="warning",
        default_enabled=False,
        default_channels=(CHANNEL_IN_APP, CHANNEL_TELEGRAM),
        supports_recovery=True,
        supports_threshold=True,
        default_threshold=26,
        unit="h",
        default_duration=0,
    ),
    # ── 5. Operación, Facturación e Inventario (Campana ISPSETUP) ────────────
    EventCatalogEntry(
        code="overdue_invoices",
        category="isp_operations",
        label="Facturas vencidas y clientes en mora",
        description="Muestra en la campana de ISPSETUP el resumen de facturas vencidas pendientes de cobro.",
        kind="operation",
        severity="warning",
        default_enabled=True,
        default_channels=(CHANNEL_IN_APP,),
        only_in_app=True,
    ),
    EventCatalogEntry(
        code="low_stock",
        category="isp_operations",
        label="Stock bajo en inventario",
        description="Muestra aviso en ISPSETUP cuando materiales o equipos llegan a su stock mínimo.",
        kind="operation",
        severity="warning",
        default_enabled=True,
        default_channels=(CHANNEL_IN_APP,),
        only_in_app=True,
    ),
    EventCatalogEntry(
        code="suspensions_due",
        category="isp_operations",
        label="Suspensiones programadas por ejecutar",
        description="Muestra aviso en ISPSETUP cuando hay cortes aplazados cuya fecha ya se cumplió.",
        kind="operation",
        severity="info",
        default_enabled=True,
        default_channels=(CHANNEL_IN_APP,),
        only_in_app=True,
    ),
)

CATALOG_BY_CODE: dict[str, EventCatalogEntry] = {entry.code: entry for entry in EVENT_CATALOG}


def _stored_events_map(cfg: SystemSettings | None) -> dict[str, dict[str, Any]]:
    raw = getattr(cfg, "notification_preferences", None) if cfg is not None else None
    if isinstance(raw, dict) and isinstance(raw.get("events"), dict):
        return {k: v for k, v in raw["events"].items() if isinstance(v, dict)}
    return {}


def _legacy_connectivity_enabled(cfg: SystemSettings | None, code: str) -> bool:
    if cfg is None:
        return True
    attr_map = {
        "router_down": "tg_notify_router_down",
        "lb_down": "tg_notify_lb_down",
        "no_internet": "tg_notify_no_internet",
        "wan_degraded": "tg_notify_wan_degraded",
    }
    attr = attr_map.get(code)
    return bool(getattr(cfg, attr, True)) if attr else True


def _clean_channels(raw_channels: Any, *, only_in_app: bool = False) -> list[str]:
    if not isinstance(raw_channels, list):
        return []
    allowed = (CHANNEL_IN_APP,) if only_in_app else CHANNELS
    return list(dict.fromkeys(c for c in raw_channels if c in allowed))


def build_preferences_read(db: Session, cfg: SystemSettings) -> NotificationPreferencesRead:
    """Construye la matriz efectiva combinando `notification_preferences` y las reglas globales `AlertRule`."""
    stored_map = _stored_events_map(cfg)
    all_rules = db.query(AlertRule).order_by(AlertRule.created_at).all()
    global_rules: dict[str, AlertRule] = {}
    custom_counts: dict[str, int] = {}
    for r in all_rules:
        if r.router_id is None and r.rule_type not in global_rules:
            global_rules[r.rule_type] = r
        elif r.router_id is not None:
            custom_counts[r.rule_type] = custom_counts.get(r.rule_type, 0) + 1

    in_app_master = bool(getattr(cfg, "in_app_notifications_enabled", True))
    channels_ready = {
        CHANNEL_IN_APP: in_app_master,
        CHANNEL_TELEGRAM: telegram_ready(cfg),
        CHANNEL_EMAIL: email_ready(cfg),
        CHANNEL_WEBHOOK: webhook_ready(cfg),
    }

    items: list[NotificationEventPreference] = []
    for entry in EVENT_CATALOG:
        saved = stored_map.get(entry.code)
        lo, hi = THRESHOLD_RANGES.get(entry.code, (None, None))

        if entry.kind == "rule":
            g_rule = global_rules.get(entry.code)
            if g_rule is not None:
                enabled = bool(g_rule.enabled)
                rule_channels = _clean_channels(g_rule.channels or [])
                # Compatibilidad: reglas creadas antes de `ispsetup` siempre aparecían en campana
                if saved is None and CHANNEL_IN_APP not in rule_channels:
                    rule_channels = [CHANNEL_IN_APP, *rule_channels]
                channels = rule_channels
                notify_recovery = bool(g_rule.notify_recovery)
                threshold = g_rule.threshold
                duration = g_rule.duration_minutes
                direction = g_rule.direction
            elif saved is not None:
                enabled = bool(saved.get("enabled", entry.default_enabled))
                channels = _clean_channels(saved.get("channels", list(entry.default_channels)))
                notify_recovery = bool(saved.get("notify_recovery", entry.default_notify_recovery))
                threshold = saved.get("threshold", entry.default_threshold)
                duration = saved.get("duration_minutes", entry.default_duration)
                direction = saved.get("direction", entry.default_direction)
            else:
                enabled = entry.default_enabled
                channels = list(entry.default_channels)
                notify_recovery = entry.default_notify_recovery
                threshold = entry.default_threshold
                duration = entry.default_duration
                direction = entry.default_direction
        elif entry.kind == "connectivity":
            if saved is not None:
                enabled = bool(saved.get("enabled", entry.default_enabled))
                channels = _clean_channels(saved.get("channels", list(entry.default_channels)))
                notify_recovery = bool(saved.get("notify_recovery", bool(getattr(cfg, "tg_notify_recovery", True))))
            else:
                enabled = _legacy_connectivity_enabled(cfg, entry.code)
                channels = list(entry.default_channels)
                notify_recovery = bool(getattr(cfg, "tg_notify_recovery", True))
            threshold = None
            duration = None
            direction = None
        else:  # operation
            if saved is not None:
                enabled = bool(saved.get("enabled", entry.default_enabled))
                channels = _clean_channels(
                    saved.get("channels", [CHANNEL_IN_APP] if enabled else []),
                    only_in_app=True,
                )
            else:
                enabled = entry.default_enabled
                channels = list(entry.default_channels)
            notify_recovery = False
            threshold = None
            duration = None
            direction = None

        items.append(
            NotificationEventPreference(
                code=entry.code,
                category=entry.category,  # type: ignore[arg-type]
                label=entry.label,
                description=entry.description,
                kind=entry.kind,  # type: ignore[arg-type]
                severity=entry.severity,  # type: ignore[arg-type]
                enabled=enabled,
                channels=channels,  # type: ignore[arg-type]
                only_in_app=entry.only_in_app,
                supports_recovery=entry.supports_recovery,
                notify_recovery=notify_recovery,
                supports_threshold=entry.supports_threshold,
                threshold=threshold if entry.supports_threshold else None,
                threshold_min=lo if entry.supports_threshold else None,
                threshold_max=hi if entry.supports_threshold else None,
                unit=entry.unit,
                supports_duration=entry.supports_duration,
                duration_minutes=duration if entry.supports_duration else None,
                supports_direction=entry.supports_direction,
                direction=direction if entry.supports_direction else None,  # type: ignore[arg-type]
                custom_router_rules=custom_counts.get(entry.code, 0),
            )
        )

    return NotificationPreferencesRead(
        in_app_enabled=in_app_master,
        channels_ready=channels_ready,
        events=items,
    )


def apply_preferences_update(
    db: Session,
    cfg: SystemSettings,
    payload: NotificationPreferencesUpdate,
) -> NotificationPreferencesRead:
    """Guarda la matriz en `SystemSettings` y sincroniza las reglas globales `AlertRule`."""
    if payload.in_app_enabled is not None:
        cfg.in_app_notifications_enabled = bool(payload.in_app_enabled)

    stored_map = dict(_stored_events_map(cfg))
    global_rules: dict[str, AlertRule] = {}
    for r in db.query(AlertRule).filter(AlertRule.router_id.is_(None)).order_by(AlertRule.created_at).all():
        if r.rule_type not in global_rules:
            global_rules[r.rule_type] = r

    now = datetime.now(timezone.utc)

    for item in payload.events:
        entry = CATALOG_BY_CODE.get(item.code)
        if entry is None:
            continue
        channels = _clean_channels(item.channels, only_in_app=entry.only_in_app)
        if entry.only_in_app and item.enabled and CHANNEL_IN_APP not in channels:
            channels = [CHANNEL_IN_APP]

        notify_rec = (
            bool(item.notify_recovery)
            if item.notify_recovery is not None
            else bool(stored_map.get(entry.code, {}).get("notify_recovery", entry.default_notify_recovery))
        )

        record: dict[str, Any] = {
            "enabled": bool(item.enabled),
            "channels": channels,
            "notify_recovery": notify_rec,
        }

        if entry.kind == "connectivity":
            # Mantener columnas legacy sincronizadas para compatibilidad
            if entry.code == "router_down":
                cfg.tg_notify_router_down = bool(item.enabled)
            elif entry.code == "lb_down":
                cfg.tg_notify_lb_down = bool(item.enabled)
            elif entry.code == "no_internet":
                cfg.tg_notify_no_internet = bool(item.enabled)
            elif entry.code == "wan_degraded":
                cfg.tg_notify_wan_degraded = bool(item.enabled)

        elif entry.kind == "rule":
            g_rule = global_rules.get(entry.code)
            lo, hi = THRESHOLD_RANGES[entry.code]
            raw_thr = item.threshold if item.threshold is not None else (g_rule.threshold if g_rule else entry.default_threshold or 0)
            threshold = 0 if entry.code == "ap_down" else max(lo, min(hi, int(raw_thr)))
            raw_dur = (
                item.duration_minutes
                if item.duration_minutes is not None
                else (g_rule.duration_minutes if g_rule else (entry.default_duration or 0))
            )
            duration = max(1 if entry.code in ("client_high_usage", "link_saturation") else 0, int(raw_dur))
            direction = item.direction or (g_rule.direction if g_rule else (entry.default_direction or "down"))

            record.update({
                "threshold": threshold,
                "duration_minutes": duration,
                "direction": direction,
            })

            if g_rule is not None:
                g_rule.enabled = bool(item.enabled)
                g_rule.channels = channels
                g_rule.notify_recovery = notify_rec
                g_rule.threshold = threshold
                g_rule.duration_minutes = duration
                g_rule.direction = direction
                if not g_rule.enabled:
                    db.query(AlertEvent).filter(
                        AlertEvent.rule_id == g_rule.id,
                        AlertEvent.resolved_at.is_(None),
                    ).update({AlertEvent.resolved_at: now, AlertEvent.last_seen_at: now}, synchronize_session=False)
            elif item.enabled:
                new_rule = AlertRule(
                    name=entry.label,
                    rule_type=entry.code,
                    threshold=threshold,
                    duration_minutes=duration,
                    direction=direction,
                    router_id=None,
                    channels=channels,
                    notify_recovery=notify_rec,
                    enabled=True,
                )
                db.add(new_rule)

        stored_map[entry.code] = record

    cfg.notification_preferences = {"events": stored_map}
    db.commit()
    db.refresh(cfg)
    return build_preferences_read(db, cfg)


def resolve_connectivity_policy(
    cfg: SystemSettings | None,
    *,
    kind: str,
    device: Any,
    status: str,
) -> dict[str, Any]:
    """Resuelve para un evento de conectividad si debe notificarse externamente, por qué canales y recuperación.

    Respeta la herencia global (`mode == "inherit"`, por defecto) o la personalización por equipo (`mode == "custom"`).
    """
    code_map = {
        "no_internet": "no_internet",
        "degraded": "wan_degraded",
        "failover": "wan_degraded",
    }
    event_code = code_map.get(status, "lb_down" if kind == "load_balancer" else "router_down")
    entry = CATALOG_BY_CODE[event_code]
    stored = _stored_events_map(cfg).get(event_code)

    if stored is not None:
        enabled = bool(stored.get("enabled", True))
        channels = _clean_channels(stored.get("channels", list(entry.default_channels)))
        notify_recovery = bool(stored.get("notify_recovery", True))
    else:
        enabled = _legacy_connectivity_enabled(cfg, event_code)
        channels = list(entry.default_channels)
        notify_recovery = bool(getattr(cfg, "tg_notify_recovery", True)) if cfg is not None else True

    # ¿El equipo tiene configuración personalizada ("custom" o legacy explícita)?
    dev_cfg = getattr(device, "alert_config", None)
    if isinstance(dev_cfg, dict):
        mode = dev_cfg.get("mode")
        # Compatibilidad legacy: si no tiene `mode`, solo sobrescribe si tenía switches en False explícitos
        has_legacy_override = mode is None and any(
            dev_cfg.get(k) is False
            for k in ("notify_down", "notify_no_internet", "notify_wan_degraded", "notify_recovery")
        )
        if mode == "custom" or has_legacy_override:
            if event_code in ("router_down", "lb_down") and "notify_down" in dev_cfg:
                enabled = bool(dev_cfg["notify_down"])
            elif event_code == "no_internet" and "notify_no_internet" in dev_cfg:
                enabled = bool(dev_cfg["notify_no_internet"])
            elif event_code == "wan_degraded" and "notify_wan_degraded" in dev_cfg:
                enabled = bool(dev_cfg["notify_wan_degraded"])
            if "notify_recovery" in dev_cfg and dev_cfg["notify_recovery"] is not None:
                notify_recovery = bool(dev_cfg["notify_recovery"])
            if mode == "custom" and isinstance(dev_cfg.get("channels"), list):
                channels = _clean_channels(dev_cfg["channels"])

    external_channels = [c for c in channels if c in EXTERNAL_CHANNELS]
    in_app = CHANNEL_IN_APP in channels and (cfg is None or bool(getattr(cfg, "in_app_notifications_enabled", True)))
    return {
        "event_code": event_code,
        "enabled": enabled,
        "channels": channels,
        "external_channels": external_channels,
        "in_app": in_app,
        "notify_recovery": notify_recovery,
    }


def is_in_app_event_visible(
    cfg: SystemSettings | None,
    event_code: str,
    *,
    user: User | None = None,
    rule_channels: list[str] | None = None,
) -> bool:
    """Determina si un tipo de alerta debe mostrarse en la campana superior `ISPSETUP`."""
    if cfg is not None and not bool(getattr(cfg, "in_app_notifications_enabled", True)):
        return False

    entry = CATALOG_BY_CODE.get(event_code)
    stored = _stored_events_map(cfg).get(event_code)

    if rule_channels is not None:
        # Si viene de AlertRule: visible si incluye "ispsetup", o si es regla legacy sin preferencia guardada
        if CHANNEL_IN_APP not in rule_channels and stored is not None:
            return False
    elif stored is not None:
        if not bool(stored.get("enabled", True)):
            return False
        if CHANNEL_IN_APP not in _clean_channels(stored.get("channels", [])):
            return False
    elif entry is not None:
        if not entry.default_enabled and entry.kind != "rule":
            return False

    if user is not None:
        u_prefs = get_user_bell_preferences(user)
        if event_code in u_prefs.muted_events:
            return False
        if entry is not None and entry.category in u_prefs.muted_categories:
            return False

    return True


def get_user_bell_preferences(user: User) -> UserBellPreferences:
    raw = getattr(user, "notification_preferences", None)
    if isinstance(raw, dict):
        try:
            return UserBellPreferences.model_validate(raw)
        except Exception:
            pass
    return UserBellPreferences()


def update_user_bell_preferences(db: Session, user: User, payload: UserBellPreferences) -> UserBellPreferences:
    user.notification_preferences = payload.model_dump()
    db.commit()
    db.refresh(user)
    return get_user_bell_preferences(user)
