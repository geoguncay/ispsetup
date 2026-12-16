/**
 * OverbookingPage — sobreventa de la salida a Internet: relación vendido/capacidad, velocidad que
 * recibe cada plan en hora pico y cuántos clientes más caben.
 */
import { useState } from 'react'
import { Scale, Plus, Trash2, Download } from 'lucide-react'
import { NumberField, Stat, ToolHeader } from '../shared'
import { usePersistentState } from '../usePersistentState'
import { planDownKbps, planUpKbps, usePlans } from '../usePlans'
import { analyze, capacityForRatio, type PlanRow } from './overbooking'

interface State {
  capDown: number
  capUp: number
  concurrency: number
  targetRatio: number
  rows: PlanRow[]
}

const newId = () => Math.random().toString(36).slice(2, 9)

const DEFAULTS: State = {
  capDown: 2000,
  capUp: 2000,
  concurrency: 8,
  targetRatio: 10,
  rows: [
    { id: 'a', name: 'Plan 20M', downMbps: 20, upMbps: 10, clients: 250 },
    { id: 'b', name: 'Plan 50M', downMbps: 50, upMbps: 25, clients: 120 },
    { id: 'c', name: 'Plan 100M', downMbps: 100, upMbps: 50, clients: 40 },
  ],
}

const RATIO_GUIDE = [
  { label: 'Empresarial / dedicado', ratio: '1:1 – 1:4' },
  { label: 'Residencial premium', ratio: '1:5 – 1:10' },
  { label: 'Residencial estándar', ratio: '1:10 – 1:20' },
  { label: 'Más de 1:25', ratio: 'quejas en hora pico' },
]

const mbps = (v: number) => (v >= 1000 ? `${+(v / 1000).toFixed(2)} Gbps` : `${+v.toFixed(1)} Mbps`)

