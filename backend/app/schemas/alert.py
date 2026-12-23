"""Esquemas Pydantic v2 de alertas: reglas, historial, seguimiento, canales, resumen y respaldos."""
import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field, field_validator, model_validator

from app.models.alert import CHANNELS, RULE_TYPES

RuleType = Literal[
    "client_high_usage", "link_saturation",
    "ap_down", "ap_low_signal", "ap_low_ccq", "ap_stations_drop",
    "device_cpu", "device_memory", "device_temperature", "device_disk",
    "backup_system", "backup_router",
]
Direction = Literal["down", "up", "both"]
Channel = Literal["ispsetup", "telegram", "email", "webhook"]
ExternalChannel = Literal["telegram", "email", "webhook"]

assert set(RuleType.__args__) == set(RULE_TYPES)
assert set(Channel.__args__) == set(CHANNELS)

# (mínimo, máximo) del umbral por tipo, en su unidad.
THRESHOLD_RANGES: dict[str, tuple[int, int]] = {
    "client_high_usage": (10, 200),
    "link_saturation": (10, 200),
    "ap_down": (0, 0),
    "ap_low_signal": (-100, -30),
    "ap_low_ccq": (1, 100),
    "ap_stations_drop": (10, 100),
    "device_cpu": (10, 100),
    "device_memory": (10, 100),
    "device_temperature": (30, 120),
    "device_disk": (10, 100),
    "backup_system": (1, 720),
    "backup_router": (1, 720),
}
_NEEDS_WINDOW = {"client_high_usage", "link_saturation"}


