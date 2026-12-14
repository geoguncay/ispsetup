/**
 * Cliente tipado para los endpoints de Ajustes de Sistema (/settings/system/*).
 */
import api from '@/services/api'

export interface LocalizationSettings {
  loc_timezone: string
  loc_locale: string
  loc_currency_code: string
  loc_currency_symbol: string
  loc_date_format: string
  loc_time_format: string
}

export interface FiscalSettings {
  fiscal_tax_rate: number
  fiscal_tax_name: string
  fiscal_invoice_prefix: string
  fiscal_invoice_next_number: number
  /** "included": el precio ya trae el IVA. "excluded": el precio es la base, hay que sumarlo. */
}

export interface SmtpSettingsRead {
  smtp_host: string | null
  smtp_port: number | null
  smtp_user: string | null
  smtp_password_set: boolean
  smtp_from_email: string | null
  smtp_from_name: string | null
  smtp_use_tls: boolean
}

export interface SecuritySettings {
  sec_password_min_length: number
  sec_password_expiration_days: number
  sec_default_session_timeout_minutes: number
  sec_max_login_attempts: number
  sec_lockout_duration_minutes: number
  sec_ip_whitelist: string[]
}

export interface MaintenanceSettings {
  maint_audit_log_retention_days: number
  maint_maintenance_mode: boolean
  maint_maintenance_message: string | null
}

export interface IntegrationSettingsRead {
  pg_api_key: string | null
  pg_api_secret_set: boolean
}

export interface NmsSettingsRead {
  ispsetup_server_ip: string | null
}

export interface SnmpSettingsRead {
  snmp_enabled: boolean
  snmp_community_set: boolean
  snmp_port: number
  snmp_timeout_seconds: number
  snmp_interval_minutes: number
}

export interface DeviceModulesSettings {
  devices_aps_enabled: boolean
  devices_load_balancers_enabled: boolean
}

export interface SnmpSettingsWrite {
  snmp_enabled?: boolean
  /** Ausente: se conserva la guardada; '' la borra. */
  snmp_community?: string
  snmp_port?: number
  snmp_timeout_seconds?: number
  snmp_interval_minutes?: number
}

/** Lectura SNMP de un equipo (misma forma que la del worker cpe_snmp). */
export interface SnmpReading {
  ip?: string
  reachable: boolean
  error: string | null
  vendor: 'ubiquiti' | 'mikrotik' | 'generic' | null
  sys_descr: string | null
  sys_name: string | null
  uptime_seconds: number | null
  signal_dbm: number | null
  noise_dbm: number | null
  ccq: number | null
  tx_rate_mbps: number | null
  rx_rate_mbps: number | null
  quality: number | null
  capacity: number | null
  frequency_mhz: number | null
  ssid: string | null
  ap_mac: string | null
  /** Con qué versión respondió (solo en la prueba). */
  snmp_version?: 'v2c' | 'v1' | null
}

export interface BillingSettings {
  billing_generation_time: string
  billing_default_payment_day: number
  billing_default_grace_days: number
  billing_generation_mode: 'fixed_day' | 'cutoff_date' | 'billing_start'
  billing_due_mode: 'fixed_term' | 'cutoff_date'
  billing_due_time: 'start_of_day' | 'end_of_day'
}

export interface SuspensionSettings {
  suspension_automatic: boolean
  suspension_hour: number
  suspension_delay_days: number
  suspension_allow_deferral: boolean
  suspension_reasons: string[]
}

export interface PaymentMethodItem {
  value: string
  label: string
  isSystem?: boolean
}

export interface CatalogSettings {
  payment_methods: PaymentMethodItem[]
  cutoff_dates: number[]
}

export interface SystemSettingsRead {
  localization: LocalizationSettings
  fiscal: FiscalSettings
  notifications: SmtpSettingsRead
  security: SecuritySettings
  maintenance: MaintenanceSettings
  integrations: IntegrationSettingsRead
  ispsetup: NmsSettingsRead
  snmp: SnmpSettingsRead
  devices: DeviceModulesSettings
  billing: BillingSettings
  suspension: SuspensionSettings
  catalogs: CatalogSettings
  updated_at: string
}

export interface BackupResult {
  filename: string
  size_bytes: number
  created_at: string
}

export async function getSystemSettings(): Promise<SystemSettingsRead> {
  const { data } = await api.get('/settings/system')
  return data
}

/** Configuración de localización accesible para cualquier usuario autenticado (no requiere rol admin). */
export async function getLocalizationSettings(): Promise<LocalizationSettings> {
  const { data } = await api.get('/settings/localization')
  return data
}

export interface BillingDueDateSettings {
  billing_due_mode: 'fixed_term' | 'cutoff_date'
  billing_due_time: 'start_of_day' | 'end_of_day'
  billing_default_grace_days: number
}

/** Reglas de vencimiento de facturas, accesibles para cualquier usuario autenticado (usado por el simulador de facturación). */
export async function getBillingDueDateSettings(): Promise<BillingDueDateSettings> {
  const { data } = await api.get('/settings/billing-due-date')
  return data
}

