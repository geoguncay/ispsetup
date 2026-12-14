/**
 * Panel compartido de Alertas y Verificación de salida a Internet por equipo (Router o Balanceador).
 * Vive en el modal "Ajustes" de cada equipo para personalizar eventos a notificar y chequeo de Internet
 * sin tocar las reglas ni los scripts de RouterOS.
 */
import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Bell, Check, Globe, Loader2, Save } from 'lucide-react'
import api from '@/services/api'

export interface DeviceAlertConfig {
  notify_down: boolean
  notify_no_internet: boolean
  notify_wan_degraded: boolean
  notify_recovery: boolean
  internet_check_enabled: boolean
  internet_check_targets: string[]
  internet_check_interval_seconds: number
}

const DEFAULT_DEVICE_ALERT_CONFIG: DeviceAlertConfig = {
  notify_down: true,
  notify_no_internet: true,
  notify_wan_degraded: true,
  notify_recovery: true,
  internet_check_enabled: true,
  internet_check_targets: ['1.1.1.1', '8.8.8.8'],
  internet_check_interval_seconds: 60,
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

function mergeConfig(stored?: Partial<DeviceAlertConfig> | null): DeviceAlertConfig {
  return {
    notify_down: stored?.notify_down ?? DEFAULT_DEVICE_ALERT_CONFIG.notify_down,
    notify_no_internet: stored?.notify_no_internet ?? DEFAULT_DEVICE_ALERT_CONFIG.notify_no_internet,
    notify_wan_degraded: stored?.notify_wan_degraded ?? DEFAULT_DEVICE_ALERT_CONFIG.notify_wan_degraded,
    notify_recovery: stored?.notify_recovery ?? DEFAULT_DEVICE_ALERT_CONFIG.notify_recovery,
    internet_check_enabled: stored?.internet_check_enabled ?? DEFAULT_DEVICE_ALERT_CONFIG.internet_check_enabled,
    internet_check_targets: stored?.internet_check_targets?.length
      ? stored.internet_check_targets
      : DEFAULT_DEVICE_ALERT_CONFIG.internet_check_targets,
    internet_check_interval_seconds: stored?.internet_check_interval_seconds ?? DEFAULT_DEVICE_ALERT_CONFIG.internet_check_interval_seconds,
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
    notifyDown !== savedCfg.notify_down ||
    notifyNoInternet !== savedCfg.notify_no_internet ||
    notifyWanDegraded !== savedCfg.notify_wan_degraded ||
    notifyRecovery !== savedCfg.notify_recovery ||
    internetCheckEnabled !== savedCfg.internet_check_enabled ||
    effectiveTargets.join(',') !== savedCfg.internet_check_targets.join(',') ||
    parsedInterval !== savedCfg.internet_check_interval_seconds

  const saveMutation = useMutation({
    mutationFn: async () => {
      await api.put(`${basePath}/network-identity`, {
        alert_notifications: alertsEnabled,
        alert_config: {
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
      {/* Tarjeta 1: Eventos a notificar por Telegram */}
      <div className="glass-card p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-border/40 pb-3">
          <div>
            <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
              <Bell className="h-4 w-4 text-brand-400" />
              Eventos a notificar (Telegram)
            </h3>
            <p className="text-xs text-muted-foreground mt-1">
              Personaliza qué alertas enviará este {kindNoun} a través del bot configurado en <strong>Ajustes ▸ Notificaciones</strong>.
            </p>
          </div>
          {isAdmin && (
            <button
              type="button"
              role="switch"
              aria-checked={alertsEnabled}
              aria-label={`Habilitar alertas por Telegram para este ${kindNoun}`}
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
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <SwitchRow
            label={isLb ? 'Balanceador sin conexión' : 'Router sin conexión'}
            description={
              isLb
                ? 'Alerta cuando pasa a fuera de línea o túnel caído, con el impacto consolidado de routers y clientes.'
                : 'Alerta cuando el router pasa a fuera de línea o túnel caído (se suprime si cayó su equipo padre).'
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
              label="WAN degradada"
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
