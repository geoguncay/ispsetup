/**
 * SpeedTestPage — test de velocidad desde el navegador hasta el servidor del sistema:
 * latencia, jitter, descarga y subida, comparado con el plan del cliente.
 */
import { useEffect, useRef, useState } from 'react'
import { Activity, Play, Square, Trash2 } from 'lucide-react'
import { NumberField, Stat, ToolHeader } from '../shared'
import { usePersistentState } from '../usePersistentState'
import { planDownKbps, planUpKbps, usePlans } from '../usePlans'
import { SpeedTestError, measureDownload, measurePing, measureUpload, sessionToken } from './runner'
import { finalMbps, formatMbps, gaugeFraction, liveMbps, summarizePing, type PingSummary } from './stats'

type Phase = 'idle' | 'ping' | 'download' | 'upload' | 'done' | 'error'

interface HistoryRow {
  at: string
  ip: string | null
  latency: number
  jitter: number
  down: number
  up: number
  plan: string | null
  planDown: number | null
  planUp: number | null
}

interface Settings {
  seconds: number
  streams: number
  planId: string
  history: HistoryRow[]
}

const DEFAULTS: Settings = { seconds: 10, streams: 4, planId: '', history: [] }
const PHASE_LABEL: Record<Phase, string> = {
  idle: 'Listo para medir',
  ping: 'Midiendo latencia…',
  download: 'Midiendo descarga…',
  upload: 'Midiendo subida…',
  done: 'Prueba terminada',
  error: 'La prueba no terminó',
}
const TICKS = [0, 1, 5, 10, 50, 100, 500, 1000]

function Speedometer({ value, phase }: { value: number; phase: Phase }) {
  const cx = 160
  const cy = 150
  const r = 120
  const START = Math.PI * 0.85
  const SWEEP = Math.PI * 1.3
  const point = (f: number, radius: number) => {
    const a = START + SWEEP * f
    return [cx + radius * Math.cos(a), cy + radius * Math.sin(a)] as const
  }
  const arc = (f: number) => {
    const [x0, y0] = point(0, r)
    const [x1, y1] = point(f, r)
    return `M${x0},${y0} A${r},${r} 0 ${SWEEP * f > Math.PI ? 1 : 0} 1 ${x1},${y1}`
  }
  const f = gaugeFraction(value)
  const [nx, ny] = point(f, r - 28)
  const color = phase === 'upload' ? 'stroke-violet-400' : 'stroke-cyan-400'
  return (
    <svg viewBox="0 0 320 250" className="w-full max-w-sm mx-auto" role="img" aria-label={`Velocidad actual ${formatMbps(value)}`}>
      <path d={arc(1)} fill="none" strokeWidth={14} strokeLinecap="round" className="stroke-secondary/60" />
      {f > 0.001 && <path d={arc(f)} fill="none" strokeWidth={14} strokeLinecap="round" className={`${color} transition-all duration-200`} />}
      {TICKS.map((t) => {
        const [tx, ty] = point(gaugeFraction(t), r + 20)
        return <text key={t} x={tx} y={ty + 3} textAnchor="middle" className="fill-muted-foreground text-[10px]">{t >= 1000 ? '1G' : t}</text>
      })}
      <line x1={cx} y1={cy} x2={nx} y2={ny} strokeWidth={3} strokeLinecap="round" className="stroke-foreground transition-all duration-200" />
      <circle cx={cx} cy={cy} r={6} className="fill-foreground" />
      <text x={cx} y={cy + 52} textAnchor="middle" className="fill-foreground text-[30px] font-bold font-mono">{value >= 100 ? value.toFixed(0) : value.toFixed(1)}</text>
      <text x={cx} y={cy + 72} textAnchor="middle" className="fill-muted-foreground text-[12px]">Mbps</text>
    </svg>
  )
}

const pct = (v: number, plan: number | null) => (plan && plan > 0 ? Math.round((v / plan) * 100) : null)
const pctTone = (p: number | null) => (p === null ? 'default' : p >= 85 ? 'good' : p >= 60 ? 'warn' : 'bad')

