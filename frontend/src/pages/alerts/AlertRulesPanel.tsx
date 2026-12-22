/**
 * Reglas de alerta por umbral: tráfico (clientes y enlaces), APs (caída, señal, CCQ, estaciones),
 * salud de routers (CPU, memoria, temperatura, disco) y respaldos (BD y configuración de routers).
 * Se evalúan cada minuto; una regla sin canales solo registra el historial.
 */
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Activity, Archive, Cpu, Database, Edit2, Gauge, HardDrive, Loader2, MemoryStick, PlusCircle, Radio, RadioTower,
  Signal, Sparkles, Thermometer, Trash2, Users, Wifi, X, type LucideIcon,
} from 'lucide-react'
import api from '@/services/api'
import {
  CHANNEL_LABELS,
  DIRECTION_LABELS,
  createAlertRule,
  createRecommendedRules,
  deleteAlertRule,
  getAlertChannels,
  listAlertRules,
  updateAlertRule,
  type AlertChannel,
  type AlertRule,
  type AlertRuleType,
  type AlertRuleWrite,
} from '@/services/alerts'
import { cn } from '@/lib/utils'

interface RouterOption {
  id: string
  name: string
  bandwidth_down?: number | null
  bandwidth_up?: number | null
}

interface RuleTypeInfo {
  label: string
  group: 'Tráfico' | 'APs' | 'Routers' | 'Respaldos'
  icon: LucideIcon
  help: string
  /** Texto del umbral en la tarjeta, p. ej. "≥ 90 % de su plan". */
  criteria: (t: number) => string
  unit?: string
  min?: number
  max?: number
  threshold: number
  duration: number
  /** false: sin campo "sostenido" (se evalúa al instante). */
  hasDuration?: boolean
  hasDirection?: boolean
  hasRouter?: boolean
}