/** Catálogos (métodos de pago, fechas de corte), accesibles para cualquier usuario autenticado (usado por el formulario de cliente). */
export async function getCatalogSettings(): Promise<CatalogSettings> {
  const { data } = await api.get('/settings/catalogs')
  return data
}

export async function updateLocalization(payload: Partial<LocalizationSettings>) {
  const { data } = await api.put('/settings/system/localization', payload)
  return data as LocalizationSettings
}

/** Tasa de impuesto fiscal global, accesible para cualquier usuario autenticado (usado por el formulario de Planes para calcular el precio total). */
export async function getFiscalSettings(): Promise<FiscalSettings> {
  const { data } = await api.get('/settings/fiscal')
  return data
}

export async function updateFiscal(payload: Partial<FiscalSettings>) {
  const { data } = await api.put('/settings/system/fiscal', payload)
  return data as FiscalSettings
}

export interface SmtpSettingsWrite {
  smtp_host?: string | null
  smtp_port?: number | null
  smtp_user?: string | null
  smtp_password?: string | null
  smtp_from_email?: string | null
  smtp_from_name?: string | null
  smtp_use_tls?: boolean
}

export async function updateNotifications(payload: SmtpSettingsWrite) {
  const { data } = await api.put('/settings/system/notifications', payload)
  return data as SmtpSettingsRead
}

export async function updateSecurity(payload: Partial<SecuritySettings>) {
  const { data } = await api.put('/settings/system/security', payload)
  return data as SecuritySettings
}

export async function updateMaintenance(payload: Partial<MaintenanceSettings>) {
  const { data } = await api.put('/settings/system/maintenance', payload)
  return data as MaintenanceSettings
}

export interface IntegrationSettingsWrite {
  pg_api_key?: string | null
  pg_api_secret?: string | null
}

export async function updateIntegrations(payload: IntegrationSettingsWrite) {
  const { data } = await api.put('/settings/system/integrations', payload)
  return data as IntegrationSettingsRead
}

export async function updateNms(payload: Partial<NmsSettingsRead>) {
  const { data } = await api.put('/settings/system/ispsetup', payload)
  return data as NmsSettingsRead
}

export async function updateSnmp(payload: SnmpSettingsWrite) {
  const { data } = await api.put('/settings/system/snmp', payload)
  return data as SnmpSettingsRead
}

/** Módulos opcionales en Dispositivos (accesible para cualquier usuario autenticado). */
export async function getDeviceModulesSettings(): Promise<DeviceModulesSettings> {
  const { data } = await api.get('/settings/devices')
  return data
}

export async function updateDeviceModulesSettings(payload: Partial<DeviceModulesSettings>): Promise<DeviceModulesSettings> {
  const { data } = await api.put('/settings/system/devices', payload)
  return data
}

export async function testSnmpDevice(payload: { ip: string; community?: string }) {
  const { data } = await api.post('/settings/system/snmp/test', payload)
  return data as SnmpReading
}

export async function updateBilling(payload: Partial<BillingSettings>) {
  const { data } = await api.put('/settings/system/billing', payload)
  return data as BillingSettings
}

export async function updateSuspension(payload: Partial<SuspensionSettings>) {
  const { data } = await api.put('/settings/system/suspension', payload)
  return data as SuspensionSettings
}

export async function updateCatalogs(payload: Partial<CatalogSettings>) {
  const { data } = await api.put('/settings/system/catalogs', payload)
  return data as CatalogSettings
}

export async function runManualBackup(): Promise<BackupResult> {
  const { data } = await api.post('/settings/system/backup')
  return data
}

export interface TelegramSettingsRead {
  tg_enabled: boolean
  tg_bot_token_set: boolean
  tg_chat_id: string | null
  tg_thread_id: number | null
  tg_notify_router_down: boolean
  tg_notify_lb_down: boolean
  tg_notify_no_internet: boolean
  tg_notify_wan_degraded: boolean
  tg_notify_recovery: boolean
  internet_check_enabled: boolean
  internet_check_targets: string[]
  internet_check_interval_seconds: number
}

export interface TelegramSettingsWrite {
  tg_enabled?: boolean
  /** Ausente: conserva el token actual; '' lo borra. */
  tg_bot_token?: string
  tg_chat_id?: string | null
  tg_thread_id?: number | null
  tg_notify_router_down?: boolean
  tg_notify_lb_down?: boolean
  tg_notify_no_internet?: boolean
  tg_notify_wan_degraded?: boolean
  tg_notify_recovery?: boolean
  internet_check_enabled?: boolean
  internet_check_targets?: string[]
  internet_check_interval_seconds?: number
}

export interface TelegramTestResult {
  success: boolean
  message: string
  error?: string | null
}

export async function getTelegramSettings(): Promise<TelegramSettingsRead> {
  const { data } = await api.get('/settings/telegram')
  return data
}

export async function updateTelegramSettings(payload: TelegramSettingsWrite): Promise<TelegramSettingsRead> {
  const { data } = await api.put('/settings/telegram', payload)
  return data
}

export async function testTelegramSettings(payload: {
  tg_bot_token?: string
  tg_chat_id?: string
  tg_thread_id?: number | null
}): Promise<TelegramTestResult> {
  const { data } = await api.post('/settings/telegram/test', payload)
  return data
}
