/**
 * BurstSimulatorPage — simula segundo a segundo cómo se comporta la ráfaga (burst) de una cola de
 * MikroTik frente a distintos usos del cliente.
 */
import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Gauge, Play, Pause, RotateCcw, Sparkles } from 'lucide-react'
import api from '@/services/api'
import { burstErrors } from '@/pages/services/plans/burst'
import { NumberField, Stat, ToolHeader } from '../shared'
import { usePersistentState } from '../usePersistentState'
import { PROFILE_LABELS, simulate, theoreticalBurst, type BurstParams, type SimSample, type UsageProfile } from './simulate'

interface PlanLite {
  id: string
  name: string
  speed_down_kbps?: number
  speed_up_kbps?: number
  speed_down_mbps: number
  speed_up_mbps: number
  burst_limit_down_kbps?: number | null
  burst_limit_up_kbps?: number | null
  burst_threshold_down_kbps?: number | null
  burst_threshold_up_kbps?: number | null
  burst_time_seconds?: number | null
}

interface FormState {
  rateMbps: number
  limitMbps: number
  thresholdMbps: number
  time: number
  profile: UsageProfile
  duration: number
}

const DEFAULTS: FormState = { rateMbps: 20, limitMbps: 40, thresholdMbps: 10, time: 16, profile: 'speedtest', duration: 60 }
const SPEEDS = [1, 2, 4, 8]

const fmtMbps = (kbps: number) => `${+(kbps / 1000).toFixed(kbps >= 10000 ? 1 : 2)} Mbps`
const fmtSecs = (s: number) => `${+s.toFixed(1)} s`
const fmtMB = (mb: number) => (mb >= 1000 ? `${+(mb / 1000).toFixed(2)} GB` : `${+mb.toFixed(1)} MB`)

function BurstTimeline({ samples, params, step, duration, upTo }: {
  samples: SimSample[]
  params: BurstParams
  step: number
  duration: number
  upTo: number
}) {
  const W = 760
  const H = 300
  const left = 56
  const right = 16
  const top = 16
  const bottom = 30
  const plotW = W - left - right
  const plotH = H - top - bottom
  const yMax = Math.max(params.limit, params.rate) * 1.2
  const x = (t: number) => left + (t / duration) * plotW
  const y = (v: number) => top + plotH - (Math.min(v, yMax) / yMax) * plotH
  const visible = samples.filter((s) => s.t <= upTo)

  const stepPath = (key: 'delivered' | 'demand') =>
    visible.map((s, i) => `${i === 0 ? 'M' : 'L'}${x(s.t)},${y(s[key])} L${x(Math.min(s.t + step, duration))},${y(s[key])}`).join(' ')
  const avgPath = visible.map((s, i) => `${i === 0 ? 'M' : 'L'}${x(s.t)},${y(s.average)}`).join(' ')

  // Zonas de ráfaga contiguas.
  const zones: Array<[number, number]> = []
  for (const s of visible) {
    if (!s.bursting) continue
    const last = zones[zones.length - 1]
    if (last && Math.abs(last[1] - s.t) < step / 2) last[1] = s.t + step
    else zones.push([s.t, s.t + step])
  }

  const ticks = Array.from({ length: Math.floor(duration / 10) + 1 }, (_, i) => i * 10)
  const yTicks = [0, params.threshold, params.rate, params.limit]

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Simulación de la ráfaga en el tiempo">
      <rect x={left} y={top} width={plotW} height={plotH} className="fill-secondary/20" />
      {zones.map(([a, b]) => (
        <rect key={a} x={x(a)} y={top} width={Math.max(x(Math.min(b, duration)) - x(a), 1)} height={plotH} className="fill-amber-500/15" />
      ))}
      {ticks.map((t) => (
        <g key={t}>
          <line x1={x(t)} x2={x(t)} y1={top} y2={top + plotH} className="stroke-border/40" />
          <text x={x(t)} y={H - 12} textAnchor="middle" className="fill-muted-foreground text-[10px]">{t}s</text>
        </g>
      ))}
      {yTicks.map((v) => (
        <text key={v} x={left - 6} y={y(v) + 3} textAnchor="end" className="fill-muted-foreground text-[10px] font-mono">
          {+(v / 1000).toFixed(1)}M
        </text>
      ))}
      <line x1={left} x2={left + plotW} y1={y(params.limit)} y2={y(params.limit)} className="stroke-amber-400/60" strokeDasharray="2 4" />
      <line x1={left} x2={left + plotW} y1={y(params.rate)} y2={y(params.rate)} className="stroke-brand-400/60" strokeDasharray="2 4" />
      <line x1={left} x2={left + plotW} y1={y(params.threshold)} y2={y(params.threshold)} className="stroke-red-400" strokeDasharray="6 4" />
      <path d={stepPath('demand')} fill="none" strokeWidth={1.5} strokeDasharray="3 3" className="stroke-muted-foreground/70" />
      <path d={avgPath} fill="none" strokeWidth={2} className="stroke-violet-400" />
      <path d={stepPath('delivered')} fill="none" strokeWidth={2.5} className="stroke-cyan-400" />
      {upTo < duration && <line x1={x(upTo)} x2={x(upTo)} y1={top} y2={top + plotH} className="stroke-foreground/70" />}
      <line x1={left} x2={left + plotW} y1={y(0)} y2={y(0)} className="stroke-border" />
    </svg>
  )
}

