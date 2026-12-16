/**
 * PcqSimulatorPage — cómo reparte MikroTik una cola padre entre colas hijas PCQ (una por plan o
 * grupo) y entre los clientes activos de cada una, con garantizados, topes y prioridades.
 */
import { useMemo, useState } from 'react'
import { Layers, Plus, Trash2, Download } from 'lucide-react'
import { CodeBlock, NumberField, Stat, ToolHeader } from '../shared'
import { usePersistentState } from '../usePersistentState'
import { planDownKbps, planUpKbps, usePlans } from '../usePlans'
import { degradationPoint, perUserCurve, pcqTreeScript, simulatePcq, type GroupResult, type PcqGroup } from './pcq'

interface State {
  parentName: string
  parent: number
  direction: 'download' | 'upload'
  concurrency: number
  groups: PcqGroup[]
}

const newId = () => Math.random().toString(36).slice(2, 9)

const DEFAULTS: State = {
  parentName: 'Salida',
  parent: 1000,
  direction: 'download',
  concurrency: 30,
  groups: [
    { id: 'h20', name: 'Hogar 20M', users: 60, pcqRate: 20, demandPerUser: 20, limitAt: 0, maxLimit: 0, priority: 8 },
    { id: 'h50', name: 'Hogar 50M', users: 20, pcqRate: 50, demandPerUser: 50, limitAt: 0, maxLimit: 0, priority: 8 },
    { id: 'e100', name: 'Empresa 100M', users: 4, pcqRate: 100, demandPerUser: 100, limitAt: 200, maxLimit: 0, priority: 1 },
  ],
}

const COLORS = ['bg-cyan-400', 'bg-violet-400', 'bg-amber-400', 'bg-emerald-400', 'bg-pink-400', 'bg-sky-300', 'bg-lime-400', 'bg-orange-400']
const STROKES = ['stroke-cyan-400', 'stroke-violet-400', 'stroke-amber-400', 'stroke-emerald-400', 'stroke-pink-400', 'stroke-sky-300', 'stroke-lime-400', 'stroke-orange-400']

const mbps = (v: number) => (!Number.isFinite(v) ? '∞' : v >= 1000 ? `${+(v / 1000).toFixed(2)} Gbps` : `${+v.toFixed(v < 10 ? 2 : 1)} Mbps`)