const RULE_TYPE_INFO: Record<AlertRuleType, RuleTypeInfo> = {
  client_high_usage: {
    label: 'Consumo alto de cliente', group: 'Tráfico', icon: Users, unit: '%', min: 10, max: 200, threshold: 90, duration: 10,
    help: 'Avisa cuando un cliente usa un % de la velocidad de su plan de forma sostenida.',
    criteria: (t) => `≥ ${t} % de su plan`, hasDirection: true, hasRouter: true,
  },
  link_saturation: {
    label: 'Saturación de enlace', group: 'Tráfico', icon: Gauge, unit: '%', min: 10, max: 200, threshold: 85, duration: 5,
    help: 'Suma el tráfico de los clientes del router y lo compara con su capacidad (Ancho de banda del router). Los routers sin capacidad configurada no se evalúan.',
    criteria: (t) => `≥ ${t} % de la capacidad`, hasDirection: true, hasRouter: true,
  },
  ap_down: {
    label: 'AP caído', group: 'APs', icon: RadioTower, threshold: 0, duration: 5,
    help: 'Avisa cuando un AP monitoreado por SNMP deja de responder durante el tiempo indicado, y cuando vuelve.',
    criteria: () => 'Sin respuesta SNMP', hasRouter: true,
  },
  ap_low_signal: {
    label: 'Señal baja en AP', group: 'APs', icon: Signal, unit: 'dBm', min: -100, max: -30, threshold: -75, duration: 15,
    help: 'Promedio de la señal del AP en la ventana. Se cierra con 3 dB de margen para evitar alertas intermitentes.',
    criteria: (t) => `Señal ≤ ${t} dBm`, hasRouter: true,
  },
  ap_low_ccq: {
    label: 'CCQ bajo en AP', group: 'APs', icon: Wifi, unit: '%', min: 1, max: 100, threshold: 60, duration: 15,
    help: 'Promedio del CCQ (calidad de transmisión) del AP en la ventana.',
    criteria: (t) => `CCQ ≤ ${t} %`, hasRouter: true,
  },
  ap_stations_drop: {
    label: 'Caída de estaciones', group: 'APs', icon: Radio, unit: '%', min: 10, max: 100, threshold: 50, duration: 15,
    help: 'Compara las estaciones conectadas ahora con el máximo de la ventana (mínimo 3 estaciones de base y 2 perdidas).',
    criteria: (t) => `Pierde ≥ ${t} % de sus estaciones`, hasRouter: true,
  },
  device_cpu: {
    label: 'CPU alta', group: 'Routers', icon: Cpu, unit: '%', min: 10, max: 100, threshold: 90, duration: 10,
    help: 'Promedio del uso de CPU del router en la ventana.',
    criteria: (t) => `CPU ≥ ${t} %`, hasRouter: true,
  },
  device_memory: {
    label: 'Memoria alta', group: 'Routers', icon: MemoryStick, unit: '%', min: 10, max: 100, threshold: 90, duration: 10,
    help: 'Promedio de memoria usada del router en la ventana.',
    criteria: (t) => `Memoria ≥ ${t} %`, hasRouter: true,
  },
  device_temperature: {
    label: 'Temperatura alta', group: 'Routers', icon: Thermometer, unit: '°C', min: 30, max: 120, threshold: 75, duration: 10,
    help: 'Promedio de temperatura reportada por el router (los modelos sin sensor no se evalúan).',
    criteria: (t) => `Temperatura ≥ ${t} °C`, hasRouter: true,
  },
  device_disk: {
    label: 'Disco casi lleno', group: 'Routers', icon: HardDrive, unit: '%', min: 10, max: 100, threshold: 90, duration: 0,
    help: 'Almacenamiento usado del router.',
    criteria: (t) => `Disco ≥ ${t} %`, hasRouter: true, hasDuration: false,
  },
  backup_system: {
    label: 'Respaldo del sistema', group: 'Respaldos', icon: Database, unit: 'h', min: 1, max: 720, threshold: 26, duration: 0,
    help: 'Avisa si el último respaldo de la base de datos falló o si no hay uno correcto en las últimas horas indicadas.',
    criteria: (t) => `Sin respaldo correcto en ${t} h o último fallido`, hasDuration: false,
  },
  backup_router: {
    label: 'Respaldo de routers', group: 'Respaldos', icon: Archive, unit: 'h', min: 1, max: 720, threshold: 26, duration: 0,
    help: 'Avisa por router si el último respaldo de su configuración falló o es más antiguo que las horas indicadas.',
    criteria: (t) => `Sin respaldo correcto en ${t} h o último fallido`, hasRouter: true, hasDuration: false,
  },
}

const GROUPS: RuleTypeInfo['group'][] = ['Tráfico', 'APs', 'Routers', 'Respaldos']

const EMPTY: AlertRuleWrite = {
  name: '',
  rule_type: 'client_high_usage',
  threshold: 90,
  duration_minutes: 10,
  direction: 'down',
  router_id: null,
  channels: ['ispsetup', 'telegram'],
  notify_recovery: true,
  enabled: true,
}

function ruleCriteria(rule: AlertRule): string {
  const info = RULE_TYPE_INFO[rule.rule_type]
  if (!info) return rule.rule_type
  let text = info.criteria(rule.threshold)
  if (info.hasDirection) text += ` (${DIRECTION_LABELS[rule.direction].toLowerCase()})`
  if (info.hasDuration !== false) text += rule.duration_minutes ? ` durante ${rule.duration_minutes} min` : ' (al instante)'
  return text
}