export function SpeedTestPage() {
  const [s, setS] = usePersistentState<Settings>('tools.speedtest', DEFAULTS)
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setS((p) => ({ ...p, [k]: v }))
  const { data: plans = [] } = usePlans()
  const plan = plans.find((p) => p.id === s.planId) ?? null
  const planDown = plan ? planDownKbps(plan) / 1000 : null
  const planUp = plan ? planUpKbps(plan) / 1000 : null

  const [phase, setPhase] = useState<Phase>('idle')
  const [live, setLive] = useState(0)
  const [ping, setPing] = useState<PingSummary | null>(null)
  const [ip, setIp] = useState<string | null>(null)
  const [down, setDown] = useState<number | null>(null)
  const [up, setUp] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const ctrlRef = useRef<AbortController | null>(null)
  const running = phase === 'ping' || phase === 'download' || phase === 'upload'

  useEffect(() => () => ctrlRef.current?.abort(), [])

  const start = async () => {
    const ctrl = new AbortController()
    ctrlRef.current = ctrl
    setError(null)
    setPing(null)
    setDown(null)
    setUp(null)
    setLive(0)
    try {
      setPhase('ping')
      const token = await sessionToken()
      const p = await measurePing(10, ctrl.signal)
      const summary = summarizePing(p.rtts)
      setPing(summary)
      setIp(p.ip)

      const opts = { seconds: s.seconds, streams: s.streams, token, signal: ctrl.signal, onSample: (xs: Parameters<typeof liveMbps>[0]) => setLive(liveMbps(xs)) }
      setPhase('download')
      const d = finalMbps(await measureDownload(opts))
      setDown(d)
      setLive(0)

      setPhase('upload')
      const u = finalMbps(await measureUpload(opts))
      setUp(u)
      setLive(0)
      setPhase('done')

      const row: HistoryRow = {
        at: new Date().toISOString(), ip: p.ip, latency: summary?.latency ?? 0, jitter: summary?.jitter ?? 0,
        down: d, up: u, plan: plan?.name ?? null, planDown, planUp,
      }
      setS((prev) => ({ ...prev, history: [row, ...prev.history].slice(0, 15) }))
    } catch (err) {
      setLive(0)
      if (err instanceof DOMException && err.name === 'AbortError') {
        setPhase('idle')
        return
      }
      setPhase('error')
      setError(err instanceof SpeedTestError || err instanceof Error ? err.message : 'Error desconocido')
    } finally {
      ctrlRef.current = null
    }
  }

  const stop = () => ctrlRef.current?.abort()
  const downPct = down !== null ? pct(down, planDown) : null
  const upPct = up !== null ? pct(up, planUp) : null

  return (
    <div className="space-y-6 animate-fade-in">
      <ToolHeader
        icon={Activity}
        title="Test de velocidad"
        description="Mide latencia, jitter, descarga y subida entre este dispositivo y el servidor del sistema, y lo compara con el plan del cliente. Para revisar el servicio de un cliente, ábrelo desde un equipo conectado a su red (mejor por cable que por WiFi)."
      />

      <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
        <div className="glass-card p-5 flex flex-col items-center gap-3">
          <Speedometer value={live || (phase === 'done' ? (down ?? 0) : 0)} phase={phase} />
          <p className={`text-sm ${phase === 'error' ? 'text-red-400' : 'text-muted-foreground'}`}>{PHASE_LABEL[phase]}</p>
          {running ? (
            <button type="button" onClick={stop} className="btn-secondary px-6">
              <Square className="w-4 h-4" /> Detener
            </button>
          ) : (
            <button type="button" onClick={start} className="btn-primary px-8">
              <Play className="w-4 h-4" /> {phase === 'idle' ? 'Iniciar prueba' : 'Medir de nuevo'}
            </button>
          )}
          {error && <p className="max-w-md text-center text-xs text-red-300">{error}</p>}
        </div>

        <div className="glass-card p-4 space-y-3">
          <p className="text-sm font-semibold text-foreground">Opciones</p>
          <div>
            <label className="block text-xs font-medium text-foreground mb-1.5">Comparar con el plan</label>
            <select value={s.planId} onChange={(e) => set('planId', e.target.value)} className="input-field text-sm" disabled={running}>
              <option value="">— Sin comparar —</option>
              {plans.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            {plan && <p className="mt-1 text-[11px] text-muted-foreground">{formatMbps(planDown ?? 0)} ↓ · {formatMbps(planUp ?? 0)} ↑</p>}
          </div>
          <NumberField label="Duración de cada fase" value={s.seconds} onChange={(v) => set('seconds', Math.min(20, Math.max(5, Math.round(v))))} suffix="s" min={5} hint="5 a 20 s. Más tiempo, resultado más estable." />
          <NumberField label="Conexiones en paralelo" value={s.streams} onChange={(v) => set('streams', Math.min(8, Math.max(1, Math.round(v))))} min={1} hint="1 a 8. Para enlaces de más de 100 Mbps usa 4 o más." />
        </div>
      </div>

      <div className="grid grid-cols-2 xl:grid-cols-5 gap-3">
        <Stat label="Latencia" value={ping ? `${ping.latency.toFixed(1)} ms` : '—'} hint={ping ? `mín ${ping.min.toFixed(1)} · máx ${ping.max.toFixed(1)} ms` : 'Mediana de 10 respuestas'} tone={!ping ? 'default' : ping.latency < 30 ? 'good' : ping.latency < 80 ? 'warn' : 'bad'} />
        <Stat label="Jitter" value={ping ? `${ping.jitter.toFixed(1)} ms` : '—'} hint="Variación entre respuestas" tone={!ping ? 'default' : ping.jitter < 5 ? 'good' : ping.jitter < 20 ? 'warn' : 'bad'} />
        <Stat label="Descarga" value={down !== null ? formatMbps(down) : phase === 'download' ? formatMbps(live) : '—'} hint={downPct !== null ? `${downPct} % del plan` : 'Servidor → este equipo'} tone={down === null ? 'accent' : pctTone(downPct)} />
        <Stat label="Subida" value={up !== null ? formatMbps(up) : phase === 'upload' ? formatMbps(live) : '—'} hint={upPct !== null ? `${upPct} % del plan` : 'Este equipo → servidor'} tone={up === null ? 'accent' : pctTone(upPct)} />
        <Stat label="IP de este equipo" value={ip ?? '—'} hint="Como la ve el servidor" />
      </div>

      <div className="grid gap-4 xl:grid-cols-[1fr_360px]">
        <div className="glass-card p-4 overflow-x-auto">
          <div className="flex items-center justify-between mb-2">
            <p className="text-sm font-semibold text-foreground">Historial en este navegador</p>
            {s.history.length > 0 && (
              <button type="button" onClick={() => set('history', [])} className="text-xs text-muted-foreground hover:text-destructive inline-flex items-center gap-1">
                <Trash2 className="w-3.5 h-3.5" /> Borrar
              </button>
            )}
          </div>
          {s.history.length === 0 ? (
            <p className="text-xs text-muted-foreground">Aún no hay pruebas.</p>
          ) : (
            <table className="w-full text-xs">
              <thead className="text-muted-foreground">
                <tr>
                  <th className="text-left py-1.5">Fecha</th>
                  <th className="text-left">IP</th>
                  <th className="text-right">Latencia</th>
                  <th className="text-right">Jitter</th>
                  <th className="text-right">Descarga</th>
                  <th className="text-right">Subida</th>
                  <th className="text-left pl-3">Plan</th>
                </tr>
              </thead>
              <tbody>
                {s.history.map((h) => {
                  const dp = pct(h.down, h.planDown)
                  const upp = pct(h.up, h.planUp)
                  return (
                    <tr key={h.at} className="border-t border-border/30">
                      <td className="py-1.5 whitespace-nowrap">{new Date(h.at).toLocaleString('es', { dateStyle: 'short', timeStyle: 'short' })}</td>
                      <td className="font-mono">{h.ip ?? '—'}</td>
                      <td className="text-right font-mono">{h.latency.toFixed(1)} ms</td>
                      <td className="text-right font-mono">{h.jitter.toFixed(1)} ms</td>
                      <td className="text-right font-mono">{formatMbps(h.down)}{dp !== null && <span className="text-muted-foreground"> ({dp} %)</span>}</td>
                      <td className="text-right font-mono">{formatMbps(h.up)}{upp !== null && <span className="text-muted-foreground"> ({upp} %)</span>}</td>
                      <td className="pl-3 text-muted-foreground">{h.plan ?? '—'}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
        </div>
        <div className="glass-card p-4 text-xs text-muted-foreground space-y-2">
          <p className="text-sm font-semibold text-foreground">Cómo leer el resultado</p>
          <p>Mide el camino entre <span className="text-foreground">este equipo y el servidor</span> del sistema, no hacia Internet. Si el servidor está en tu red o junto al router de borde, muestra la velocidad real del servicio del cliente.</p>
          <p>Por WiFi el resultado suele ser menor que el plan por la señal del router de la casa; repite con cable antes de culpar al enlace.</p>
          <p>El primer 20 % de cada fase (hasta 2 s) no se cuenta: es el arranque de la conexión. Un plan con ráfaga (burst) puede dar más al principio; usa 15–20 s para ver la velocidad sostenida.</p>
          <p>Cada prueba mueve hasta varios cientos de MB; evita correrla seguido sobre enlaces cargados.</p>
        </div>
      </div>
    </div>
  )
}
