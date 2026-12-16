/**
 * SplitterCalculatorPage — potencia óptica en una cascada de splitters desbalanceados FTTx, con
 * un splitter balanceado (NAP) en cada derivación.
 */
import { useState } from 'react'
import { GitBranch, Plus, Trash2, Sparkles, RotateCcw, ArrowDown, List, Network } from 'lucide-react'
import { NumberField, Stat, ToolHeader } from '../shared'
import { usePersistentState } from '../usePersistentState'
import {
  BALANCED, PRESETS, TERMINAL, UNBALANCED, WAVELENGTHS, autoAdjust, calculate, statusOf,
  type NetworkParams, type PowerStatus, type Stage,
} from './calc'
import { Topology } from './Topology'

const newId = () => Math.random().toString(36).slice(2, 9)

const newStage = (ratio = '10/90'): Stage => ({
  id: newId(), distanceKm: 0.5, splices: 2, connectors: 0, ratio, napPorts: 8, dropKm: 0.15,
})

const DEFAULT_PARAMS: NetworkParams & { wavelength: string } = {
  oltPower: 3, dbPerKm: 0.25, wavelength: '1490', connectorLoss: 0.5, spliceLoss: 0.1, ontMin: -27, ontMax: -8, margin: 3,
}

const DEFAULT_STAGES: Stage[] = [
  { ...newStage('20/80'), distanceKm: 2 },
  newStage('10/90'),
  newStage('5/95'),
  newStage('2/98'),
  { ...newStage(TERMINAL), napPorts: 8 },
]

const dbm = (v: number) => `${v > 0 ? '+' : ''}${v.toFixed(2)} dBm`

