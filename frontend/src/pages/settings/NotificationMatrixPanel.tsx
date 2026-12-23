/**
 * NotificationMatrixPanel — Matriz unificada de Eventos × Canales en Ajustes ▸ Notificaciones.
 *
 * Permite activar o desactivar libremente cada tipo de notificación, elegir por dónde recibirla
 * (ISPSETUP en campana, Telegram, Correo, Webhook), ajustar umbrales/tiempos cuando aplique y
 * decidir si avisar también al recuperarse.
 */
import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Bell, CheckCircle2, Cpu, Database, Gauge, Loader2, Mail, Radio, RotateCcw, Save, Send,
  SlidersHorizontal, Webhook, Wifi,
} from 'lucide-react'
import {
  ALL_ALERT_CHANNELS,
  CHANNEL_LABELS,
  DIRECTION_LABELS,
  EVENT_CATEGORY_META,
  getNotificationPreferences,
  updateNotificationPreferences,
  type AlertChannel,
  type AlertDirection,
  type EventCategory,
  type NotificationEventPreference,
} from '@/services/alerts'
import { cn, saveButtonClass } from '@/lib/utils'
import { useDepsChanged } from '@/lib/useDepsChanged'

type StatusSetter = (msg: { type: 'success' | 'error'; text: string } | null) => void

const CATEGORY_ORDER: EventCategory[] = [
  'connectivity',
  'device_health',
  'traffic_rf',
  'system_backups',
  'isp_operations',
]

const CATEGORY_ICONS: Record<EventCategory, typeof Wifi> = {
  connectivity: Wifi,
  device_health: Cpu,
  traffic_rf: Gauge,
  system_backups: Database,
  isp_operations: Bell,
}

const CHANNEL_ICONS: Record<AlertChannel, typeof Bell> = {
  ispsetup: Bell,
  telegram: Send,
  email: Mail,
  webhook: Webhook,
}

const SEVERITY_BADGE: Record<string, { label: string; cls: string }> = {
  critical: { label: 'Crítica', cls: 'bg-red-500/15 text-red-400 border-red-500/30' },
  warning: { label: 'Advertencia', cls: 'bg-amber-500/15 text-amber-400 border-amber-500/30' },
  info: { label: 'Info', cls: 'bg-sky-500/15 text-sky-400 border-sky-500/30' },
}

function Switch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean
  onChange: (next: boolean) => void
  label: string
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors disabled:opacity-40 disabled:cursor-not-allowed',
        checked ? 'bg-brand-500' : 'bg-secondary',
      )}
    >
      <span
        className={cn(
          'pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition',
          checked ? 'translate-x-5' : 'translate-x-0',
        )}
      />
    </button>
  )
}