export function OverbookingPage() {
  const [s, setS] = usePersistentState<State>('tools.overbooking', DEFAULTS)
  const set = <K extends keyof State>(key: K, value: State[K]) => setS((p) => ({ ...p, [key]: value }))
  const setRows = (rows: PlanRow[]) => set('rows', rows)
  const updateRow = (id: string, patch: Partial<PlanRow>) => setRows(s.rows.map((r) => (r.id === id ? { ...r, ...patch } : r)))
  const [direction, setDirection] = useState<'down' | 'up'>('down')
  const { data: plans = [], isFetching } = usePlans()

  const loadFromSystem = () => {
    const rows = plans
      .filter((p) => (p.active_clients ?? 0) > 0)
      .map((p) => ({ id: p.id, name: p.name, downMbps: planDownKbps(p) / 1000, upMbps: planUpKbps(p) / 1000, clients: p.active_clients ?? 0 }))
    if (rows.length) setRows(rows)
  }
  const systemClients = plans.reduce((n, p) => n + (p.active_clients ?? 0), 0)

  const capacity = direction === 'down' ? s.capDown : s.capUp
  const r = analyze(s.rows, direction, capacity, s.concurrency / 100, s.targetRatio)
  const totalClients = s.rows.reduce((n, row) => n + row.clients, 0)
  const speed = (row: PlanRow) => (direction === 'down' ? row.downMbps : row.upMbps)
  const ratioTone = r.ratio <= s.targetRatio ? 'good' : r.ratio <= s.targetRatio * 1.5 ? 'warn' : 'bad'
  const utilTone = r.utilization <= 0.8 ? 'good' : r.utilization <= 1 ? 'warn' : 'bad'

  return (
    <div className="space-y-6 animate-fade-in">
      <ToolHeader
        icon={Scale}
        title="Calculadora de sobreventa"
        description="Compara lo vendido con la capacidad de salida a Internet: relación de sobreventa, velocidad real de cada plan en hora pico y cuántos clientes más caben sin degradar el servicio."
        actions={
          <button type="button" onClick={loadFromSystem} disabled={isFetching || systemClients === 0} className="btn-primary text-xs px-3 py-1.5 disabled:opacity-50">
            <Download className="w-3.5 h-3.5" /> Cargar clientes activos ({systemClients})
          </button>
        }
      />

      <div className="grid gap-4 lg:grid-cols-[320px_1fr]">
        <div className="glass-card p-4 space-y-4 h-fit">
          <p className="text-sm font-semibold text-foreground">Salida a Internet</p>
          <div className="grid grid-cols-2 gap-3">
            <NumberField label="Capacidad ↓" value={s.capDown} onChange={(v) => set('capDown', v)} suffix="Mbps" min={0} />
            <NumberField label="Capacidad ↑" value={s.capUp} onChange={(v) => set('capUp', v)} suffix="Mbps" min={0} />
          </div>
          <p className="text-[10px] text-muted-foreground">Suma de los enlaces WAN contratados. Si tienes respaldo, cuenta solo el que se usa normalmente.</p>
          <NumberField label="Simultaneidad en hora pico" value={s.concurrency} onChange={(v) => set('concurrency', Math.min(100, Math.max(0, v)))} suffix="%" min={0}
            hint="Porción de todo lo vendido que se consume a la vez en la hora pico. Habitual: 5–15 %." />
          <NumberField label="Relación objetivo (1:N)" value={s.targetRatio} onChange={(v) => set('targetRatio', v)} min={1} step={1} />
          <div className="rounded-lg border border-border/50 p-2.5 space-y-1">
            {RATIO_GUIDE.map((g) => (
              <div key={g.label} className="flex justify-between text-[11px]"><span className="text-muted-foreground">{g.label}</span><span className="font-mono text-foreground">{g.ratio}</span></div>
            ))}
          </div>
        </div>

        <div className="space-y-4 min-w-0">
          <div className="inline-flex overflow-hidden rounded-lg border border-border/60 text-sm">
            {(['down', 'up'] as const).map((d) => (
              <button key={d} type="button" onClick={() => setDirection(d)} className={`px-4 py-1.5 ${direction === d ? 'bg-brand-500 text-white' : 'text-muted-foreground hover:text-foreground'}`}>
                {d === 'down' ? 'Descarga' : 'Subida'}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-2 xl:grid-cols-4 gap-3">
            <Stat label="Sobreventa" value={Number.isFinite(r.ratio) ? `1:${r.ratio.toFixed(1)}` : '—'} hint={`Objetivo 1:${s.targetRatio} · ${totalClients} clientes`} tone={ratioTone} />
            <Stat label="Vendido" value={mbps(r.sold)} hint={`Capacidad ${mbps(capacity)}`} />
            <Stat label="Uso en hora pico" value={Number.isFinite(r.utilization) ? `${Math.round(r.utilization * 100)} %` : '—'} hint={`Demanda ${mbps(r.peakDemand)}`} tone={utilTone} />
            <Stat label="Capacidad para el objetivo" value={mbps(capacityForRatio(r.sold, s.targetRatio))} hint={capacityForRatio(r.sold, s.targetRatio) > capacity ? `Faltan ${mbps(capacityForRatio(r.sold, s.targetRatio) - capacity)}` : 'Alcanza'} tone={capacityForRatio(r.sold, s.targetRatio) > capacity ? 'warn' : 'good'} />
          </div>

          {Number.isFinite(r.utilization) && r.utilization > 1 && (
            <p className="rounded-lg border border-red-500/30 bg-red-500/10 p-2.5 text-xs text-red-300">
              En hora pico se pide más de lo que hay: los planes más altos no llegarán a su velocidad. Mira la columna «En hora pico».
            </p>
          )}

          <div className="glass-card p-4 overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="text-muted-foreground">
                <tr>
                  <th className="text-left py-1.5">Plan</th>
                  <th className="text-right">{direction === 'down' ? 'Descarga' : 'Subida'} (Mbps)</th>
                  <th className="text-right">Clientes</th>
                  <th className="text-right">Vendido</th>
                  <th className="text-right">En hora pico</th>
                  <th className="text-right">Caben más</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {s.rows.map((row, i) => {
                  const peak = r.perPlan[i]
                  const extra = r.headroom[i]
                  return (
                    <tr key={row.id} className="border-t border-border/30">
                      <td className="py-1.5 pr-2">
                        <input value={row.name} onChange={(e) => updateRow(row.id, { name: e.target.value })} className="input-field text-xs py-1 min-w-[120px]" />
                      </td>
                      <td className="text-right pl-2">
                        <input type="number" min={0} value={speed(row)} onChange={(e) => updateRow(row.id, direction === 'down' ? { downMbps: Number(e.target.value) || 0 } : { upMbps: Number(e.target.value) || 0 })} className="input-field text-xs py-1 w-20 text-right font-mono" />
                      </td>
                      <td className="text-right pl-2">
                        <input type="number" min={0} value={row.clients} onChange={(e) => updateRow(row.id, { clients: Math.max(0, Math.round(Number(e.target.value) || 0)) })} className="input-field text-xs py-1 w-20 text-right font-mono" />
                      </td>
                      <td className="text-right font-mono pl-2">{mbps(speed(row) * row.clients)}</td>
                      <td className={`text-right font-mono pl-2 ${peak.percent >= 100 ? 'text-emerald-400' : peak.percent >= 70 ? 'text-amber-400' : 'text-red-400'}`}>
                        {mbps(peak.mbps)} <span className="text-muted-foreground">({Math.round(peak.percent)} %)</span>
                      </td>
                      <td className="text-right font-mono pl-2">{extra.extra.toLocaleString('es')}</td>
                      <td className="text-right pl-2">
                        <button type="button" onClick={() => setRows(s.rows.filter((x) => x.id !== row.id))} className="text-muted-foreground hover:text-destructive" aria-label={`Quitar ${row.name}`}>
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            <button type="button" onClick={() => setRows([...s.rows, { id: newId(), name: 'Nuevo plan', downMbps: 10, upMbps: 5, clients: 0 }])} className="btn-secondary text-xs px-2.5 py-1.5 mt-3">
              <Plus className="w-3.5 h-3.5" /> Agregar plan
            </button>
            <p className="mt-3 text-[11px] text-muted-foreground">
              «En hora pico»: velocidad de cada cliente activo cuando la salida se reparte en partes iguales (como PCQ); los planes que piden menos que su parte reciben su plan completo.
              «Caben más»: clientes nuevos de ese plan (solo de ese) sin pasar de la relación 1:{s.targetRatio}.
            </p>
          </div>
        </div>
      </div>
    </div>
  )
}