class AlertRuleBase(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    rule_type: RuleType
    threshold: int = 90
    duration_minutes: int = Field(default=5, ge=0, le=1440)
    direction: Direction = "down"
    router_id: uuid.UUID | None = None
    channels: list[Channel] = Field(default_factory=list)
    notify_recovery: bool = True
    enabled: bool = True

    @field_validator("channels")
    @classmethod
    def _unique_channels(cls, v: list[str]) -> list[str]:
        return list(dict.fromkeys(v))

    @model_validator(mode="after")
    def _check_ranges(self):
        lo, hi = THRESHOLD_RANGES[self.rule_type]
        if self.rule_type == "ap_down":
            self.threshold = 0
        elif not lo <= self.threshold <= hi:
            raise ValueError(f"El umbral para este tipo debe estar entre {lo} y {hi}")
        if self.rule_type in _NEEDS_WINDOW and self.duration_minutes < 1:
            raise ValueError("Las reglas de tráfico necesitan al menos 1 minuto sostenido")
        return self


class AlertRuleCreate(AlertRuleBase):
    pass


class AlertRuleUpdate(AlertRuleBase):
    pass


class AlertRuleRead(AlertRuleBase):
    model_config = {"from_attributes": True}

    id: uuid.UUID
    router_name: str | None = None
    active_events: int = 0
    created_at: datetime
    updated_at: datetime

    @field_validator("channels", mode="before")
    @classmethod
    def _none_channels(cls, v):
        return v or []

    @model_validator(mode="after")
    def _check_ranges(self):  # lo guardado no se revalida al leer
        return self


class AlertNoteRead(BaseModel):
    model_config = {"from_attributes": True}

    id: uuid.UUID
    user_name: str
    text: str
    created_at: datetime


class AlertNoteCreate(BaseModel):
    text: str = Field(min_length=1, max_length=2000)


class AlertReviewPayload(BaseModel):
    # "reviewed": cierra la revisión (requiere comentario); "in_progress": reabre.
    status: Literal["reviewed", "in_progress"] = "reviewed"
    note: str | None = Field(default=None, max_length=2000)

    @model_validator(mode="after")
    def _note_required(self):
        if self.status == "reviewed" and not (self.note or "").strip():
            raise ValueError("Indica qué se hizo para cerrar la revisión")
        return self


class AlertEventRead(BaseModel):
    model_config = {"from_attributes": True}

    id: uuid.UUID
    rule_id: uuid.UUID | None
    alert_type: str
    severity: str
    entity_type: str
    entity_id: str
    entity_name: str
    title: str
    message: str | None
    details: dict | None
    timeline: list[dict] | None = None
    notified: bool
    started_at: datetime
    last_seen_at: datetime
    resolved_at: datetime | None
    acknowledged_at: datetime | None
    acknowledged_by: str | None
    review_status: str
    reviewed_at: datetime | None
    reviewed_by: str | None
    review_note: str | None
    notes_count: int = 0
    # Para el usuario que consulta: hay un cambio posterior a su última lectura.
    unread: bool = False


class AlertEventDetail(AlertEventRead):
    notes: list[AlertNoteRead] = Field(default_factory=list)


class AlertEventPage(BaseModel):
    items: list[AlertEventRead]
    total: int
    page: int
    page_size: int


class AlertFeedPage(BaseModel):
    """Feed unificado de notificaciones (campana y centro), ya filtrado por lo visible para el usuario."""
    items: list[AlertEventRead]
    total: int
    page: int
    page_size: int
    unread_count: int


class AlertSummary(BaseModel):
    active: int
    critical: int
    warning: int
    unacknowledged: int
    pending_review: int = 0
    offline: int = 0
    degraded: int = 0
    recovered_24h: int = 0


class AlertChannelsRead(BaseModel):
    in_app_enabled: bool = True
    telegram_ready: bool
    alert_email_enabled: bool
    alert_email_recipients: str | None
    smtp_configured: bool
    webhook_enabled: bool
    webhook_url: str | None
    webhook_secret_set: bool


class AlertChannelsUpdate(BaseModel):
    in_app_enabled: bool | None = None
    alert_email_enabled: bool | None = None
    alert_email_recipients: str | None = Field(default=None, max_length=500)
    webhook_enabled: bool | None = None
    webhook_url: str | None = Field(default=None, max_length=500)
    # "" borra el secreto; ausente lo mantiene.
    webhook_secret: str | None = Field(default=None, max_length=200)

    @field_validator("webhook_url")
    @classmethod
    def _valid_url(cls, v: str | None) -> str | None:
        v = (v or "").strip() or None
        if v and not v.lower().startswith(("http://", "https://")):
            raise ValueError("La URL debe empezar por http:// o https://")
        return v


class AlertChannelTest(BaseModel):
    channel: Channel


class AlertChannelTestResult(BaseModel):
    success: bool
    message: str
    error: str | None = None


class DigestSettings(BaseModel):
    digest_enabled: bool = False
    digest_frequency: Literal["daily", "weekly"] = "daily"
    digest_hour: int = Field(default=8, ge=0, le=23)
    digest_weekday: int = Field(default=0, ge=0, le=6)
    digest_channels: list[Channel] = Field(default_factory=list)


class DigestSettingsRead(DigestSettings):
    digest_last_sent_at: datetime | None = None


class BackupSettings(BaseModel):
    backup_auto_enabled: bool = False
    router_backup_enabled: bool = False
    backup_hour: int = Field(default=3, ge=0, le=23)
    backup_retention: int = Field(default=14, ge=1, le=365)


class BackupRunRead(BaseModel):
    model_config = {"from_attributes": True}

    id: uuid.UUID
    kind: str
    target_id: str
    target_name: str
    status: str
    trigger: str
    filename: str | None
    size_bytes: int | None
    changed: bool | None
    error: str | None
    created_at: datetime


class BackupRunPage(BaseModel):
    items: list[BackupRunRead]
    total: int
    page: int
    page_size: int


EventCategory = Literal[
    "connectivity",
    "device_health",
    "traffic_rf",
    "system_backups",
    "isp_operations",
]


class NotificationEventPreference(BaseModel):
    code: str
    category: EventCategory
    label: str
    description: str
    kind: Literal["connectivity", "rule", "operation"]
    severity: Literal["critical", "warning", "info"]
    enabled: bool = True
    channels: list[Channel] = Field(default_factory=list)
    only_in_app: bool = False
    supports_recovery: bool = False
    notify_recovery: bool = True
    supports_threshold: bool = False
    threshold: int | None = None
    threshold_min: int | None = None
    threshold_max: int | None = None
    unit: str | None = None
    supports_duration: bool = False
    duration_minutes: int | None = None
    supports_direction: bool = False
    direction: Direction | None = None
    custom_router_rules: int = 0


class NotificationEventUpdateItem(BaseModel):
    code: str
    enabled: bool
    channels: list[Channel] = Field(default_factory=list)
    notify_recovery: bool | None = None
    threshold: int | None = None
    duration_minutes: int | None = Field(default=None, ge=0, le=1440)
    direction: Direction | None = None

    @field_validator("channels")
    @classmethod
    def _unique_channels(cls, v: list[str]) -> list[str]:
        return list(dict.fromkeys(v))


class NotificationPreferencesRead(BaseModel):
    in_app_enabled: bool = True
    channels_ready: dict[str, bool] = Field(default_factory=dict)
    events: list[NotificationEventPreference] = Field(default_factory=list)


class NotificationPreferencesUpdate(BaseModel):
    in_app_enabled: bool | None = None
    events: list[NotificationEventUpdateItem] = Field(default_factory=list)


class UserBellPreferences(BaseModel):
    muted_categories: list[EventCategory] = Field(default_factory=list)
    muted_events: list[str] = Field(default_factory=list)

    @field_validator("muted_categories", "muted_events")
    @classmethod
    def _unique_items(cls, v: list[str]) -> list[str]:
        return list(dict.fromkeys(v))


class AlertTimelineBucket(BaseModel):
    start: datetime
    end: datetime
    total: int
    critical: int
    warning: int
    info: int


class AlertTimeline(BaseModel):
    start: datetime
    end: datetime
    buckets: list[AlertTimelineBucket]
