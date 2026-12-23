/**
 * Cliente tipado de Alertas (/alerts/*): historial de eventos, reglas de umbral y canales.
 */
import api from '@/services/api'

export type AlertSeverity = 'critical' | 'warning' | 'info'
export type AlertChannel = 'ispsetup' | 'telegram' | 'email' | 'webhook'
export type ExternalAlertChannel = 'telegram' | 'email' | 'webhook'
export const ALL_ALERT_CHANNELS: AlertChannel[] = ['ispsetup', 'telegram', 'email', 'webhook']
export const EXTERNAL_ALERT_CHANNELS: ExternalAlertChannel[] = ['telegram', 'email', 'webhook']
export type AlertRuleType =
  | 'client_high_usage' | 'link_saturation'
  | 'ap_down' | 'ap_low_signal' | 'ap_low_ccq' | 'ap_stations_drop'
  | 'device_cpu' | 'device_memory' | 'device_temperature' | 'device_disk'
  | 'backup_system' | 'backup_router'
export type ReviewStatus = 'pending' | 'in_progress' | 'reviewed'

export interface TimelineEntry {
  at: string
  label: string
  severity?: string
}

export interface AlertNote {
  id: string
  user_name: string
  text: string
  created_at: string
}
export type AlertDirection = 'down' | 'up' | 'both'
export type AlertState = 'active' | 'resolved' | 'all'
export type OperationalAlertState = 'offline' | 'degraded' | 'recovered' | ''

export interface AlertEvent {
  id: string
  rule_id: string | null
  alert_type: string
  severity: AlertSeverity
  entity_type: 'Router' | 'LoadBalancer' | 'AccessPoint' | 'Client' | 'System' | string
  entity_id: string
  entity_name: string
  title: string
  message: string | null
  details: Record<string, unknown> | null
  timeline: TimelineEntry[] | null
  notified: boolean
  started_at: string
  last_seen_at: string
  resolved_at: string | null
  acknowledged_at: string | null
  acknowledged_by: string | null
  review_status: ReviewStatus
  reviewed_at: string | null
  reviewed_by: string | null
  review_note: string | null
  notes_count: number
  /** Hay un cambio posterior a la última vez que el usuario abrió sus notificaciones. */
  unread?: boolean
}

export interface AlertFeedPage {
  items: AlertEvent[]
  total: number
  page: number
  page_size: number
  unread_count: number
}

export interface AlertEventDetail extends AlertEvent {
  notes: AlertNote[]
}

export interface AlertEventPage {
  items: AlertEvent[]
  total: number
  page: number
  page_size: number
}

export interface AlertSummary {
  active: number
  critical: number
  warning: number
  unacknowledged: number
  pending_review: number
  offline: number
  degraded: number
  recovered_24h: number
}

export interface AlertRuleWrite {
  name: string
  rule_type: AlertRuleType
  threshold: number
  duration_minutes: number
  direction: AlertDirection
  router_id: string | null
  channels: AlertChannel[]
  notify_recovery: boolean
  enabled: boolean
}

export interface AlertRule extends AlertRuleWrite {
  id: string
  router_name: string | null
  active_events: number
  created_at: string
  updated_at: string
}

export interface AlertChannelsRead {
  in_app_enabled: boolean
  telegram_ready: boolean
  alert_email_enabled: boolean
  alert_email_recipients: string | null
  smtp_configured: boolean
  webhook_enabled: boolean
  webhook_url: string | null
  webhook_secret_set: boolean
}

export interface AlertChannelsWrite {
  in_app_enabled?: boolean
  alert_email_enabled?: boolean
  alert_email_recipients?: string | null
  webhook_enabled?: boolean
  webhook_url?: string | null
  /** Ausente: conserva el secreto; '' lo borra. */
  webhook_secret?: string
}

export interface AlertChannelTestResult {
  success: boolean
  message: string
  error?: string | null
}

export interface AlertEventFilters {
  state: AlertState
  operational_state?: OperationalAlertState
  alert_type?: string
  severity?: string
  entity_type?: string
  entity_id?: string
  review_status?: ReviewStatus
  search?: string
  /** Solo eventos que empezaron dentro de este rango (ISO). */
  started_from?: string
  started_to?: string
  page: number
  page_size: number
}

export async function listAlertEvents(filters: AlertEventFilters): Promise<AlertEventPage> {
  const params = Object.fromEntries(Object.entries(filters).filter(([, v]) => v !== '' && v != null))
  const { data } = await api.get('/alerts/events', { params })
  return data
}

export interface AlertTimelineBucket {
  start: string
  end: string
  total: number
  critical: number
  warning: number
  info: number
}

export interface AlertTimeline {
  start: string
  end: string
  buckets: AlertTimelineBucket[]
}

/** Eventos por intervalo de tiempo y severidad, para la línea de tiempo de Notificaciones. */
export async function getAlertTimeline(hours = 24, buckets = 48): Promise<AlertTimeline> {
  const { data } = await api.get('/alerts/timeline', { params: { hours, buckets } })
  return data
}