function Legend() {
  const item = (cls: string, label: string, dashed = false) => (
    <span className="inline-flex items-center gap-1.5">
      <svg width="18" height="6"><line x1="0" x2="18" y1="3" y2="3" strokeWidth="2.5" className={cls} strokeDasharray={dashed ? '4 3' : undefined} /></svg>
      {label}
    </span>
  )
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
      {item('stroke-cyan-400', 'Velocidad entregada')}
      {item('stroke-muted-foreground', 'Lo que pide el cliente', true)}
      {item('stroke-violet-400', 'Promedio (burst time)')}
      {item('stroke-red-400', 'Threshold', true)}
      {item('stroke-brand-400', 'Rate (plan)', true)}
      {item('stroke-amber-400', 'Burst Rate', true)}
      <span className="inline-flex items-center gap-1.5"><span className="inline-block w-3 h-3 rounded-sm bg-amber-500/30" />En ráfaga</span>
    </div>
  )
}

export function BurstSimulatorPage() {
  const [form, setForm] = usePersistentState<FormState>('tools.burst', DEFAULTS)
  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => setForm((f) => ({ ...f, [key]: value }))
  const [direction, setDirection] = useState<'down' | 'up'>('down')
  const [planId, setPlanId] = useState('')
  const [upTo, setUpTo] = useState(Infinity)
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState(2)

  const { data: plans = [] } = useQuery({
    queryKey: ['plans'],
    queryFn: async () => (await api.get<PlanLite[]>('/plans')).data,
  })

  const params: BurstParams = {
    rate: form.rateMbps * 1000,
    limit: form.limitMbps * 1000,
    threshold: form.thresholdMbps * 1000,
    time: form.time,
  }
  const complete = params.rate > 0 && params.limit > 0 && params.threshold > 0 && params.time > 0
  const errors = complete
    ? burstErrors(
        { burst_limit_down_kbps: params.limit, burst_limit_up_kbps: params.limit, burst_threshold_down_kbps: params.threshold, burst_threshold_up_kbps: params.threshold, burst_time_seconds: params.time },
        params.rate, params.rate,
      )
    : ['Completa los cuatro valores para simular.']
  const valid = errors.length === 0
  const duration = Math.max(10, Math.min(form.duration, 600))

  const result = useMemo(
    () => (valid ? simulate(params, form.profile, duration) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [valid, params.rate, params.limit, params.threshold, params.time, form.profile, duration],
  )

  // Reproducción: avanza el cursor de tiempo.
  useEffect(() => {
    if (!playing) return
    const id = window.setInterval(() => {
      setUpTo((t) => {
        const next = (Number.isFinite(t) ? t : 0) + 0.05 * speed
        if (next >= duration) {
          setPlaying(false)
          return Infinity
        }
        return next
      })
    }, 50)
    return () => window.clearInterval(id)
  }, [playing, speed, duration])

  const loadPlan = (id: string, dir: 'down' | 'up') => {
    setPlanId(id)
    setDirection(dir)
    const plan = plans.find((p) => p.id === id)
    if (!plan) return
    const rate = (dir === 'down' ? plan.speed_down_kbps ?? plan.speed_down_mbps * 1000 : plan.speed_up_kbps ?? plan.speed_up_mbps * 1000) || 0
    const limit = (dir === 'down' ? plan.burst_limit_down_kbps : plan.burst_limit_up_kbps) || rate * 2
    const threshold = (dir === 'down' ? plan.burst_threshold_down_kbps : plan.burst_threshold_up_kbps) || Math.round(rate / 2)
    setForm((f) => ({ ...f, rateMbps: rate / 1000, limitMbps: limit / 1000, thresholdMbps: threshold / 1000, time: plan.burst_time_seconds || 16 }))
    setUpTo(Infinity)
  }
  const selectedPlan = plans.find((p) => p.id === planId)
  const planHasBurst = selectedPlan && (direction === 'down' ? selectedPlan.burst_limit_down_kbps : selectedPlan.burst_limit_up_kbps)

  const suggest = () => setForm((f) => ({ ...f, limitMbps: f.rateMbps * 2, thresholdMbps: f.rateMbps / 2, time: 16 }))
  const current = result && Number.isFinite(upTo)
    ? result.samples[Math.min(Math.floor(upTo / result.step), result.samples.length - 1)]
    : null
  const gain = result && result.mbWithoutBurst > 0 ? (result.mbWithBurst / result.mbWithoutBurst - 1) * 100 : 0

  return (
    <div className="space-y-6 animate-fade-in">
      <ToolHeader
        icon={Gauge}
        title="Simulador de ráfaga (burst)"
        description="Prueba una configuración de ráfaga de MikroTik y mira cómo responde la cola según lo que haga el cliente: cuánto dura la ráfaga, cuándo se recupera y cuántos datos de más entrega."
      />

      <div className="grid gap-4 lg:grid-cols-[340px_1fr]">
        {/* Datos */}
        <div className="glass-card p-4 space-y-4 h-fit">
          <div>
            <label className="block text-xs font-medium text-foreground mb-1.5">Cargar desde un plan</label>
            <div className="flex gap-2">
              <select value={planId} onChange={(e) => loadPlan(e.target.value, direction)} className="input-field text-sm flex-1">
                <option value="">— Valores manuales —</option>
                {plans.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
              <div className="inline-flex overflow-hidden rounded-lg border border-border/60 text-xs">
                {(['down', 'up'] as const).map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => (planId ? loadPlan(planId, d) : setDirection(d))}
                    className={`px-2.5 ${direction === d ? 'bg-brand-500 text-white' : 'text-muted-foreground hover:text-foreground'}`}
                  >
                    {d === 'down' ? '↓' : '↑'}
                  </button>
                ))}
              </div>
            </div>
            {selectedPlan && !planHasBurst && (
              <p className="text-[10px] text-amber-400 mt-1">Este plan no tiene ráfaga: se cargaron valores sugeridos.</p>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <NumberField label={<span className="text-brand-400">Rate (plan)</span>} value={form.rateMbps} onChange={(v) => set('rateMbps', v)} suffix="Mbps" min={0} />
            <NumberField label={<span className="text-amber-400">Burst Rate</span>} value={form.limitMbps} onChange={(v) => set('limitMbps', v)} suffix="Mbps" min={0} />
            <NumberField label={<span className="text-red-400">Burst Threshold</span>} value={form.thresholdMbps} onChange={(v) => set('thresholdMbps', v)} suffix="Mbps" min={0} />
            <NumberField label="Burst Time" value={form.time} onChange={(v) => set('time', v)} suffix="s" min={1} />
          </div>
          <button type="button" onClick={suggest} className="btn-secondary text-xs px-2.5 py-1.5">
            <Sparkles className="w-3.5 h-3.5" /> Sugerir a partir del Rate
          </button>

          <div>
            <label className="block text-xs font-medium text-foreground mb-1.5">Uso del cliente</label>
            <div className="space-y-1.5">
              {(Object.keys(PROFILE_LABELS) as UsageProfile[]).map((key) => (
                <label
                  key={key}
                  className={`flex cursor-pointer gap-2 rounded-lg border p-2 text-xs transition-colors ${form.profile === key ? 'border-brand-500/60 bg-brand-500/10' : 'border-border/50 hover:bg-secondary/30'}`}
                >
                  <input type="radio" name="profile" checked={form.profile === key} onChange={() => { set('profile', key); setUpTo(Infinity) }} className="mt-0.5" />
                  <span>
                    <span className="font-medium text-foreground">{PROFILE_LABELS[key].label}</span>
                    <span className="block text-muted-foreground">{PROFILE_LABELS[key].hint}</span>
                  </span>
                </label>
              ))}
            </div>
          </div>

          <NumberField label="Duración de la simulación" value={form.duration} onChange={(v) => set('duration', v)} suffix="s" min={10} step={10} />
        </div>

        {/* Resultado */}
        <div className="space-y-4 min-w-0">
          {errors.map((message) => (
            <p key={message} className="rounded-lg border border-destructive/30 bg-destructive/10 p-2.5 text-xs text-destructive">{message}</p>
          ))}

          {result && (
            <>
              <div className="grid grid-cols-2 xl:grid-cols-4 gap-3">
                <Stat label="Primera ráfaga" value={fmtSecs(result.firstBurst)} hint={`Teórica con uso continuo: ${fmtSecs(theoreticalBurst(params))}`} tone="warn" />
                <Stat label="Ráfagas usadas" value={result.burstCount} hint={`en ${duration} s de uso`} tone="accent" />
                <Stat label="Datos con ráfaga" value={fmtMB(result.mbWithBurst)} hint={`Sin ráfaga: ${fmtMB(result.mbWithoutBurst)}`} />
                <Stat label="Ganancia" value={`+${gain.toFixed(0)} %`} hint="datos de más por la ráfaga" tone={gain > 0 ? 'good' : 'default'} />
              </div>

              <div className="glass-card p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-semibold text-foreground">Comportamiento en el tiempo</p>
                  <div className="flex items-center gap-2">
                    <div className="inline-flex overflow-hidden rounded-lg border border-border/60 text-xs">
                      {SPEEDS.map((s) => (
                        <button key={s} type="button" onClick={() => setSpeed(s)} className={`px-2 py-1 ${speed === s ? 'bg-secondary text-foreground' : 'text-muted-foreground hover:text-foreground'}`}>
                          {s}×
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        if (!playing && !Number.isFinite(upTo)) setUpTo(0)
                        setPlaying((p) => !p)
                      }}
                      className="btn-primary text-xs px-3 py-1.5"
                    >
                      {playing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                      {playing ? 'Pausar' : 'Reproducir'}
                    </button>
                    <button type="button" onClick={() => { setPlaying(false); setUpTo(Infinity) }} className="btn-secondary text-xs px-2.5 py-1.5" aria-label="Mostrar todo">
                      <RotateCcw className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
                <BurstTimeline samples={result.samples} params={params} step={result.step} duration={duration} upTo={Number.isFinite(upTo) ? upTo : duration} />
                <Legend />
                {current && (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 rounded-lg bg-secondary/30 p-2.5 text-xs font-mono">
                    <span className="text-muted-foreground">t = <span className="text-foreground">{fmtSecs(current.t)}</span></span>
                    <span className="text-muted-foreground">entregado <span className="text-cyan-400">{fmtMbps(current.delivered)}</span></span>
                    <span className="text-muted-foreground">promedio <span className="text-violet-400">{fmtMbps(current.average)}</span></span>
                    <span className={current.bursting ? 'text-amber-400' : current.average >= params.threshold ? 'text-red-400' : 'text-emerald-400'}>
                      {current.bursting ? 'EN RÁFAGA' : current.average >= params.threshold ? 'ráfaga agotada' : 'ráfaga disponible'}
                    </span>
                  </div>
                )}
              </div>

              <div className="glass-card p-4 text-xs text-muted-foreground space-y-1.5">
                <p className="text-sm font-semibold text-foreground">Cómo decide MikroTik</p>
                <p>Cada {fmtSecs(result.step)} (Burst Time ÷ 16) la cola calcula el <span className="text-violet-400">promedio</span> de lo entregado en los últimos {form.time} s.</p>
                <p>Si el promedio es menor que el <span className="text-red-400">Threshold</span> ({fmtMbps(params.threshold)}), deja pasar hasta el <span className="text-amber-400">Burst Rate</span> ({fmtMbps(params.limit)}). Si no, limita al <span className="text-brand-400">Rate</span> del plan ({fmtMbps(params.rate)}).</p>
                <p className="font-mono text-foreground">duración máx. = {fmtMbps(params.threshold)} × {form.time} s ÷ {fmtMbps(params.limit)} = {fmtSecs(theoreticalBurst(params))}</p>
                <p>Para que el cliente vuelva a tener ráfaga, su promedio tiene que bajar del Threshold: hace falta un rato con poco consumo.</p>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