export function NotificationMatrixPanel({
  onJumpToChannel,
  onOpenAdvancedRules,
  setStatusMessage,
}: {
  onJumpToChannel: (channel: 'telegram' | 'smtp' | 'webhook') => void
  onOpenAdvancedRules: () => void
  setStatusMessage: StatusSetter
}) {
  const queryClient = useQueryClient()
  const { data, isLoading } = useQuery({
    queryKey: ['notification-preferences'],
    queryFn: getNotificationPreferences,
  })

  const [inAppEnabled, setInAppEnabled] = useState(true)
  const [draftEvents, setDraftEvents] = useState<NotificationEventPreference[]>([])

  const syncFromData = useDepsChanged([data])
  if (syncFromData && data) {
    setInAppEnabled(data.in_app_enabled)
    setDraftEvents(data.events.map((e) => ({ ...e, channels: [...e.channels] })))
  }

  const isDirty = useMemo(() => {
    if (!data) return false
    if (inAppEnabled !== data.in_app_enabled) return true
    return JSON.stringify(
      draftEvents.map((e) => ({
        c: e.code,
        en: e.enabled,
        ch: [...e.channels].sort(),
        rec: e.notify_recovery,
        th: e.threshold,
        dur: e.duration_minutes,
        dir: e.direction,
      })),
    ) !== JSON.stringify(
      data.events.map((e) => ({
        c: e.code,
        en: e.enabled,
        ch: [...e.channels].sort(),
        rec: e.notify_recovery,
        th: e.threshold,
        dur: e.duration_minutes,
        dir: e.direction,
      })),
    )
  }, [data, inAppEnabled, draftEvents])

  const saveMutation = useMutation({
    mutationFn: () =>
      updateNotificationPreferences({
        in_app_enabled: inAppEnabled,
        events: draftEvents.map((e) => ({
          code: e.code,
          enabled: e.enabled,
          channels: e.channels,
          notify_recovery: e.supports_recovery ? e.notify_recovery : undefined,
          threshold: e.supports_threshold ? e.threshold : undefined,
          duration_minutes: e.supports_duration ? e.duration_minutes : undefined,
          direction: e.supports_direction ? e.direction : undefined,
        })),
      }),
    onSuccess: (updated) => {
      queryClient.setQueryData(['notification-preferences'], updated)
      queryClient.invalidateQueries({ queryKey: ['alert-rules'] })
      queryClient.invalidateQueries({ queryKey: ['alert-channels'] })
      queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] })
      setStatusMessage({ type: 'success', text: 'Preferencias de alertas y canales guardadas.' })
    },
    onError: (err: unknown) => {
      const msg = (err as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail
      setStatusMessage({
        type: 'error',
        text: typeof msg === 'string' ? msg : 'No se pudieron guardar las preferencias.',
      })
    },
  })

  const updateRow = (code: string, patch: Partial<NotificationEventPreference>) => {
    setDraftEvents((prev) => prev.map((e) => (e.code === code ? { ...e, ...patch } : e)))
  }

  const toggleChannel = (row: NotificationEventPreference, ch: AlertChannel) => {
    if (row.only_in_app && ch !== 'ispsetup') return
    const exists = row.channels.includes(ch)
    const next = exists ? row.channels.filter((c) => c !== ch) : [...row.channels, ch]
    updateRow(row.code, { channels: next })
  }

  const defaultChannelsFor = (row: NotificationEventPreference, tgReady: boolean): AlertChannel[] => {
    if (row.only_in_app) return ['ispsetup']
    return tgReady ? ['ispsetup', 'telegram'] : ['ispsetup']
  }

  const toggleCategory = (category: EventCategory, enable: boolean) => {
    const tgReady = Boolean(data?.channels_ready.telegram)
    setDraftEvents((prev) =>
      prev.map((e) => {
        if (e.category !== category) return e
        const channels: AlertChannel[] =
          enable && e.channels.length === 0 ? defaultChannelsFor(e, tgReady) : e.channels
        return { ...e, enabled: enable, channels }
      }),
    )
  }

  if (isLoading || !data) {
    return (
      <div className="flex items-center justify-center h-48 text-muted-foreground gap-2">
        <Loader2 className="w-5 h-5 animate-spin text-brand-400" />
        <span className="text-sm">Cargando matriz de eventos y canales...</span>
      </div>
    )
  }

  const channelsReady: Record<AlertChannel, boolean> = {
    ...data.channels_ready,
    ispsetup: inAppEnabled,
  }

  return (
    <div className="space-y-6">
      {/* ── Resumen de estado de los 4 canales ── */}
      <div className="glass-card p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h3 className="text-base font-semibold text-foreground flex items-center gap-2">
              <Radio className="w-4.5 h-4.5 text-brand-400" />
              Canales disponibles para recibir notificaciones
            </h3>
            <p className="text-xs text-muted-foreground mt-1">
              Elige abajo qué eventos activar y por cuáles de estos medios deseas recibir cada aviso.
            </p>
          </div>

          <button
            type="button"
            onClick={() => saveMutation.mutate()}
            disabled={saveMutation.isPending}
            className={saveButtonClass(isDirty, saveMutation.isPending)}
          >
            {saveMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            Guardar preferencias
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
          {/* Canal 1: ISPSETUP (Campana interna) */}
          <div className="rounded-xl border border-border/60 bg-secondary/20 p-3.5 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className={cn('p-2 rounded-lg', inAppEnabled ? 'bg-brand-500/15 text-brand-400' : 'bg-secondary text-muted-foreground')}>
                <Bell className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <span className="block text-xs font-semibold text-foreground">ISPSETUP (Campana)</span>
                <span className={cn('block text-[11px]', inAppEnabled ? 'text-emerald-400' : 'text-muted-foreground')}>
                  {inAppEnabled ? 'Activa en plataforma' : 'Silenciada globalmente'}
                </span>
              </div>
            </div>
            <Switch
              checked={inAppEnabled}
              onChange={setInAppEnabled}
              label="Habilitar notificaciones en campana ISPSETUP"
            />
          </div>

          {/* Canales externos: Telegram, Correo, Webhook */}
          {([
            { id: 'telegram' as const, tab: 'telegram' as const, label: 'Telegram Bot' },
            { id: 'email' as const, tab: 'smtp' as const, label: 'Correo (SMTP)' },
            { id: 'webhook' as const, tab: 'webhook' as const, label: 'Webhook HTTP' },
          ]).map((ch) => {
            const Icon = CHANNEL_ICONS[ch.id]
            const ready = channelsReady[ch.id]
            return (
              <div
                key={ch.id}
                className="rounded-xl border border-border/60 bg-secondary/20 p-3.5 flex items-center justify-between gap-3"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className={cn('p-2 rounded-lg', ready ? 'bg-emerald-500/15 text-emerald-400' : 'bg-secondary text-muted-foreground')}>
                    <Icon className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <span className="block text-xs font-semibold text-foreground">{ch.label}</span>
                    <span className={cn('block text-[11px]', ready ? 'text-emerald-400' : 'text-amber-400')}>
                      {ready ? 'Listo para enviar' : 'Sin activar / configurar'}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onJumpToChannel(ch.tab)}
                  className="text-xs font-medium text-brand-400 hover:text-brand-300 hover:underline shrink-0"
                >
                  {ready ? 'Ajustar' : 'Configurar'}
                </button>
              </div>
            )
          })}
        </div>
      </div>

      {/* ── Categorías y filas de la Matriz ── */}
      {CATEGORY_ORDER.map((category) => {
        const rows = draftEvents.filter((e) => e.category === category)
        if (rows.length === 0) return null
        const meta = EVENT_CATEGORY_META[category]
        const CatIcon = CATEGORY_ICONS[category]
        const allActive = rows.every((r) => r.enabled)
        const hasRulesInCat = rows.some((r) => r.kind === 'rule')

        return (
          <section key={category} className="glass-card overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 border-b border-border/50 bg-secondary/15">
              <div className="flex items-start gap-3">
                <div className="p-2 rounded-lg bg-brand-500/10 text-brand-400 mt-0.5">
                  <CatIcon className="w-4 h-4" />
                </div>
                <div>
                  <h4 className="text-sm font-semibold text-foreground">{meta.label}</h4>
                  <p className="text-xs text-muted-foreground mt-0.5">{meta.description}</p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                {hasRulesInCat && (
                  <button
                    type="button"
                    onClick={onOpenAdvancedRules}
                    className="btn-secondary text-xs py-1.5 px-3"
                    title="Crear o editar excepciones para routers específicos"
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5" />
                    Excepciones por router
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => toggleCategory(category, !allActive)}
                  className="text-xs font-medium text-brand-400 hover:text-brand-300 px-2.5 py-1.5 rounded-lg hover:bg-secondary/60 transition-colors"
                >
                  {allActive ? 'Desactivar grupo' : 'Activar grupo'}
                </button>
              </div>
            </div>

            <div className="divide-y divide-border/40">
              {rows.map((row) => {
                const sev = SEVERITY_BADGE[row.severity] ?? SEVERITY_BADGE.info
                const visibleChannels: AlertChannel[] = row.only_in_app ? ['ispsetup'] : ALL_ALERT_CHANNELS

                return (
                  <div
                    key={row.code}
                    className={cn('p-4 sm:px-5 transition-colors', !row.enabled && 'opacity-60 bg-secondary/5')}
                  >
                    <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                      {/* Izquierda: Switch + Título + Severidad + Umbrales inline */}
                      <div className="flex items-start gap-3.5 min-w-0 flex-1">
                        <div className="pt-0.5">
                          <Switch
                            checked={row.enabled}
                            onChange={(val) => {
                              const nextChannels: AlertChannel[] =
                                val && row.channels.length === 0
                                  ? defaultChannelsFor(row, channelsReady.telegram)
                                  : row.channels
                              updateRow(row.code, { enabled: val, channels: nextChannels })
                            }}
                            label={`Activar ${row.label}`}
                          />
                        </div>

                        <div className="min-w-0 flex-1 space-y-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-semibold text-foreground">{row.label}</span>
                            <span className={cn('text-[10px] font-semibold px-2 py-0.5 rounded-full border', sev.cls)}>
                              {sev.label}
                            </span>
                            {row.custom_router_rules > 0 && (
                              <button
                                type="button"
                                onClick={onOpenAdvancedRules}
                                className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-brand-500/15 text-brand-300 border border-brand-500/30 hover:bg-brand-500/25"
                              >
                                +{row.custom_router_rules} por router
                              </button>
                            )}
                          </div>
                          <p className="text-xs text-muted-foreground">{row.description}</p>

                          {/* Controles inline de umbral / ventana / dirección / recuperación */}
                          {row.enabled && (row.supports_threshold || row.supports_duration || row.supports_direction || row.supports_recovery) && (
                            <div className="flex flex-wrap items-center gap-3 pt-1">
                              {row.supports_threshold && (
                                <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground bg-secondary/40 border border-border/60 rounded-lg px-2.5 py-1">
                                  <span>Umbral:</span>
                                  <input
                                    type="number"
                                    min={row.threshold_min ?? undefined}
                                    max={row.threshold_max ?? undefined}
                                    value={row.threshold ?? ''}
                                    onChange={(e) =>
                                      updateRow(row.code, {
                                        threshold: e.target.value === '' ? 0 : parseInt(e.target.value, 10),
                                      })
                                    }
                                    className="w-16 bg-transparent font-mono font-semibold text-foreground text-right focus:outline-none"
                                  />
                                  {row.unit && <span className="font-mono text-foreground/80">{row.unit}</span>}
                                </label>
                              )}

                              {row.supports_duration && (
                                <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground bg-secondary/40 border border-border/60 rounded-lg px-2.5 py-1">
                                  <span>Sostenido:</span>
                                  <input
                                    type="number"
                                    min={row.code === 'client_high_usage' || row.code === 'link_saturation' ? 1 : 0}
                                    max={1440}
                                    value={row.duration_minutes ?? 0}
                                    onChange={(e) =>
                                      updateRow(row.code, {
                                        duration_minutes: Math.max(0, parseInt(e.target.value, 10) || 0),
                                      })
                                    }
                                    className="w-14 bg-transparent font-mono font-semibold text-foreground text-right focus:outline-none"
                                  />
                                  <span className="font-mono text-foreground/80">min</span>
                                </label>
                              )}

                              {row.supports_direction && (
                                <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground bg-secondary/40 border border-border/60 rounded-lg px-2.5 py-1">
                                  <span>Sentido:</span>
                                  <select
                                    value={row.direction ?? 'down'}
                                    onChange={(e) => updateRow(row.code, { direction: e.target.value as AlertDirection })}
                                    className="bg-transparent font-semibold text-foreground focus:outline-none cursor-pointer"
                                  >
                                    {(['down', 'up', 'both'] as AlertDirection[]).map((d) => (
                                      <option key={d} value={d} className="bg-surface-50 text-foreground">
                                        {DIRECTION_LABELS[d]}
                                      </option>
                                    ))}
                                  </select>
                                </label>
                              )}

                              {row.supports_recovery && (
                                <button
                                  type="button"
                                  onClick={() => updateRow(row.code, { notify_recovery: !row.notify_recovery })}
                                  className={cn(
                                    'inline-flex items-center gap-1.5 text-xs rounded-lg px-2.5 py-1 border transition-colors',
                                    row.notify_recovery
                                      ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                                      : 'bg-secondary/30 border-border/60 text-muted-foreground hover:text-foreground',
                                  )}
                                  title="Enviar aviso también cuando el evento vuelva a la normalidad"
                                >
                                  <RotateCcw className="w-3 h-3" />
                                  <span>Recuperación: {row.notify_recovery ? 'Sí' : 'No'}</span>
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Derecha: Selección libre de canales (Dónde recibir) */}
                      <div className="flex flex-wrap items-center gap-1.5 lg:justify-end pl-14 lg:pl-0">
                        {visibleChannels.map((ch) => {
                          const ChIcon = CHANNEL_ICONS[ch]
                          const selected = row.channels.includes(ch)
                          const ready = channelsReady[ch]
                          return (
                            <button
                              key={ch}
                              type="button"
                              disabled={!row.enabled}
                              onClick={() => toggleChannel(row, ch)}
                              title={
                                !ready
                                  ? `${CHANNEL_LABELS[ch]} aún no está activo/configurado (se enviará en cuanto lo actives)`
                                  : `Recibir por ${CHANNEL_LABELS[ch]}`
                              }
                              className={cn(
                                'inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-all disabled:cursor-not-allowed',
                                selected && ready
                                  ? 'bg-brand-500/15 border-brand-500/40 text-brand-300 shadow-sm'
                                  : selected && !ready
                                    ? 'bg-amber-500/10 border-amber-500/35 text-amber-300'
                                    : 'bg-secondary/30 border-border/50 text-muted-foreground hover:text-foreground hover:border-border',
                              )}
                            >
                              <ChIcon className="w-3.5 h-3.5" />
                              <span>{CHANNEL_LABELS[ch]}</span>
                              {selected && ready && <CheckCircle2 className="w-3 h-3 text-emerald-400" />}
                            </button>
                          )
                        })}
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          </section>
        )
      })}

      {/* Barra flotante inferior si hay cambios sin guardar */}
      {isDirty && (
        <div className="sticky bottom-4 z-20 glass-card border-brand-500/40 bg-surface-50/95 p-4 flex flex-wrap items-center justify-between gap-3 shadow-2xl">
          <span className="text-xs text-foreground font-medium">
            Tienes cambios sin guardar en tus preferencias de eventos y canales.
          </span>
          <button
            type="button"
            onClick={() => saveMutation.mutate()}
            disabled={saveMutation.isPending}
            className={saveButtonClass(true, saveMutation.isPending)}
          >
            {saveMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            Guardar preferencias
          </button>
        </div>
      )}
    </div>
  )
}