const LIMIT_LABEL: Record<GroupResult['limitedBy'], { label: string; cls: string }> = {
  none: { label: 'Recibe lo que pide', cls: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400' },
  'pcq-rate': { label: 'Tope del plan (pcq-rate)', cls: 'border-sky-500/30 bg-sky-500/10 text-sky-300' },
  'max-limit': { label: 'Tope de la cola (max-limit)', cls: 'border-amber-500/30 bg-amber-500/10 text-amber-300' },
  parent: { label: 'Cola padre llena', cls: 'border-red-500/30 bg-red-500/10 text-red-300' },
}

function Cell({ value, onChange, min = 0, step = 1, className = 'w-20' }: { value: number; onChange: (v: number) => void; min?: number; step?: number; className?: string }) {
  return (
    <input
      type="number"
      min={min}
      step={step}
      value={value}
      onChange={(e) => onChange(Math.max(min, Number(e.target.value) || 0))}
      className={`input-field text-xs py-1 text-right font-mono ${className}`}
    />
  )
}

function Curve({ parent, groups, groupId, color }: { parent: number; groups: PcqGroup[]; groupId: string; color: string }) {
  const g = groups.find((x) => x.id === groupId)
  const maxUsers = Math.max(10, Math.ceil((g?.users ?? 10) * 2))
  const pts = useMemo(() => perUserCurve(parent, groups, groupId, maxUsers), [parent, groups, groupId, maxUsers])
  const knee = useMemo(() => degradationPoint(parent, groups, groupId), [parent, groups, groupId])
  if (!g || !pts.length) return null
  const W = 640
  const H = 200
  const pad = { l: 48, r: 12, t: 12, b: 26 }
  const yMax = Math.max(...pts.map((p) => p.perUser), g.pcqRate || 0, 1) * 1.1
  const x = (u: number) => pad.l + (u / maxUsers) * (W - pad.l - pad.r)
  const y = (v: number) => pad.t + (1 - v / yMax) * (H - pad.t - pad.b)
  const path = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.users)},${y(p.perUser)}`).join(' ')
  return (
    <div className="space-y-1">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={`Velocidad por cliente de ${g.name} según clientes activos`}>
        <rect x={pad.l} y={pad.t} width={W - pad.l - pad.r} height={H - pad.t - pad.b} className="fill-secondary/20" />
        {g.pcqRate > 0 && (
          <>
            <line x1={pad.l} x2={W - pad.r} y1={y(g.pcqRate)} y2={y(g.pcqRate)} strokeDasharray="4 4" className="stroke-sky-300/60" />
            <text x={W - pad.r} y={y(g.pcqRate) - 4} textAnchor="end" className="fill-sky-300 text-[10px]">plan {mbps(g.pcqRate)}</text>
          </>
        )}
        {knee !== null && knee <= maxUsers && (
          <>
            <line x1={x(knee)} x2={x(knee)} y1={pad.t} y2={H - pad.b} strokeDasharray="3 3" className="stroke-red-400/70" />
            <text x={x(knee) + 4} y={pad.t + 10} className="fill-red-400 text-[10px]">desde {knee} activos</text>
          </>
        )}
        <path d={path} fill="none" strokeWidth={2.5} className={color} />
        <circle cx={x(g.users)} cy={y(simulatePcq(parent, groups).groups.find((r) => r.id === groupId)!.perUser)} r={4} className="fill-foreground" />
        <text x={pad.l - 6} y={y(0) + 3} textAnchor="end" className="fill-muted-foreground text-[10px]">0</text>
        <text x={pad.l - 6} y={pad.t + 8} textAnchor="end" className="fill-muted-foreground text-[10px]">{mbps(yMax / 1.1)}</text>
        <text x={pad.l} y={H - 8} className="fill-muted-foreground text-[10px]">1</text>
        <text x={W - pad.r} y={H - 8} textAnchor="end" className="fill-muted-foreground text-[10px]">{maxUsers} clientes activos</text>
      </svg>
      <p className="text-[11px] text-muted-foreground">
        Velocidad de cada cliente de <span className="text-foreground">{g.name}</span> según cuántos estén activos a la vez (el resto de grupos sin cambios). ● situación actual.
        {knee === null ? ' Con estos valores no se degrada nunca.' : ` Desde ${knee} clientes activos ya no llegan a su plan.`}
      </p>
    </div>
  )
}

export function PcqSimulatorPage() {
  const [s, setS] = usePersistentState<State>('tools.pcq', DEFAULTS)
  const set = <K extends keyof State>(key: K, value: State[K]) => setS((p) => ({ ...p, [key]: value }))
  const setGroups = (groups: PcqGroup[]) => set('groups', groups)
  const update = (id: string, patch: Partial<PcqGroup>) => setGroups(s.groups.map((g) => (g.id === id ? { ...g, ...patch } : g)))
  const [curveId, setCurveId] = useState<string>('')
  const [showScript, setShowScript] = useState(false)
  const { data: plans = [], isFetching } = usePlans()

  const r = simulatePcq(s.parent, s.groups)
  const activeUsers = s.groups.reduce((n, g) => n + g.users, 0)
  const worst = r.groups.filter((g, i) => s.groups[i].users > 0).reduce((m, g) => Math.min(m, g.satisfaction), 100)
  const usage = s.parent > 0 ? (r.used / s.parent) * 100 : 0
  const selectedCurve = s.groups.some((g) => g.id === curveId) ? curveId : s.groups[0]?.id ?? ''
  const curveIndex = s.groups.findIndex((g) => g.id === selectedCurve)

  const loadPlans = () => {
    const rows = plans.filter((p) => (p.active_clients ?? 0) > 0).map((p): PcqGroup => {
      const speed = (s.direction === 'download' ? planDownKbps(p) : planUpKbps(p)) / 1000
      return {
        id: p.id, name: p.name, users: Math.max(1, Math.round(((p.active_clients ?? 0) * s.concurrency) / 100)),
        pcqRate: speed, demandPerUser: speed, limitAt: 0, maxLimit: 0, priority: 8,
      }
    })
    if (rows.length) setGroups(rows)
  }
  const systemClients = plans.reduce((n, p) => n + (p.active_clients ?? 0), 0)

  return (
    <div className="space-y-6 animate-fade-in">
      <ToolHeader
        icon={Layers}
        title="Simulador de colas PCQ"
        description="Cómo reparte MikroTik una cola padre entre colas PCQ (una por plan o grupo) y entre los clientes activos de cada una: garantizados (limit-at), topes (max-limit), prioridades y velocidad del plan (pcq-rate). Sirve para explicar por qué un cliente no llega a su plan en hora pico."
        actions={
          <button type="button" onClick={loadPlans} disabled={isFetching || systemClients === 0} className="btn-secondary text-xs px-3 py-1.5 disabled:opacity-50">
            <Download className="w-3.5 h-3.5" /> Cargar planes del sistema
          </button>
        }
      />

      <div className="glass-card p-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4 items-end">
        <NumberField label="Cola padre (max-limit)" value={s.parent} onChange={(v) => set('parent', Math.max(0, v))} suffix="Mbps" min={0} />
        <div>
          <label className="block text-xs font-medium text-foreground mb-1.5">Dirección</label>
          <div className="inline-flex w-full overflow-hidden rounded-lg border border-border/60 text-sm">
            {(['download', 'upload'] as const).map((d) => (
              <button key={d} type="button" onClick={() => set('direction', d)} className={`flex-1 px-3 py-2 ${s.direction === d ? 'bg-brand-500 text-white' : 'text-muted-foreground hover:text-foreground'}`}>
                {d === 'download' ? 'Descarga' : 'Subida'}
              </button>
            ))}
          </div>
        </div>
        <NumberField label="Activos al cargar planes" value={s.concurrency} onChange={(v) => set('concurrency', Math.min(100, Math.max(1, v)))} suffix="%" min={1}
          hint={`De los ${systemClients} clientes activos del sistema, cuántos usan Internet a la vez`} />
        <div className="text-[11px] text-muted-foreground">
          Al cargar planes: una cola por plan con clientes, pcq-rate = velocidad del plan ({s.direction === 'download' ? 'descarga' : 'subida'}) y cada cliente pidiendo su plan completo.
        </div>
      </div>

      <div className="grid grid-cols-2 xl:grid-cols-4 gap-3">
        <Stat label="Uso de la cola padre" value={`${Math.round(usage)} %`} hint={`${mbps(r.used)} de ${mbps(s.parent)}`} tone={usage < 80 ? 'good' : usage < 100 ? 'warn' : 'bad'} />
        <Stat label="Demanda total" value={mbps(r.totalDemand)} hint={r.totalDemand > s.parent ? `${mbps(r.totalDemand - s.parent)} más de lo que hay` : 'Cabe en la cola padre'} tone={r.totalDemand > s.parent ? 'warn' : 'good'} />
        <Stat label="Clientes activos" value={activeUsers.toLocaleString('es')} hint={`${s.groups.length} colas hijas`} tone="accent" />
        <Stat label="Peor grupo" value={`${Math.round(worst)} %`} hint="de lo que pide cada cliente" tone={worst >= 100 ? 'good' : worst >= 60 ? 'warn' : 'bad'} />
      </div>

      {r.overcommitted && (
        <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs text-amber-300">
          Los garantizados (limit-at) suman más que la cola padre: no se pueden cumplir todos. Se reparten en proporción.
        </p>
      )}

      {/* Barra de la cola padre */}
      <div className="glass-card p-4 space-y-2">
        <p className="text-sm font-semibold text-foreground">Reparto de la cola padre</p>
        <div className="flex h-6 w-full overflow-hidden rounded-md bg-secondary/40">
          {r.groups.map((g, i) => g.allocated > 0 && (
            <div key={g.id} className={`${COLORS[i % COLORS.length]} h-full`} style={{ width: `${(g.allocated / Math.max(s.parent, r.used, 1)) * 100}%` }} title={`${s.groups[i].name}: ${mbps(g.allocated)}`} />
          ))}
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
          {r.groups.map((g, i) => (
            <span key={g.id} className="inline-flex items-center gap-1.5"><span className={`inline-block h-2.5 w-2.5 rounded-sm ${COLORS[i % COLORS.length]}`} />{s.groups[i].name}: {mbps(g.allocated)}</span>
          ))}
          <span className="inline-flex items-center gap-1.5"><span className="inline-block h-2.5 w-2.5 rounded-sm bg-secondary/60" />libre: {mbps(Math.max(0, s.parent - r.used))}</span>
        </div>
      </div>

      {/* Grupos */}
      <div className="glass-card p-4 overflow-x-auto">
        <table className="w-full text-xs">
          <thead className="text-muted-foreground">
            <tr>
              <th className="text-left py-1.5">Cola / plan</th>
              <th className="text-right" title="Clientes con tráfico en este momento">Activos</th>
              <th className="text-right" title="Tope por cliente (0 = sin tope)">pcq-rate</th>
              <th className="text-right" title="Lo que pide cada cliente">Pide c/u</th>
              <th className="text-right" title="Garantizado de la cola (0 = sin garantía)">limit-at</th>
              <th className="text-right" title="Tope de la cola (0 = sin tope)">max-limit</th>
              <th className="text-right" title="1 = más alta, 8 = más baja">Prio.</th>
              <th className="text-right pl-3">Recibe la cola</th>
              <th className="text-right">Por cliente</th>
              <th className="text-left pl-3">Qué lo limita</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {s.groups.map((g, i) => {
              const res = r.groups[i]
              return (
                <tr key={g.id} className="border-t border-border/30 align-middle">
                  <td className="py-1.5 pr-2">
                    <div className="flex items-center gap-2">
                      <span className={`inline-block h-2.5 w-2.5 flex-shrink-0 rounded-sm ${COLORS[i % COLORS.length]}`} />
                      <input value={g.name} onChange={(e) => update(g.id, { name: e.target.value })} className="input-field text-xs py-1 min-w-[110px]" />
                    </div>
                  </td>
                  <td className="text-right pl-1"><Cell value={g.users} onChange={(v) => update(g.id, { users: Math.round(v) })} className="w-16" /></td>
                  <td className="text-right pl-1"><Cell value={g.pcqRate} onChange={(v) => update(g.id, { pcqRate: v })} step={0.5} /></td>
                  <td className="text-right pl-1"><Cell value={g.demandPerUser} onChange={(v) => update(g.id, { demandPerUser: v })} step={0.5} /></td>
                  <td className="text-right pl-1"><Cell value={g.limitAt} onChange={(v) => update(g.id, { limitAt: v })} /></td>
                  <td className="text-right pl-1"><Cell value={g.maxLimit} onChange={(v) => update(g.id, { maxLimit: v })} /></td>
                  <td className="text-right pl-1"><Cell value={g.priority} onChange={(v) => update(g.id, { priority: Math.min(8, Math.max(1, Math.round(v))) })} min={1} className="w-14" /></td>
                  <td className="text-right font-mono pl-3">{mbps(res.allocated)}<div className="text-[10px] text-muted-foreground">pide {mbps(res.demand)}</div></td>
                  <td className={`text-right font-mono pl-2 ${res.satisfaction >= 100 ? 'text-emerald-400' : res.satisfaction >= 60 ? 'text-amber-400' : 'text-red-400'}`}>
                    {g.users > 0 ? mbps(res.perUser) : '—'}<div className="text-[10px]">{g.users > 0 ? `${Math.round(res.satisfaction)} %` : ''}</div>
                  </td>
                  <td className="pl-3">{g.users > 0 && <span className={`whitespace-nowrap rounded-full border px-2 py-0.5 text-[10px] ${LIMIT_LABEL[res.limitedBy].cls}`}>{LIMIT_LABEL[res.limitedBy].label}</span>}</td>
                  <td className="text-right pl-2">
                    <button type="button" onClick={() => setGroups(s.groups.filter((x) => x.id !== g.id))} className="text-muted-foreground hover:text-destructive" aria-label={`Quitar ${g.name}`}>
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
        <button
          type="button"
          onClick={() => setGroups([...s.groups, { id: newId(), name: `Grupo ${s.groups.length + 1}`, users: 10, pcqRate: 10, demandPerUser: 10, limitAt: 0, maxLimit: 0, priority: 8 }])}
          className="btn-secondary text-xs px-2.5 py-1.5 mt-3"
        >
          <Plus className="w-3.5 h-3.5" /> Agregar cola
        </button>
      </div>

      <div className="grid gap-4 xl:grid-cols-[1fr_360px]">
        <div className="glass-card p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-semibold text-foreground">¿Cuántos clientes aguanta?</p>
            <select value={selectedCurve} onChange={(e) => setCurveId(e.target.value)} className="input-field text-sm w-auto">
              {s.groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
            </select>
          </div>
          {selectedCurve && <Curve parent={s.parent} groups={s.groups} groupId={selectedCurve} color={STROKES[curveIndex % STROKES.length]} />}
        </div>
        <div className="glass-card p-4 text-xs text-muted-foreground space-y-2">
          <p className="text-sm font-semibold text-foreground">Cómo reparte MikroTik</p>
          <p><span className="text-foreground">1.</span> Cada cola recibe primero su <span className="font-mono text-foreground">limit-at</span> (si lo pide).</p>
          <p><span className="text-foreground">2.</span> El sobrante va a las colas de mayor <span className="font-mono text-foreground">priority</span> (1 antes que 8); entre iguales, en partes iguales.</p>
          <p><span className="text-foreground">3.</span> Ninguna cola pasa su <span className="font-mono text-foreground">max-limit</span>.</p>
          <p><span className="text-foreground">4.</span> Dentro de la cola, PCQ divide en partes iguales entre los clientes activos, sin pasar el <span className="font-mono text-foreground">pcq-rate</span>.</p>
          <p className="text-[11px]">Es un promedio: HTB reparte el sobrante en ráfagas cortas según el «quantum» de cada cola. Un cliente inactivo no ocupa nada: lo que no usa queda para los demás.</p>
        </div>
      </div>

      <div className="glass-card p-4 space-y-3">
        <div className="flex items-center justify-between">
          <p className="text-sm font-semibold text-foreground">Script RouterOS de este árbol</p>
          <button type="button" onClick={() => setShowScript((v) => !v)} className="btn-secondary text-xs px-2.5 py-1.5">{showScript ? 'Ocultar' : 'Ver script'}</button>
        </div>
        {showScript && <CodeBlock code={pcqTreeScript(s.parentName, s.parent, s.groups, s.direction)} filename={`pcq_${s.direction}.rsc`} />}
      </div>
    </div>
  )
}
