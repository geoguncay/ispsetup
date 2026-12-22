/**
 * Panel compartido de Alertas y Verificación de salida a Internet por equipo (Router o Balanceador).
 *
 * Permite heredar la política global de Ajustes ▸ Notificaciones ("inherit", por defecto) o
 * personalizar eventos y canales específicamente para este equipo ("custom").
 */
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Bell, Check, CheckCircle2, Globe, Loader2, Mail, Save, Send, SlidersHorizontal, Webhook } from 'lucide-react'
import api from '@/services/api'
import { ALL_ALERT_CHANNELS, CHANNEL_LABELS, type AlertChannel } from '@/services/alerts'
import { cn } from '@/lib/utils'

export interface DeviceAlertConfig {
  mode?: 'inherit' | 'custom'
  channels?: AlertChannel[] | null
  notify_down: boolean
  notify_no_internet: boolean
  notify_wan_degraded: boolean
  notify_recovery: boolean
  internet_check_enabled: boolean
  internet_check_targets: string[]
  internet_check_interval_seconds: number
}

const DEFAULT_DEVICE_ALERT_CONFIG: Required<Omit<DeviceAlertConfig, 'channels'>> & { channels: AlertChannel[] } = {
  mode: 'inherit',
  channels: ['ispsetup', 'telegram'],
  notify_down: true,
  notify_no_internet: true,
  notify_wan_degraded: true,
  notify_recovery: true,
  internet_check_enabled: true,
  internet_check_targets: ['1.1.1.1', '8.8.8.8'],
  internet_check_interval_seconds: 60,
}

const CHANNEL_ICONS: Record<AlertChannel, typeof Bell> = {
  ispsetup: Bell,
  telegram: Send,
  email: Mail,
  webhook: Webhook,
}

export interface AlertConfigurableDevice {
  id: string
  name: string
  alert_notifications?: boolean
  alert_config?: Partial<DeviceAlertConfig> | null
}