/** Feed de la campana y del centro: lo visible para el usuario y su contador de no leídos. */
export async function getAlertFeed(pageSize = 8): Promise<AlertFeedPage> {
  const { data } = await api.get('/alerts/feed', { params: { page_size: pageSize } })
  return data
}

/** Marca todo como leído (al abrir la campana o el centro de notificaciones). */
export async function markAlertFeedRead(): Promise<AlertFeedPage> {
  const { data } = await api.post('/alerts/feed/read')
  return data
}

export async function getAlertSummary(): Promise<AlertSummary> {
  const { data } = await api.get('/alerts/summary')
  return data
}

export async function getAlertEvent(id: string): Promise<AlertEventDetail> {
  const { data } = await api.get(`/alerts/events/${id}`)
  return data
}

/** "Tomar" la alerta: el usuario se hace cargo (revisión en curso). */
export async function acknowledgeAlert(id: string): Promise<AlertEventDetail> {
  const { data } = await api.post(`/alerts/events/${id}/acknowledge`)
  return data
}

export async function addAlertNote(id: string, text: string): Promise<AlertEventDetail> {
  const { data } = await api.post(`/alerts/events/${id}/notes`, { text })
  return data
}

export async function reviewAlert(id: string, status: 'reviewed' | 'in_progress', note?: string): Promise<AlertEventDetail> {
  const { data } = await api.post(`/alerts/events/${id}/review`, { status, note })
  return data
}

export async function createRecommendedRules(): Promise<AlertRule[]> {
  const { data } = await api.post('/alerts/rules/recommended')
  return data
}

export interface DigestSettings {
  digest_enabled: boolean
  digest_frequency: 'daily' | 'weekly'
  digest_hour: number
  digest_weekday: number
  digest_channels: AlertChannel[]
  digest_last_sent_at?: string | null
}

export async function getDigestSettings(): Promise<DigestSettings> {
  const { data } = await api.get('/alerts/digest')
  return data
}

export async function updateDigestSettings(payload: DigestSettings): Promise<DigestSettings> {
  const { data } = await api.put('/alerts/digest', payload)
  return data
}

export async function sendDigestNow(): Promise<AlertChannelTestResult> {
  const { data } = await api.post('/alerts/digest/test')
  return data
}

// ── Respaldos ────────────────────────────────────────────────────────────────
export interface BackupSettings {
  backup_auto_enabled: boolean
  router_backup_enabled: boolean
  backup_hour: number
  backup_retention: number
}

export interface BackupRun {
  id: string
  kind: 'system' | 'router'
  target_id: string
  target_name: string
  status: 'ok' | 'error'
  trigger: 'auto' | 'manual'
  filename: string | null
  size_bytes: number | null
  changed: boolean | null
  error: string | null
  created_at: string
}

export interface BackupRunPage {
  items: BackupRun[]
  total: number
  page: number
  page_size: number
}

export async function getBackupSettings(): Promise<BackupSettings> {
  const { data } = await api.get('/backups/settings')
  return data
}

export async function updateBackupSettings(payload: BackupSettings): Promise<BackupSettings> {
  const { data } = await api.put('/backups/settings', payload)
  return data
}

export async function listBackupRuns(params: { kind?: string; target_id?: string; page?: number; page_size?: number }): Promise<BackupRunPage> {
  const { data } = await api.get('/backups/runs', { params })
  return data
}

export async function runRouterBackup(routerId: string): Promise<BackupRun> {
  const { data } = await api.post(`/backups/routers/${routerId}`, null, { timeout: 130_000 })
  return data
}

export async function downloadBackupRun(run: BackupRun): Promise<void> {
  const res = await api.get(`/backups/runs/${run.id}/download`, { responseType: 'blob' })
  const disposition = String(res.headers['content-disposition'] ?? '')
  const match = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition)
  const name = match ? decodeURIComponent(match[1]) : (run.filename?.split('/').pop() ?? 'respaldo')
  const url = URL.createObjectURL(res.data as Blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  URL.revokeObjectURL(url)
}

export async function listAlertRules(): Promise<AlertRule[]> {
  const { data } = await api.get('/alerts/rules')
  return data
}

export async function createAlertRule(payload: AlertRuleWrite): Promise<AlertRule> {
  const { data } = await api.post('/alerts/rules', payload)
  return data
}

export async function updateAlertRule(id: string, payload: AlertRuleWrite): Promise<AlertRule> {
  const { data } = await api.put(`/alerts/rules/${id}`, payload)
  return data
}

export async function deleteAlertRule(id: string): Promise<void> {
  await api.delete(`/alerts/rules/${id}`)
}

export async function getAlertChannels(): Promise<AlertChannelsRead> {
  const { data } = await api.get('/alerts/channels')
  return data
}