const STATUS_STYLE: Record<PowerStatus, { cls: string; label: string }> = {
  ok: { cls: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30', label: 'En rango' },
  'low-margin': { cls: 'bg-amber-500/15 text-amber-400 border-amber-500/30', label: 'Sin margen' },
  below: { cls: 'bg-red-500/15 text-red-400 border-red-500/30', label: 'Bajo sensibilidad' },
  overload: { cls: 'bg-amber-500/15 text-amber-400 border-amber-500/30', label: 'Saturado' },
}

function PowerCell({ label, value, sub, highlight }: { label: string; value: number | null; sub?: string; highlight?: PowerStatus }) {
  return (
    <div className={`rounded-lg p-2 ${highlight ? `border ${STATUS_STYLE[highlight].cls}` : 'bg-secondary/30'}`}>
      <p className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</p>
      <p className={`font-mono text-sm font-semibold ${highlight ? '' : 'text-foreground'}`}>{value === null ? '—' : dbm(value)}</p>
      {sub && <p className="text-[10px] text-muted-foreground">{sub}</p>}
    </div>
  )
}

export function SplitterCalculatorPage() {
  const [params, setParams] = usePersistentState('tools.splitter.params', DEFAULT_PARAMS)
  const [saved, setSaved] = usePersistentState<{ stages: Stage[] }>('tools.splitter.stages', { stages: DEFAULT_STAGES })
  const stages = saved.stages
  const setStages = (next: Stage[]) => setSaved({ stages: next })
  const [showTable, setShowTable] = useState(false)
  const [{ view }, setViewState] = usePersistentState<{ view: 'stages' | 'topology' }>('tools.splitter.view', { view: 'stages' })
  const setView = (v: 'stages' | 'topology') => setViewState({ view: v })
  const editStage = (id: string) => {
    setView('stages')
    requestAnimationFrame(() => document.getElementById(`stage-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }))
  }

  const setParam = <K extends keyof typeof params>(key: K, value: (typeof params)[K]) => setParams((p) => ({ ...p, [key]: value }))
  const updateStage = (id: string, patch: Partial<Stage>) => setStages(stages.map((s) => (s.id === id ? { ...s, ...patch } : s)))

  const results = calculate(stages, params)
  const fed = results.filter((r) => r.stage.napPorts > 0)
  const clients = fed.reduce((sum, r) => sum + r.stage.napPorts, 0)
  const worst = fed.length ? Math.min(...fed.map((r) => r.client)) : null
  const best = fed.length ? Math.max(...fed.map((r) => r.client)) : null
  const outOfRange = results.filter((r) => r.status === 'below' || r.status === 'overload').length
  const last = results[results.length - 1]
  const remaining = last?.through ?? null

  const addStage = () => {
    // La nueva etapa va antes de la terminal, si la hay.
    const terminalIdx = stages.findIndex((s) => s.ratio === TERMINAL)
    if (terminalIdx === -1) setStages([...stages, newStage()])
    else setStages([...stages.slice(0, terminalIdx), newStage(), ...stages.slice(terminalIdx)])
  }

  return (
    <div className="space-y-6 animate-fade-in">
      <ToolHeader
        icon={GitBranch}
        title="Cálculo de splitter desbalanceado FTTx"
        description="Calcula la potencia óptica en cada derivación de una cascada de splitters desbalanceados (1/99 … 50/50), con su NAP balanceada, y comprueba que cada cliente quede dentro de la ventana del ONT."
        actions={
          <>
            <button type="button" onClick={() => setStages(autoAdjust(stages, params))} className="btn-primary text-xs px-3 py-1.5">
              <Sparkles className="w-3.5 h-3.5" /> Auto-ajustar relaciones
            </button>
            <button type="button" onClick={() => { setStages(DEFAULT_STAGES.map((s) => ({ ...s, id: newId() }))); setParams(DEFAULT_PARAMS) }} className="btn-secondary text-xs px-3 py-1.5">
              <RotateCcw className="w-3.5 h-3.5" /> Reiniciar
            </button>
          </>
        }
      />

      <div className="grid gap-4 lg:grid-cols-[320px_1fr]">
        {/* Parámetros de la red */}
        <div className="glass-card p-4 space-y-4 h-fit">
          <p className="text-sm font-semibold text-foreground">Red PON</p>
          <div className="flex flex-wrap gap-1.5">
            {Object.entries(PRESETS).map(([key, preset]) => (
              <button key={key} type="button" onClick={() => setParams((p) => ({ ...p, ...preset.values }))} className="btn-secondary text-[11px] px-2 py-1">
                {preset.label}
              </button>
            ))}
          </div>
          <NumberField label="Potencia de salida OLT" value={params.oltPower} onChange={(v) => setParam('oltPower', v)} suffix="dBm" step={0.1} />
          <div>
            <label className="block text-xs font-medium text-foreground mb-1.5">Longitud de onda</label>
            <select
              value={params.wavelength}
              onChange={(e) => {
                const w = WAVELENGTHS.find((x) => x.id === e.target.value)
                if (w) setParams((p) => ({ ...p, wavelength: w.id, dbPerKm: w.dbPerKm }))
              }}
              className="input-field text-sm"
            >
              {WAVELENGTHS.map((w) => <option key={w.id} value={w.id}>{w.label} · {w.dbPerKm} dB/km</option>)}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <NumberField label="Atenuación fibra" value={params.dbPerKm} onChange={(v) => setParam('dbPerKm', v)} suffix="dB/km" step={0.01} min={0} />
            <NumberField label="Conector" value={params.connectorLoss} onChange={(v) => setParam('connectorLoss', v)} suffix="dB" step={0.05} min={0} />
            <NumberField label="Empalme (fusión)" value={params.spliceLoss} onChange={(v) => setParam('spliceLoss', v)} suffix="dB" step={0.01} min={0} />
            <NumberField label="Margen" value={params.margin} onChange={(v) => setParam('margin', v)} suffix="dB" step={0.5} min={0} />
            <NumberField label="Sensibilidad ONT" value={params.ontMin} onChange={(v) => setParam('ontMin', v)} suffix="dBm" step={0.5} />
            <NumberField label="Saturación ONT" value={params.ontMax} onChange={(v) => setParam('ontMax', v)} suffix="dBm" step={0.5} />
          </div>
          <p className="text-[11px] text-muted-foreground">
            Rango aceptable en el cliente: <span className="font-mono text-foreground">{dbm(params.ontMin + params.margin)}</span> a{' '}
            <span className="font-mono text-foreground">{dbm(params.ontMax)}</span>. Se suman 2 conectores en cada acometida (NAP y ONT).
          </p>
        </div>

        <div className="space-y-4 min-w-0">
          <div className="grid grid-cols-2 xl:grid-cols-4 gap-3">
            <Stat label="Clientes" value={clients} hint={`${fed.length} NAP alimentadas`} tone="accent" />
            <Stat label="Peor cliente" value={worst === null ? '—' : dbm(worst)} tone={worst === null ? 'default' : statusOf(worst, params) === 'ok' ? 'good' : statusOf(worst, params) === 'below' ? 'bad' : 'warn'} />
            <Stat label="Mejor cliente" value={best === null ? '—' : dbm(best)} tone={best !== null && best > params.ontMax ? 'warn' : 'default'} />
            <Stat
              label={remaining === null ? 'Fuera de rango' : 'Sobrante al final'}
              value={remaining === null ? outOfRange : dbm(remaining)}
              hint={remaining === null ? 'etapas con cliente sin servicio o saturado' : `${outOfRange} etapa(s) fuera de rango`}
              tone={remaining === null ? (outOfRange ? 'bad' : 'good') : 'default'}
            />
          </div>

          <div className="inline-flex overflow-hidden rounded-lg border border-border/60 text-sm">
            {([['stages', 'Etapas', List], ['topology', 'Topología', Network]] as const).map(([v, label, Icon]) => (
              <button
                key={v}
                type="button"
                onClick={() => setView(v)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 ${view === v ? 'bg-brand-500 text-white' : 'text-muted-foreground hover:text-foreground'}`}
              >
                <Icon className="w-3.5 h-3.5" /> {label}
              </button>
            ))}
          </div>

          {view === 'topology' && (
            <div className="glass-card p-4">
              <Topology results={results} params={params} totalStages={stages.length} onSelect={editStage} />
            </div>
          )}

          {/* Cascada */}
          {view === 'stages' && <div className="space-y-2">
            <div className="glass-card px-4 py-2.5 flex items-center justify-between">
              <span className="text-sm font-semibold text-foreground">OLT</span>
              <span className="font-mono text-sm text-cyan-400">{dbm(params.oltPower)}</span>
            </div>
            {stages.map((stage, i) => {
              const r = results[i]
              return (
                <div key={stage.id} id={`stage-${stage.id}`}>
                  <div className="flex justify-center py-0.5 text-muted-foreground"><ArrowDown className="w-4 h-4" /></div>
                  <div className={`glass-card p-3 space-y-3 ${r ? '' : 'opacity-50'}`}>
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold text-foreground">Etapa {i + 1}</span>
                        <span className="rounded-full bg-secondary px-2 py-0.5 text-[11px] font-mono text-foreground">
                          {stage.ratio === TERMINAL ? 'terminal' : stage.ratio}
                          {stage.napPorts > 0 && ` → 1×${stage.napPorts}`}
                        </span>
                        {r && stage.napPorts > 0 && (
                          <span className={`rounded-full border px-2 py-0.5 text-[11px] ${STATUS_STYLE[r.status].cls}`}>{STATUS_STYLE[r.status].label}</span>
                        )}
                        {!r && <span className="text-[11px] text-muted-foreground">Sin señal: hay una etapa terminal antes.</span>}
                      </div>
                      <button
                        type="button"
                        onClick={() => setStages(stages.filter((s) => s.id !== stage.id))}
                        disabled={stages.length === 1}
                        className="text-muted-foreground hover:text-destructive disabled:opacity-30"
                        aria-label={`Quitar etapa ${i + 1}`}
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-2">
                      <NumberField label="Fibra desde anterior" value={stage.distanceKm} onChange={(v) => updateStage(stage.id, { distanceKm: v })} suffix="km" step={0.1} min={0} />
                      <NumberField label="Empalmes" value={stage.splices} onChange={(v) => updateStage(stage.id, { splices: Math.max(0, Math.round(v)) })} step={1} min={0} />
                      <NumberField label="Conectores" value={stage.connectors} onChange={(v) => updateStage(stage.id, { connectors: Math.max(0, Math.round(v)) })} step={1} min={0} />
                      <div>
                        <label className="block text-xs font-medium text-foreground mb-1.5">Desbalanceado</label>
                        <select value={stage.ratio} onChange={(e) => updateStage(stage.id, { ratio: e.target.value })} className="input-field text-sm font-mono">
                          {UNBALANCED.map((u) => <option key={u.id} value={u.id}>{u.id}</option>)}
                          <option value={TERMINAL}>Terminal (sin tap)</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-foreground mb-1.5">NAP (balanceado)</label>
                        <select value={stage.napPorts} onChange={(e) => updateStage(stage.id, { napPorts: Number(e.target.value) })} className="input-field text-sm font-mono">
                          {Object.keys(BALANCED).map(Number).map((n) => <option key={n} value={n}>{n === 0 ? 'Sin NAP' : `1×${n}`}</option>)}
                        </select>
                      </div>
                      <NumberField label="Acometida" value={Math.round(stage.dropKm * 1000)} onChange={(v) => updateStage(stage.id, { dropKm: v / 1000 })} suffix="m" step={10} min={0} />
                    </div>

                    {r && (
                      <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                        <PowerCell label="Entrada" value={r.input} sub={`tramo −${r.lineLoss.toFixed(2)} dB`} />
                        <PowerCell label={r.ratio ? `Derivación ${r.ratio.tapPct}%` : 'A la NAP'} value={r.tap} sub={r.ratio ? `−${r.ratio.tapLoss} dB` : 'sin desbalanceado'} />
                        <PowerCell
                          label="En el cliente"
                          value={stage.napPorts > 0 ? r.client : null}
                          sub={stage.napPorts > 0 ? `NAP + drop −${r.clientLoss.toFixed(2)} dB` : 'sin NAP'}
                          highlight={stage.napPorts > 0 ? r.status : undefined}
                        />
                        <PowerCell label={r.ratio ? `Pasante ${100 - r.ratio.tapPct}%` : 'Pasante'} value={r.through} sub={r.ratio ? `−${r.ratio.passLoss} dB` : 'fin de la cascada'} />
                      </div>
                    )}
                  </div>
                </div>
              )
            })}
            <button type="button" onClick={addStage} className="btn-secondary w-full justify-center text-xs py-2 mt-2">
              <Plus className="w-3.5 h-3.5" /> Agregar etapa
            </button>
          </div>}

          {/* Tabla de referencia */}
          <div className="glass-card p-4">
            <button type="button" onClick={() => setShowTable((v) => !v)} className="text-sm font-semibold text-foreground">
              {showTable ? '▾' : '▸'} Tabla de pérdidas de referencia
            </button>
            {showTable && (
              <div className="mt-3 grid gap-4 md:grid-cols-2">
                <table className="w-full text-xs font-mono">
                  <thead className="text-muted-foreground">
                    <tr><th className="text-left py-1">Desbalanceado</th><th className="text-right">Derivación</th><th className="text-right">Pasante</th></tr>
                  </thead>
                  <tbody>
                    {UNBALANCED.map((u) => (
                      <tr key={u.id} className="border-t border-border/40">
                        <td className="py-1">{u.id}</td><td className="text-right">{u.tapLoss} dB</td><td className="text-right">{u.passLoss} dB</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <div>
                  <table className="w-full text-xs font-mono">
                    <thead className="text-muted-foreground">
                      <tr><th className="text-left py-1">Balanceado PLC</th><th className="text-right">Pérdida</th></tr>
                    </thead>
                    <tbody>
                      {Object.entries(BALANCED).filter(([n]) => n !== '0').map(([n, loss]) => (
                        <tr key={n} className="border-t border-border/40"><td className="py-1">1×{n}</td><td className="text-right">{loss} dB</td></tr>
                      ))}
                    </tbody>
                  </table>
                  <p className="mt-3 text-[11px] text-muted-foreground">
                    Valores típicos de fabricante, con pérdida en exceso incluida. Compruébalos con la hoja de datos de tus splitters:
                    pueden variar ±0,5 dB.
                  </p>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