function SwitchRow({
  label,
  description,
  checked,
  disabled,
  onChange,
}: {
  label: string
  description: string
  checked: boolean
  disabled?: boolean
  onChange: (next: boolean) => void
}) {
  return (
    <div className={`flex items-start justify-between gap-4 rounded-lg border border-border/40 bg-secondary/15 p-3 ${disabled ? 'opacity-50' : ''}`}>
      <div className="min-w-0">
        <span className="block text-sm font-medium text-foreground">{label}</span>
        <span className="text-xs text-muted-foreground">{description}</span>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`relative mt-0.5 inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors focus:outline-none disabled:cursor-not-allowed ${
          checked ? 'bg-brand-500' : 'bg-secondary'
        }`}
      >
        <span
          className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${
            checked ? 'translate-x-5' : 'translate-x-0'
          }`}
        />
      </button>
    </div>
  )
}

function mergeConfig(stored?: Partial<DeviceAlertConfig> | null) {
  const hasLegacyOverride =
    stored?.mode == null &&
    (stored?.notify_down === false ||
      stored?.notify_no_internet === false ||
      stored?.notify_wan_degraded === false ||
      stored?.notify_recovery === false)

  return {
    mode: stored?.mode ?? (hasLegacyOverride ? 'custom' : DEFAULT_DEVICE_ALERT_CONFIG.mode),
    channels: (stored?.channels?.length ? stored.channels : DEFAULT_DEVICE_ALERT_CONFIG.channels) as AlertChannel[],
    notify_down: stored?.notify_down ?? DEFAULT_DEVICE_ALERT_CONFIG.notify_down,
    notify_no_internet: stored?.notify_no_internet ?? DEFAULT_DEVICE_ALERT_CONFIG.notify_no_internet,
    notify_wan_degraded: stored?.notify_wan_degraded ?? DEFAULT_DEVICE_ALERT_CONFIG.notify_wan_degraded,
    notify_recovery: stored?.notify_recovery ?? DEFAULT_DEVICE_ALERT_CONFIG.notify_recovery,
    internet_check_enabled: stored?.internet_check_enabled ?? DEFAULT_DEVICE_ALERT_CONFIG.internet_check_enabled,
    internet_check_targets: stored?.internet_check_targets?.length
      ? stored.internet_check_targets
      : DEFAULT_DEVICE_ALERT_CONFIG.internet_check_targets,
    internet_check_interval_seconds:
      stored?.internet_check_interval_seconds ?? DEFAULT_DEVICE_ALERT_CONFIG.internet_check_interval_seconds,
  }
}

export function DeviceAlertsPanel({
  kind,
  device,
  isAdmin,
}: {
  kind: 'router' | 'load_balancer'
  device: AlertConfigurableDevice
  isAdmin: boolean
}) {
  const queryClient = useQueryClient()
  const basePath = kind === 'router' ? `/routers/${device.id}` : `/load-balancers/${device.id}`
  const isLb = kind === 'load_balancer'
  const kindNoun = isLb ? 'balanceador' : 'router'

  const savedEnabled = device.alert_notifications ?? true
  const savedCfg = mergeConfig(device.alert_config)

  const [alertsEnabled, setAlertsEnabled] = useState<boolean>(savedEnabled)
  const [mode, setMode] = useState<'inherit' | 'custom'>(savedCfg.mode)
  const [channels, setChannels] = useState<AlertChannel[]>(savedCfg.channels)
  const [notifyDown, setNotifyDown] = useState<boolean>(savedCfg.notify_down)
  const [notifyNoInternet, setNotifyNoInternet] = useState<boolean>(savedCfg.notify_no_internet)
  const [notifyWanDegraded, setNotifyWanDegraded] = useState<boolean>(savedCfg.notify_wan_degraded)
  const [notifyRecovery, setNotifyRecovery] = useState<boolean>(savedCfg.notify_recovery)
  const [internetCheckEnabled, setInternetCheckEnabled] = useState<boolean>(savedCfg.internet_check_enabled)
  const [targetsText, setTargetsText] = useState<string>(savedCfg.internet_check_targets.join(', '))
  const [intervalText, setIntervalText] = useState<string>(String(savedCfg.internet_check_interval_seconds))
  const [savedFeedback, setSavedFeedback] = useState(false)

  const parsedTargets = targetsText.split(',').map((s) => s.trim()).filter(Boolean)
  const effectiveTargets = parsedTargets.length ? parsedTargets : ['1.1.1.1', '8.8.8.8']
  const parsedInterval = Math.min(600, Math.max(30, parseInt(intervalText, 10) || 60))

  const isDirty =
    alertsEnabled !== savedEnabled ||
    mode !== savedCfg.mode ||
    [...channels].sort().join(',') !== [...savedCfg.channels].sort().join(',') ||
    notifyDown !== savedCfg.notify_down ||
    notifyNoInternet !== savedCfg.notify_no_internet ||
    notifyWanDegraded !== savedCfg.notify_wan_degraded ||
    notifyRecovery !== savedCfg.notify_recovery ||
    internetCheckEnabled !== savedCfg.internet_check_enabled ||
    effectiveTargets.join(',') !== savedCfg.internet_check_targets.join(',') ||
    parsedInterval !== savedCfg.internet_check_interval_seconds

  const toggleChannel = (ch: AlertChannel) => {
    setChannels((prev) => (prev.includes(ch) ? prev.filter((c) => c !== ch) : [...prev, ch]))
  }

  const saveMutation = useMutation({
    mutationFn: async () => {
      await api.put(`${basePath}/network-identity`, {
        alert_notifications: alertsEnabled,
        alert_config: {
          mode,
          channels: mode === 'custom' ? channels : null,
          notify_down: notifyDown,
          notify_no_internet: notifyNoInternet,
          notify_wan_degraded: notifyWanDegraded,
          notify_recovery: notifyRecovery,
          internet_check_enabled: internetCheckEnabled,
          internet_check_targets: effectiveTargets,
          internet_check_interval_seconds: parsedInterval,
        },
      })
    },
    onSuccess: () => {
      setSavedFeedback(true)
      setTimeout(() => setSavedFeedback(false), 2500)
      if (kind === 'router') {
        queryClient.invalidateQueries({ queryKey: ['router', device.id] })
        queryClient.invalidateQueries({ queryKey: ['routers'] })
      } else {
        queryClient.invalidateQueries({ queryKey: ['load-balancer', device.id] })
        queryClient.invalidateQueries({ queryKey: ['load-balancers'] })
      }
    },
  })

  const errorDetail = (saveMutation.error as { response?: { data?: { detail?: string } } } | null)?.response?.data?.detail

  return (
    <div className="space-y-4">
      {/* Tarjeta 1: Política de notificaciones del equipo */}
      <div className="glass-card p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-border/40 pb-3">
          <div>
            <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
              <Bell className="h-4 w-4 text-brand-400" />
              Notificaciones de conectividad de este {kindNoun}
            </h3>
            <p className="text-xs text-muted-foreground mt-1">
              Elige si este equipo sigue la matriz global de{' '}
              <Link to="/settings?tab=notifications_alerts" className="text-brand-400 hover:underline font-medium">
                Ajustes ▸ Notificaciones
              </Link>{' '}
              o si usa una configuración propia.
            </p>
          </div>
          {isAdmin && (
            <div className="flex items-center gap-2">
              <span className="text-xs text-muted-foreground">
                {alertsEnabled ? 'Notificaciones activas' : 'Equipo silenciado'}
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={alertsEnabled}
                aria-label={`Habilitar notificaciones externas para este ${kindNoun}`}
                onClick={() => { setAlertsEnabled((v) => !v); saveMutation.reset() }}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors focus:outline-none ${
                  alertsEnabled ? 'bg-brand-500' : 'bg-secondary'
                }`}
              >
                <span
                  className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${
                    alertsEnabled ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>
          )}
        </div>

        {/* Selector Heredar Global vs Personalizar */}
        <div className={cn('grid grid-cols-1 sm:grid-cols-2 gap-2.5', !alertsEnabled && 'opacity-50 pointer-events-none')}>
          <button
            type="button"
            disabled={!isAdmin}
            onClick={() => { setMode('inherit'); saveMutation.reset() }}
            className={cn(
              'rounded-xl border p-3.5 text-left transition-all',
              mode === 'inherit'
                ? 'border-brand-500/60 bg-brand-500/10 text-foreground'
                : 'border-border/50 bg-secondary/15 text-muted-foreground hover:text-foreground',
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold">Usar política global</span>
              {mode === 'inherit' && <CheckCircle2 className="w-4 h-4 text-brand-400" />}
            </div>
            <p className="text-[11px] text-muted-foreground mt-1">
              Hereda automáticamente los eventos y canales definidos en Ajustes ▸ Notificaciones.
            </p>
          </button>

          <button
            type="button"
            disabled={!isAdmin}
            onClick={() => { setMode('custom'); saveMutation.reset() }}
            className={cn(
              'rounded-xl border p-3.5 text-left transition-all',
              mode === 'custom'
                ? 'border-brand-500/60 bg-brand-500/10 text-foreground'
                : 'border-border/50 bg-secondary/15 text-muted-foreground hover:text-foreground',
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold flex items-center gap-1.5">
                <SlidersHorizontal className="w-3.5 h-3.5" />
                Personalizar en este {kindNoun}
              </span>
              {mode === 'custom' && <CheckCircle2 className="w-4 h-4 text-brand-400" />}
            </div>
            <p className="text-[11px] text-muted-foreground mt-1">
              Elige canales y tipos de eventos exclusivos para este equipo.
            </p>
          </button>
        </div>

        {mode === 'custom' && (
          <div className={cn('space-y-4 pt-2 animate-fade-in', !alertsEnabled && 'opacity-50 pointer-events-none')}>
            <div className="space-y-1.5">
              <span className="block text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                Dónde recibir avisos de este {kindNoun}
              </span>
              <div className="flex flex-wrap gap-2">
                {ALL_ALERT_CHANNELS.map((ch) => {
                  const ChIcon = CHANNEL_ICONS[ch]
                  const selected = channels.includes(ch)
                  return (
                    <button
                      key={ch}
                      type="button"
                      disabled={!isAdmin}
                      onClick={() => { toggleChannel(ch); saveMutation.reset() }}
                      className={cn(
                        'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors',
                        selected
                          ? 'bg-brand-500/15 border-brand-500/50 text-brand-300'
                          : 'bg-secondary/30 border-border/50 text-muted-foreground hover:text-foreground',
                      )}
                    >
                      <ChIcon className="w-3.5 h-3.5" />
                      {CHANNEL_LABELS[ch]}
                      {selected && <CheckCircle2 className="w-3 h-3 text-emerald-400" />}
                    </button>
                  )
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <SwitchRow
                label={isLb ? 'Balanceador sin conexión' : 'Router sin conexión'}
                description={
                  isLb
                    ? 'Alerta cuando pasa a fuera de línea o túnel caído, con el impacto consolidado.'
                    : 'Alerta cuando pasa a fuera de línea o túnel caído (se suprime si cayó su equipo padre).'
                }
                checked={notifyDown}
                disabled={!isAdmin || !alertsEnabled}
                onChange={(v) => { setNotifyDown(v); saveMutation.reset() }}
              />
              <SwitchRow
                label="Sin salida a Internet"
                description="Alerta cuando la API responde pero el equipo no tiene salida externa a Internet."
                checked={notifyNoInternet}
                disabled={!isAdmin || !alertsEnabled}
                onChange={(v) => { setNotifyNoInternet(v); saveMutation.reset() }}
              />
              {isLb && (
                <SwitchRow
                  label="WAN degradada / respaldo"
                  description="Cuando una o más WAN pierden Internet pero el tráfico sigue saliendo por las demás."
                  checked={notifyWanDegraded}
                  disabled={!isAdmin || !alertsEnabled}
                  onChange={(v) => { setNotifyWanDegraded(v); saveMutation.reset() }}
                />
              )}
              <SwitchRow
                label="Aviso de recuperación"
                description="Notifica cuando este equipo vuelve en línea indicando la duración exacta del corte."
                checked={notifyRecovery}
                disabled={!isAdmin || !alertsEnabled}
                onChange={(v) => { setNotifyRecovery(v); saveMutation.reset() }}
              />
            </div>
          </div>
        )}
      </div>

      {/* Tarjeta 2: Verificación de salida a Internet */}
      <div className="glass-card p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-border/40 pb-3">
          <div>
            <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
              <Globe className="h-4 w-4 text-brand-400" />
              Verificación de salida a Internet
            </h3>
            <p className="text-xs text-muted-foreground mt-1">
              {isLb
                ? 'Si el balanceador usa reglas /tool/netwatch de ISPSETUP se leen directamente; si no, se usa ping redundante con 2 fallos seguidos.'
                : 'Comprueba la salida externa desde RouterOS (leyendo Netwatch o con ping redundante y confirmación tras 2 fallos seguidos).'}
            </p>
          </div>
          {isAdmin && (
            <button
              type="button"
              role="switch"
              aria-checked={internetCheckEnabled}
              aria-label="Activar verificación de salida a Internet"
              onClick={() => { setInternetCheckEnabled((v) => !v); saveMutation.reset() }}
              className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors focus:outline-none ${
                internetCheckEnabled ? 'bg-brand-500' : 'bg-secondary'
              }`}
            >
              <span
                className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${
                  internetCheckEnabled ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
          )}
        </div>

        {internetCheckEnabled && (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="space-y-1.5 sm:col-span-2">
              <label className="text-xs font-medium text-foreground block">
                Destinos de comprobación (redundantes)
              </label>
              <input
                type="text"
                disabled={!isAdmin}
                value={targetsText}
                onChange={(e) => { setTargetsText(e.target.value); saveMutation.reset() }}
                placeholder="1.1.1.1, 8.8.8.8"
                className="input-field font-mono text-xs"
              />
              <span className="text-[11px] text-muted-foreground block">
                Separados por coma. Solo se prueba el segundo destino si falla el primero.
              </span>
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground block">
                Intervalo (segundos)
              </label>
              <input
                type="number"
                min={30}
                max={600}
                disabled={!isAdmin}
                value={intervalText}
                onChange={(e) => { setIntervalText(e.target.value); saveMutation.reset() }}
                className="input-field font-mono text-xs"
              />
              <span className="text-[11px] text-muted-foreground block">Mín. 30 s · Máx. 600 s</span>
            </div>
          </div>
        )}

        {errorDetail && <p className="text-xs text-destructive">{errorDetail}</p>}

        {isAdmin && (
          <div className="flex justify-end pt-3 border-t border-border/40">
            <button
              type="button"
              onClick={() => saveMutation.mutate()}
              disabled={saveMutation.isPending || !isDirty}
              className="btn-primary px-4 py-2 text-xs"
            >
              {saveMutation.isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : savedFeedback ? (
                <Check className="h-3.5 w-3.5" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              {savedFeedback ? 'Guardado' : 'Guardar alertas'}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