export async function updateAlertChannels(payload: AlertChannelsWrite): Promise<AlertChannelsRead> {
  const { data } = await api.put('/alerts/channels', payload)
  return data
}

export async function testAlertChannel(channel: AlertChannel): Promise<AlertChannelTestResult> {
  const { data } = await api.post('/alerts/channels/test', { channel })
  return data
}

export const ALERT_TYPE_LABELS: Record<string, string> = {
  router_down: 'Router caído',
  lb_down: 'Balanceador caído',
  no_internet: 'Sin Internet',
  wan_degraded: 'WAN caída',
  wan_failover: 'Por WAN de respaldo',
  client_high_usage: 'Consumo alto de cliente',
  link_saturation: 'Enlace saturado',
  ap_down: 'AP caído',
  ap_low_signal: 'Señal baja en AP',
  ap_low_ccq: 'CCQ bajo en AP',
  ap_stations_drop: 'Caída de estaciones',
  device_cpu: 'CPU alta',
  device_memory: 'Memoria alta',
  device_temperature: 'Temperatura alta',
  device_disk: 'Disco casi lleno',
  backup_system: 'Respaldo del sistema',
  backup_router: 'Respaldo de router',
}

export const REVIEW_LABELS: Record<ReviewStatus, string> = {
  pending: 'Pendiente',
  in_progress: 'En revisión',
  reviewed: 'Revisada',
}

export const CHANNEL_LABELS: Record<AlertChannel, string> = {
  ispsetup: 'ISPSETUP',
  telegram: 'Telegram',
  email: 'Correo',
  webhook: 'Webhook',
}

export const DIRECTION_LABELS: Record<AlertDirection, string> = {
  down: 'Bajada',
  up: 'Subida',
  both: 'Bajada o subida',
}

// ── Matriz Unificada de Eventos y Preferencias ───────────────────────────────
export type EventCategory =
  | 'connectivity'
  | 'device_health'
  | 'traffic_rf'
  | 'system_backups'
  | 'isp_operations'

export const EVENT_CATEGORY_META: Record<EventCategory, { label: string; description: string }> = {
  connectivity: {
    label: 'Conectividad e Internet',
    description: 'Caídas de routers, balanceadores, puntos de acceso, pérdida de salida a Internet y failover WAN.',
  },
  device_health: {
    label: 'Salud y Recursos de Equipos',
    description: 'Uso elevado de CPU, memoria RAM, almacenamiento y temperatura interna en routers.',
  },
  traffic_rf: {
    label: 'Tráfico, Clientes y Radiofrecuencia',
    description: 'Saturación de enlaces, consumo alto sostenido de clientes y degradación RF en puntos de acceso.',
  },
  system_backups: {
    label: 'Sistema y Respaldos',
    description: 'Avisos cuando falla o se atrasa el respaldo automático de la base de datos o de los routers.',
  },
  isp_operations: {
    label: 'Operación, Facturación e Inventario',
    description: 'Avisos administrativos mostrados en la campana interna de ISPSETUP.',
  },
}

export interface NotificationEventPreference {
  code: string
  category: EventCategory
  label: string
  description: string
  kind: 'connectivity' | 'rule' | 'operation'
  severity: AlertSeverity
  enabled: boolean
  channels: AlertChannel[]
  only_in_app: boolean
  supports_recovery: boolean
  notify_recovery: boolean
  supports_threshold: boolean
  threshold: number | null
  threshold_min: number | null
  threshold_max: number | null
  unit: string | null
  supports_duration: boolean
  duration_minutes: number | null
  supports_direction: boolean
  direction: AlertDirection | null
  custom_router_rules: number
}

export interface NotificationEventUpdateItem {
  code: string
  enabled: boolean
  channels: AlertChannel[]
  notify_recovery?: boolean | null
  threshold?: number | null
  duration_minutes?: number | null
  direction?: AlertDirection | null
}

export interface NotificationPreferencesRead {
  in_app_enabled: boolean
  channels_ready: Record<AlertChannel, boolean>
  events: NotificationEventPreference[]
}

export interface NotificationPreferencesUpdate {
  in_app_enabled?: boolean
  events: NotificationEventUpdateItem[]
}

export interface UserBellPreferences {
  muted_categories: EventCategory[]
  muted_events: string[]
}

export async function getNotificationPreferences(): Promise<NotificationPreferencesRead> {
  const { data } = await api.get('/alerts/preferences')
  return data
}

export async function updateNotificationPreferences(
  payload: NotificationPreferencesUpdate,
): Promise<NotificationPreferencesRead> {
  const { data } = await api.put('/alerts/preferences', payload)
  return data
}

export async function getMyBellPreferences(): Promise<UserBellPreferences> {
  const { data } = await api.get('/alerts/my-preferences')
  return data
}

export async function updateMyBellPreferences(payload: UserBellPreferences): Promise<UserBellPreferences> {
  const { data } = await api.put('/alerts/my-preferences', payload)
  return data
}