function errorDetail(err: unknown, fallback: string): string {
  const detail = (err as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail
  if (typeof detail === 'string') return detail
  if (Array.isArray(detail) && detail[0]?.msg) return String(detail[0].msg)
  return fallback
}

function RuleFormModal({
  initial, routers, onClose,
}: { initial: AlertRule | null; routers: RouterOption[]; onClose: () => void }) {
  const queryClient = useQueryClient()
  const [form, setForm] = useState<AlertRuleWrite>(() => (initial ? {
    name: initial.name,
    rule_type: initial.rule_type,
    threshold: initial.threshold,
    duration_minutes: initial.duration_minutes,
    direction: initial.direction,
    router_id: initial.router_id,
    channels: initial.channels,
    notify_recovery: initial.notify_recovery,
    enabled: initial.enabled,
  } : EMPTY))
  const [error, setError] = useState<string | null>(null)
  const { data: channelStatus } = useQuery({ queryKey: ['alert-channels'], queryFn: getAlertChannels })

  const set = <K extends keyof AlertRuleWrite>(key: K, value: AlertRuleWrite[K]) =>
    setForm((f) => ({ ...f, [key]: value }))

  const pickType = (t: AlertRuleType) => {
    const def = RULE_TYPE_INFO[t]
    setForm((f) => ({
      ...f,
      rule_type: t,
      threshold: def.threshold,
      duration_minutes: def.duration,
      router_id: def.hasRouter ? f.router_id : null,
    }))
  }

  const toggleChannel = (c: AlertChannel) =>
    set('channels', form.channels.includes(c) ? form.channels.filter((x) => x !== c) : [...form.channels, c])

  const channelReady: Record<AlertChannel, boolean> = {
    ispsetup: channelStatus?.in_app_enabled ?? true,
    telegram: !!channelStatus?.telegram_ready,
    email: !!(channelStatus?.alert_email_enabled && channelStatus?.smtp_configured && channelStatus?.alert_email_recipients),
    webhook: !!(channelStatus?.webhook_enabled && channelStatus?.webhook_url),
  }

  const saveMutation = useMutation({
    mutationFn: () => (initial ? updateAlertRule(initial.id, form) : createAlertRule(form)),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['alert-rules'] })
      queryClient.invalidateQueries({ queryKey: ['notification-preferences'] })
      onClose()
    },
    onError: (err) => setError(errorDetail(err, 'No se pudo guardar la regla.')),
  })

  const selectedRouter = routers.find((r) => r.id === form.router_id)
  const info = RULE_TYPE_INFO[form.rule_type]

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm overflow-y-auto py-10">
      <div className="glass-card w-full max-w-xl mx-4 animate-fade-in my-auto">
        <div className="flex items-center justify-between p-5 border-b border-border">
          <h2 className="text-lg font-semibold text-foreground">{initial ? `Editar: ${initial.name}` : 'Nueva regla de alerta'}</h2>
          <button onClick={onClose} className="text-muted-foreground hover:text-foreground transition-colors"><X className="w-5 h-5" /></button>
        </div>

        <form
          onSubmit={(e) => { e.preventDefault(); setError(null); saveMutation.mutate() }}
          className="p-5 space-y-5"
        >
          {error && (
            <div className="bg-destructive/10 border border-destructive/30 rounded-lg p-3 text-xs text-destructive">{error}</div>
          )}

          {initial ? (
            <div className="flex items-center gap-2 text-sm text-foreground">
              <info.icon className="w-4 h-4 text-brand-400" /> {info.label}
            </div>
          ) : (
            <div className="space-y-3">
              {GROUPS.map((g) => (
                <div key={g}>
                  <p className="text-[11px] uppercase tracking-wider text-muted-foreground mb-1.5">{g}</p>
                  <div className="grid grid-cols-2 gap-2">
                    {(Object.keys(RULE_TYPE_INFO) as AlertRuleType[]).filter((t) => RULE_TYPE_INFO[t].group === g).map((t) => {
                      const Icon = RULE_TYPE_INFO[t].icon
                      return (
                        <button
                          key={t}
                          type="button"
                          onClick={() => pickType(t)}
                          className={cn(
                            'flex items-center gap-2 rounded-lg border px-3 py-2 text-xs text-left transition-colors',
                            form.rule_type === t
                              ? 'border-brand-500/60 bg-brand-500/10 text-foreground'
                              : 'border-border/60 text-muted-foreground hover:text-foreground',
                          )}
                        >
                          <Icon className="w-4 h-4 shrink-0" /> {RULE_TYPE_INFO[t].label}
                        </button>
                      )
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
          <p className="text-xs text-muted-foreground -mt-2">{info.help}</p>

          <div>
            <label className="block text-xs font-medium text-foreground mb-1.5">Nombre *</label>
            <input
              required minLength={2} maxLength={120}
              value={form.name}
              onChange={(e) => set('name', e.target.value)}
              placeholder={info.label}
              className="input-field"
            />
          </div>

          <div className="grid grid-cols-3 gap-3">
            {info.unit && (
              <div>
                <label className="block text-xs font-medium text-foreground mb-1.5">Umbral ({info.unit})</label>
                <input
                  type="number" min={info.min} max={info.max} required
                  value={form.threshold}
                  onChange={(e) => set('threshold', Number(e.target.value))}
                  className="input-field font-mono"
                />
              </div>
            )}
            {info.hasDuration !== false && (
              <div>
                <label className="block text-xs font-medium text-foreground mb-1.5">
                  {form.rule_type === 'ap_down' ? 'Caído al menos (min)' : 'Sostenido (min)'}
                </label>
                <input
                  type="number" min={info.hasDirection ? 1 : 0} max={1440} required
                  value={form.duration_minutes}
                  onChange={(e) => set('duration_minutes', Number(e.target.value))}
                  className="input-field font-mono"
                />
              </div>
            )}
            {info.hasDirection && (
              <div>
                <label className="block text-xs font-medium text-foreground mb-1.5">Dirección</label>
                <select value={form.direction} onChange={(e) => set('direction', e.target.value as AlertRuleWrite['direction'])} className="input-field">
                  {Object.entries(DIRECTION_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </div>
            )}
          </div>

          {info.hasRouter && (
          <div>
            <label className="block text-xs font-medium text-foreground mb-1.5">
              {info.group === 'APs' ? 'APs del router' : 'Router'}
            </label>
            <select value={form.router_id ?? ''} onChange={(e) => set('router_id', e.target.value || null)} className="input-field">
              <option value="">Todos los routers</option>
              {routers.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
            {form.rule_type === 'link_saturation' && selectedRouter && !(selectedRouter.bandwidth_down || selectedRouter.bandwidth_up) && (
              <p className="text-xs text-amber-400 mt-1">Este router no tiene capacidad configurada: la regla no podrá evaluarlo.</p>
            )}
          </div>
          )}

          <div>
            <label className="block text-xs font-medium text-foreground mb-1.5">Notificar por</label>
            <div className="flex flex-wrap gap-2">
              {(Object.keys(CHANNEL_LABELS) as AlertChannel[]).map((c) => (
                <label
                  key={c}
                  className={cn(
                    'flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs cursor-pointer select-none',
                    form.channels.includes(c) ? 'border-brand-500/60 bg-brand-500/10 text-foreground' : 'border-border/60 text-muted-foreground',
                  )}
                >
                  <input type="checkbox" className="sr-only" checked={form.channels.includes(c)} onChange={() => toggleChannel(c)} />
                  {CHANNEL_LABELS[c]}
                  {channelStatus && !channelReady[c] && <span className="text-amber-400" title="Canal sin configurar o deshabilitado">(sin configurar)</span>}
                </label>
              ))}
            </div>
            <p className="text-[11px] text-muted-foreground mt-1">
              Sin canales, la regla solo registra las alertas en el historial.
            </p>
          </div>

          <div className="flex flex-col gap-2 text-sm">
            <label className="flex items-center gap-2 cursor-pointer select-none">
              <input type="checkbox" checked={form.notify_recovery} onChange={(e) => set('notify_recovery', e.target.checked)} className="w-4 h-4 rounded" />
              Avisar también cuando se normalice
            </label>
            <label className="flex items-center gap-2 cursor-pointer select-none">
              <input type="checkbox" checked={form.enabled} onChange={(e) => set('enabled', e.target.checked)} className="w-4 h-4 rounded" />
              Regla activa
            </label>
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-border/50">
            <button type="button" onClick={onClose} className="btn-secondary">Cancelar</button>
            <button type="submit" disabled={saveMutation.isPending} className="btn-primary">
              {saveMutation.isPending && <Loader2 className="w-4 h-4 animate-spin" />}
              Guardar
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  )
}

export function AlertRulesPanel({ isAdmin }: { isAdmin: boolean }) {
  const queryClient = useQueryClient()
  const [editing, setEditing] = useState<AlertRule | null>(null)
  const [creating, setCreating] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)

  const { data: rules = [], isLoading } = useQuery({ queryKey: ['alert-rules'], queryFn: listAlertRules })
  const { data: routers = [] } = useQuery<RouterOption[]>({
    queryKey: ['routers'],
    queryFn: async () => (await api.get('/routers')).data,
  })

  const toggleMutation = useMutation({
    mutationFn: (rule: AlertRule) => updateAlertRule(rule.id, {
      name: rule.name, rule_type: rule.rule_type, threshold: rule.threshold,
      duration_minutes: rule.duration_minutes, direction: rule.direction, router_id: rule.router_id,
      channels: rule.channels, notify_recovery: rule.notify_recovery, enabled: !rule.enabled,
    }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['alert-rules'] }),
  })

  const [recommendedMsg, setRecommendedMsg] = useState<string | null>(null)
  const recommendedMutation = useMutation({
    mutationFn: createRecommendedRules,
    onSuccess: (created) => {
      queryClient.invalidateQueries({ queryKey: ['alert-rules'] })
      setRecommendedMsg(created.length
        ? `Se crearon ${created.length} reglas recomendadas. Revísalas y ajusta canales y umbrales.`
        : 'Ya tienes reglas de todos los tipos recomendados.')
    },
    onError: (err) => setRecommendedMsg(errorDetail(err, 'No se pudieron crear las reglas.')),
  })

  const deleteMutation = useMutation({
    mutationFn: deleteAlertRule,
    onSuccess: () => {
      setConfirmDelete(null)
      queryClient.invalidateQueries({ queryKey: ['alert-rules'] })
      queryClient.invalidateQueries({ queryKey: ['alert-events'] })
      queryClient.invalidateQueries({ queryKey: ['alert-summary'] })
    },
  })

  if (isLoading) {
    return (
      <div className="glass-card p-10 flex items-center justify-center gap-2 text-muted-foreground text-sm">
        <Loader2 className="w-4 h-4 animate-spin" /> Cargando reglas...
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground max-w-2xl">
          Las caídas, la pérdida de Internet y el paso a la WAN de respaldo de routers y balanceadores se alertan
          siempre (eventos por equipo en su ficha ▸ Alertas). Aquí defines umbrales de tráfico, APs, salud de los
          routers y respaldos, evaluados cada minuto.
        </p>
        {isAdmin && (
          <div className="flex gap-2 shrink-0">
            <button type="button" onClick={() => recommendedMutation.mutate()} disabled={recommendedMutation.isPending} className="btn-secondary">
              {recommendedMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
              Recomendadas
            </button>
            <button type="button" onClick={() => setCreating(true)} className="btn-primary">
              <PlusCircle className="w-4 h-4" /> Nueva regla
            </button>
          </div>
        )}
      </div>
      {recommendedMsg && (
        <div className="glass-card px-4 py-2.5 text-xs text-foreground flex items-center justify-between gap-3">
          {recommendedMsg}
          <button type="button" onClick={() => setRecommendedMsg(null)} className="text-muted-foreground hover:text-foreground"><X className="w-4 h-4" /></button>
        </div>
      )}

      {rules.length === 0 ? (
        <div className="glass-card p-12 text-center">
          <Activity className="w-10 h-10 text-muted-foreground mx-auto mb-3" />
          <p className="text-sm font-medium text-foreground">Sin reglas de umbral</p>
          <p className="text-xs text-muted-foreground mt-1">
            Usa «Recomendadas» para crear las básicas: AP caído, señal y CCQ, estaciones, CPU, temperatura y respaldos.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {rules.map((rule) => {
            const Icon = RULE_TYPE_INFO[rule.rule_type]?.icon ?? Activity
            return (
              <div key={rule.id} className={cn('glass-card p-5 space-y-3', !rule.enabled && 'opacity-60')}>
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-9 h-9 shrink-0 bg-brand-900/30 rounded-lg flex items-center justify-center border border-brand-800/40">
                      <Icon className="w-4 h-4 text-brand-400" />
                    </div>
                    <div className="min-w-0">
                      <h3 className="font-semibold text-foreground truncate">{rule.name}</h3>
                      <p className="text-xs text-muted-foreground">{RULE_TYPE_INFO[rule.rule_type]?.label ?? rule.rule_type}</p>
                    </div>
                  </div>
                  {isAdmin && (
                    <button
                      type="button"
                      role="switch"
                      aria-checked={rule.enabled}
                      aria-label="Activar regla"
                      onClick={() => toggleMutation.mutate(rule)}
                      className={cn(
                        'relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors',
                        rule.enabled ? 'bg-brand-500' : 'bg-secondary',
                      )}
                    >
                      <span className={cn('pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition', rule.enabled ? 'translate-x-5' : 'translate-x-0')} />
                    </button>
                  )}
                </div>

                <p className="text-sm text-foreground">{ruleCriteria(rule)}</p>
                <div className="flex flex-wrap gap-1.5 text-[11px]">
                  <span className="px-2 py-0.5 rounded border border-border/60 text-muted-foreground">
                    {RULE_TYPE_INFO[rule.rule_type]?.hasRouter ? (rule.router_name ?? 'Todos los routers') : 'Sistema'}
                  </span>
                  {rule.channels.length === 0 ? (
                    <span className="px-2 py-0.5 rounded border border-border/60 text-muted-foreground">Solo historial</span>
                  ) : rule.channels.map((c) => (
                    <span key={c} className="px-2 py-0.5 rounded border border-sky-500/30 text-sky-400">{CHANNEL_LABELS[c]}</span>
                  ))}
                  {rule.active_events > 0 && (
                    <span className="px-2 py-0.5 rounded border border-amber-500/30 text-amber-400">
                      {rule.active_events} activa{rule.active_events === 1 ? '' : 's'}
                    </span>
                  )}
                </div>

                {isAdmin && (
                  <div className="flex justify-end gap-2 pt-2 border-t border-border/50">
                    {confirmDelete === rule.id ? (
                      <>
                        <span className="text-xs text-muted-foreground self-center mr-auto">¿Eliminar la regla? Sus alertas activas se cerrarán.</span>
                        <button type="button" onClick={() => setConfirmDelete(null)} className="btn-secondary py-1.5 px-3 text-xs">No</button>
                        <button
                          type="button"
                          onClick={() => deleteMutation.mutate(rule.id)}
                          disabled={deleteMutation.isPending}
                          className="btn-destructive py-1.5 px-3 text-xs"
                        >
                          Eliminar
                        </button>
                      </>
                    ) : (
                      <>
                        <button type="button" onClick={() => setEditing(rule)} className="btn-secondary py-1.5 px-3 text-xs">
                          <Edit2 className="w-3.5 h-3.5" /> Editar
                        </button>
                        <button type="button" onClick={() => setConfirmDelete(rule.id)} className="btn-destructive py-1.5 px-3 text-xs">
                          <Trash2 className="w-3.5 h-3.5" /> Eliminar
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {(creating || editing) && (
        <RuleFormModal
          initial={editing}
          routers={routers}
          onClose={() => { setCreating(false); setEditing(null) }}
        />
      )}
    </div>
  )
}
