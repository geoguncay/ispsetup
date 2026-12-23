import { apiDetail, errorMessage, hasHttpResponse } from '@/lib/apiError'
/**
 * ChangePlanPanel — «Cambiar de plan» dentro de Gestión masiva.
 * Selección por filtros o por archivo (cédula, plan), destino (un plan, plan por plan o el del
 * archivo) y momento (ahora, con prorrateo, o en el próximo periodo). La vista previa usa la
 * misma lógica que la ejecución; el trabajo corre en segundo plano con progreso y reintento.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { useDepsChanged } from '@/lib/useDepsChanged'
import { useQuery } from '@tanstack/react-query'
import { X, Gauge, Loader2, AlertTriangle, CheckCircle, Download, Upload } from 'lucide-react'
import api from '@/services/api'
import { offeredPlans, type PlanStatus } from '@/lib/plans'
import { downloadCsv } from './csvDownload'
import { readTableFile, type TableData } from './tableFile'

interface ChangePlanPanelProps {
  onClose: () => void
  onBack: () => void
  onSuccess?: () => void
}

interface Option { id: string; name: string }

interface Preview {
  to_change: number
  skipped: number
  adjustments_count: number
  adjustment_total: number
  transitions: { from: string; to: string; count: number }[]
  skipped_reasons: { reason: string; count: number }[]
  items: { name: string; cedula: string; old_plan: string | null; new_plan: string; adjustment: number }[]
  skipped_items: { name: string; cedula: string; reason: string }[]
}

interface Job {
  id: string
  status: 'pending' | 'running' | 'done' | 'failed'
  total: number
  processed: number
  imported_count: number
  failed_count: number
  failures: { name?: string; cedula?: string; error?: string }[]
  error: string | null
}

const money = (n: number) => `${n < 0 ? '-' : ''}$${Math.abs(n).toFixed(2)}`
const norm = (v: string) => v.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim()

export function ChangePlanPanel({ onClose, onBack, onSuccess }: ChangePlanPanelProps) {
  const [source, setSource] = useState<'filters' | 'file'>('filters')
  const [routerId, setRouterId] = useState('')
  const [currentPlanId, setCurrentPlanId] = useState('')
  const [status, setStatus] = useState<'' | 'true' | 'false'>('')
  const [accessMethod, setAccessMethod] = useState('')
  const [search, setSearch] = useState('')

  const [targetKind, setTargetKind] = useState<'single' | 'map'>('single')
  const [singlePlan, setSinglePlan] = useState('')
  const [planMap, setPlanMap] = useState<Record<string, string>>({})

  const [fileName, setFileName] = useState('')
  const [fileTable, setFileTable] = useState<TableData | null>(null)
  const [cedulaCol, setCedulaCol] = useState('')
  const [planCol, setPlanCol] = useState('')

  const [apply, setApply] = useState<'immediate' | 'next_period'>('immediate')

  const [preview, setPreview] = useState<Preview | null>(null)
  const [previewing, setPreviewing] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [job, setJob] = useState<Job | null>(null)
  const [starting, setStarting] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [showSkipped, setShowSkipped] = useState(false)

  const previewSeq = useRef(0)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  const { data: routers = [] } = useQuery<Option[]>({
    queryKey: ['routers-import-dropdown'],
    queryFn: async () => (await api.get('/routers')).data,
  })
  const { data: plans = [] } = useQuery<(Option & { status?: PlanStatus | null })[]>({
    queryKey: ['plans-import-dropdown'],
    queryFn: async () => (await api.get('/plans')).data,
  })
  // Destinos posibles: no se mueve a nadie a un plan descontinuado (este panel es de administradores).
  const targetPlans = useMemo(() => offeredPlans(plans, { isAdmin: true }), [plans])

  const spec = useMemo(() => {
    const selection = {
      router_id: routerId || undefined,
      plan_id: currentPlanId || undefined,
      active: status === '' ? undefined : status === 'true',
      access_method: accessMethod || undefined,
      search: search.trim() || undefined,
    }
    if (source === 'file') {
      if (!fileTable || !cedulaCol || !planCol) return null
      const ci = fileTable.headers.indexOf(cedulaCol)
      const pi = fileTable.headers.indexOf(planCol)
      const rows = fileTable.rows.map(r => ({ cedula: (r[ci] ?? '').trim(), plan: (r[pi] ?? '').trim() })).filter(r => r.cedula)
      return rows.length ? { selection, target: { kind: 'file', rows }, apply } : null
    }
    if (targetKind === 'single') {
      return singlePlan ? { selection, target: { kind: 'single', plan_id: singlePlan }, apply } : null
    }
    const plan_map = Object.fromEntries(Object.entries(planMap).filter(([, v]) => v))
    return Object.keys(plan_map).length ? { selection, target: { kind: 'map', plan_map }, apply } : null
  }, [source, routerId, currentPlanId, status, accessMethod, search, targetKind, singlePlan, planMap, fileTable, cedulaCol, planCol, apply])

  // Vista previa automática, con debounce, cada vez que cambia algo
  // El reinicio se hace durante el render; el efecto solo programa la consulta.
  const specChanged = useDepsChanged([spec, job])
  if (specChanged) {
    setConfirming(false)
    if (!spec || job) { setPreview(null); setPreviewing(false) }
    else setPreviewing(true)
  }

  useEffect(() => {
    if (!spec || job) return
    const seq = ++previewSeq.current
    const timer = setTimeout(async () => {
      try {
        const { data } = await api.post('/clients/bulk/plan-change/preview', spec, { timeout: 120_000 })
        if (seq !== previewSeq.current) return
        setPreview(data)
        setErrorMsg(null)
      } catch (err: unknown) {
        if (seq !== previewSeq.current) return
        setPreview(null)
        setErrorMsg(apiDetail(err) ?? 'No se pudo calcular la vista previa.')
      } finally {
        if (seq === previewSeq.current) setPreviewing(false)
      }
    }, 500)
    return () => clearTimeout(timer)
  }, [spec, job])

  const handleFile = async (file: File) => {
    setErrorMsg(null)
    try {
      const table = await readTableFile(file)
      if (!table.rows.length) { setErrorMsg('El archivo solo tiene encabezados.'); return }
      const find = (aliases: string[]) => table.headers.find(h => aliases.includes(norm(h))) ?? ''
      setFileName(file.name)
      setFileTable(table)
      setCedulaCol(find(['cedula', 'ruc', 'identificacion', 'cedula/ruc']))
      setPlanCol(find(['plan', 'plan nuevo', 'plan_nuevo', 'nuevo plan', 'plan destino']))
    } catch (err: unknown) {
      setErrorMsg(errorMessage(err) ?? 'Error inesperado.')
    }
  }

  const pollJob = async (jobId: string) => {
    let networkFailures = 0
    while (alive.current) {
      await new Promise(r => setTimeout(r, 1500))
      try {
        const { data } = await api.get<Job>(`/clients/import/jobs/${jobId}`)
        networkFailures = 0
        if (!alive.current) return
        setJob(data)
        if (data.status === 'done' || data.status === 'failed') { onSuccess?.(); return }
      } catch (err: unknown) {
        if (hasHttpResponse(err) || ++networkFailures >= 5) {
          setErrorMsg('Se perdió el seguimiento. La operación continúa en el servidor: revísala en «Actividad reciente».')
          return
        }
      }
    }
  }

  const start = async (url: string, body?: unknown) => {
    setStarting(true)
    setErrorMsg(null)
    try {
      const { data } = await api.post<Job>(url, body)
      setJob(data)
      setConfirming(false)
      void pollJob(data.id)
    } catch (err: unknown) {
      setErrorMsg(apiDetail(err) ?? 'No se pudo iniciar el cambio de plan.')
    } finally {
      setStarting(false)
    }
  }

  const running = job?.status === 'pending' || job?.status === 'running'
  const pct = job?.total ? Math.round((job.processed / job.total) * 100) : 0
  const field = 'flex flex-col gap-1 text-xs font-semibold text-foreground'
  const choice = (on: boolean) =>
    `flex items-start gap-2 p-3 rounded-lg border cursor-pointer select-none text-xs ${on ? 'bg-brand-500/15 border-brand-500/50' : 'bg-secondary/30 border-border/40'}`

  return (
    <div className="glass-card w-full max-w-5xl shadow-2xl relative flex flex-col max-h-[92vh]">
      <div className="flex items-center justify-between p-5 border-b border-border">
        <h3 className="text-lg font-bold text-foreground flex items-center gap-2">
          <button onClick={onBack} className="text-sm bg-secondary hover:bg-primary-foreground rounded-sm font-semibold text-brand-400 cursor-pointer p-2 mr-1">← Gestión masiva</button>
          <Gauge className="w-5 h-5 text-brand-400" />
          Cambiar de plan
        </h3>
        <button onClick={onClose} className="p-1 text-muted-foreground hover:text-foreground hover:bg-secondary/50 rounded-lg transition-all cursor-pointer" aria-label="Cerrar">
          <X className="w-4 h-4" />
        </button>
      </div>

      {errorMsg && (
        <div className="mx-6 mt-4 p-3 bg-red-500/10 border border-red-500/25 rounded-lg text-red-400 text-xs font-semibold flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{errorMsg}</span>
        </div>
      )}

      <div className="flex-1 overflow-y-auto p-6 space-y-6">
        {job ? (
          <div className="space-y-5 py-2">
            {running ? (
              <div className="space-y-2">
                <div className="flex justify-between text-xs text-muted-foreground">
                  <span className="flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin text-brand-400" /> Aplicando el cambio de plan en segundo plano… puedes cerrar esta ventana; el avance queda en «Actividad».</span>
                  <span className="font-mono">{job.processed} / {job.total}</span>
                </div>
                <div className="h-2 rounded-full bg-secondary/50 overflow-hidden">
                  <div className="h-full bg-emerald-500 transition-all duration-500" style={{ width: `${pct}%` }} />
                </div>
              </div>
            ) : (
              <div className="text-center space-y-4">
                <div className={`mx-auto w-14 h-14 rounded-full flex items-center justify-center border ${job.status === 'failed' || job.failed_count > 0 ? 'bg-amber-500/10 text-amber-400 border-amber-500/20' : 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'}`}>
                  {job.status === 'failed' ? <AlertTriangle className="w-7 h-7" /> : <CheckCircle className="w-7 h-7" />}
                </div>
                <h4 className="text-xl font-bold text-foreground">{job.status === 'failed' ? 'La operación falló' : 'Cambio de plan finalizado'}</h4>
                {job.error && <p className="text-sm text-red-400">{job.error}</p>}
                <div className="grid grid-cols-2 gap-4 max-w-sm mx-auto">
                  <div className="p-4 bg-emerald-500/5 border border-emerald-500/20 rounded-xl">
                    <span className="block text-2xl font-bold text-emerald-400 font-mono">{job.imported_count}</span>
                    <span className="text-xs text-muted-foreground">{apply === 'next_period' ? 'Programados' : 'Cambiados'}</span>
                  </div>
                  <div className="p-4 bg-secondary/30 border border-border/40 rounded-xl">
                    <span className="block text-2xl font-bold text-red-400 font-mono">{job.failed_count}</span>
                    <span className="text-xs text-muted-foreground">Fallidos</span>
                  </div>
                </div>
                {job.failures.length > 0 && (
                  <div className="text-left space-y-2">
                    <div className="flex items-center justify-between">
                      <p className="text-xs font-bold text-foreground">Clientes que no cambiaron (conservan su plan actual)</p>
                      <div className="flex gap-2">
                        <button type="button" onClick={() => downloadCsv('cambio_de_plan_fallidos.csv', [['nombre', 'cedula', 'motivo'], ...job.failures.map(f => [f.name ?? '', f.cedula ?? '', f.error ?? ''])])} className="btn-secondary px-3 py-1.5 text-xs flex items-center gap-1 cursor-pointer">
                          <Download className="w-3 h-3" /> Descargar
                        </button>
                        <button type="button" disabled={starting} onClick={() => start(`/clients/bulk/plan-change/jobs/${job.id}/retry`)} className="btn-primary px-3 py-1.5 text-xs flex items-center gap-1 cursor-pointer disabled:opacity-50">
                          {starting && <Loader2 className="w-3 h-3 animate-spin" />} Reintentar solo los fallidos
                        </button>
                      </div>
                    </div>
                    <div className="border border-border/60 rounded-xl max-h-52 overflow-y-auto">
                      <table className="w-full text-xs">
                        <tbody className="divide-y divide-border/30">
                          {job.failures.map((f, i) => (
                            <tr key={i}>
                              <td className="p-2.5 font-semibold text-foreground">{f.name || '—'}</td>
                              <td className="p-2.5 font-mono text-muted-foreground">{f.cedula || '—'}</td>
                              <td className="p-2.5 text-red-400">{f.error}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
                <button onClick={onClose} className="btn-primary px-8 py-2">Cerrar</button>
              </div>
            )}
          </div>
        ) : (
          <>
            {/* 1. Qué clientes */}
            <section className="space-y-3">
              <h4 className="text-xs font-bold text-muted-foreground uppercase tracking-wider">1 · ¿Qué clientes?</h4>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <label className={choice(source === 'filters')}>
                  <input type="radio" name="cp-source" checked={source === 'filters'} onChange={() => setSource('filters')} className="mt-0.5 accent-brand-500" />
                  <span><span className="font-semibold text-foreground block">Por filtros</span><span className="text-muted-foreground">Router, plan actual, estado, tipo o búsqueda.</span></span>
                </label>
                <label className={choice(source === 'file')}>
                  <input type="radio" name="cp-source" checked={source === 'file'} onChange={() => setSource('file')} className="mt-0.5 accent-brand-500" />
                  <span><span className="font-semibold text-foreground block">Desde un archivo</span><span className="text-muted-foreground">Excel o CSV con la cédula y el plan nuevo de cada cliente.</span></span>
                </label>
              </div>

              {source === 'filters' ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                  <label className={field}>Router
                    <select value={routerId} onChange={e => setRouterId(e.target.value)} className="input-field text-xs cursor-pointer">
                      <option value="">Todos</option>
                      {routers.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
                    </select>
                  </label>
                  <label className={field}>Plan actual
                    <select value={currentPlanId} onChange={e => setCurrentPlanId(e.target.value)} className="input-field text-xs cursor-pointer">
                      <option value="">Todos</option>
                      {plans.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                  </label>
                  <label className={field}>Estado
                    <select value={status} onChange={e => setStatus(e.target.value as '' | 'true' | 'false')} className="input-field text-xs cursor-pointer">
                      <option value="">Todos</option>
                      <option value="true">Activos</option>
                      <option value="false">Inactivos / suspendidos</option>
                    </select>
                  </label>
                  <label className={field}>Tipo
                    <select value={accessMethod} onChange={e => setAccessMethod(e.target.value)} className="input-field text-xs cursor-pointer">
                      <option value="">Todos</option>
                      <option value="static">IP estática</option>
                      <option value="pppoe">PPPoE</option>
                    </select>
                  </label>
                  <label className={field}>Buscar
                    <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Nombre, cédula o teléfono" className="input-field text-xs" />
                  </label>
                </div>
              ) : (
                <div className="space-y-3">
                  <label className="relative flex items-center justify-center gap-2 h-24 border-2 border-dashed border-border/80 rounded-xl hover:border-brand-500/50 bg-secondary/10 cursor-pointer text-sm">
                    <input type="file" accept=".csv,.xlsx,.txt" className="absolute inset-0 opacity-0 cursor-pointer w-full h-full" onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void handleFile(f) }} />
                    <Upload className="w-5 h-5 text-muted-foreground" />
                    <span className="font-semibold text-foreground">{fileName || 'Arrastra o selecciona el archivo'}</span>
                    {fileTable && <span className="text-xs text-muted-foreground">· {fileTable.rows.length} filas</span>}
                  </label>
                  {fileTable && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <label className={field}>Columna de cédula
                        <select value={cedulaCol} onChange={e => setCedulaCol(e.target.value)} className="input-field text-xs cursor-pointer">
                          <option value="">-- Seleccionar --</option>
                          {fileTable.headers.map(h => <option key={h} value={h}>{h}</option>)}
                        </select>
                      </label>
                      <label className={field}>Columna del plan nuevo (nombre)
                        <select value={planCol} onChange={e => setPlanCol(e.target.value)} className="input-field text-xs cursor-pointer">
                          <option value="">-- Seleccionar --</option>
                          {fileTable.headers.map(h => <option key={h} value={h}>{h}</option>)}
                        </select>
                      </label>
                    </div>
                  )}
                </div>
              )}
            </section>

            {/* 2. A qué plan (solo por filtros) */}
            {source === 'filters' && (
              <section className="space-y-3">
                <h4 className="text-xs font-bold text-muted-foreground uppercase tracking-wider">2 · ¿A qué plan?</h4>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <label className={choice(targetKind === 'single')}>
                    <input type="radio" name="cp-target" checked={targetKind === 'single'} onChange={() => setTargetKind('single')} className="mt-0.5 accent-brand-500" />
                    <span><span className="font-semibold text-foreground block">Un plan para todos</span><span className="text-muted-foreground">Todos los clientes seleccionados pasan al mismo plan.</span></span>
                  </label>
                  <label className={choice(targetKind === 'map')}>
                    <input type="radio" name="cp-target" checked={targetKind === 'map'} onChange={() => setTargetKind('map')} className="mt-0.5 accent-brand-500" />
                    <span><span className="font-semibold text-foreground block">Plan por plan</span><span className="text-muted-foreground">Cada plan actual pasa a un plan distinto (p. ej. 20 Mbps a 30 Mbps).</span></span>
                  </label>
                </div>
                {targetKind === 'single' ? (
                  <label className={`${field} max-w-sm`}>Plan nuevo
                    <select value={singlePlan} onChange={e => setSinglePlan(e.target.value)} className="input-field text-xs cursor-pointer">
                      <option value="">-- Elegir plan --</option>
                      {targetPlans.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                  </label>
                ) : (
                  <div className="border border-border/60 rounded-xl divide-y divide-border/30">
                    {[{ id: 'none', name: 'Sin plan' }, ...plans].map(p => (
                      <div key={p.id} className="flex items-center justify-between gap-3 p-2.5 text-xs">
                        <span className="text-foreground">Si tiene <span className="font-semibold">{p.name}</span></span>
                        <select value={planMap[p.id] ?? ''} onChange={e => setPlanMap(m => ({ ...m, [p.id]: e.target.value }))} className="input-field w-64 text-xs cursor-pointer">
                          <option value="">No cambiar</option>
                          {targetPlans.filter(x => x.id !== p.id).map(x => <option key={x.id} value={x.id}>Pasar a {x.name}</option>)}
                        </select>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            )}

            {/* 3. Cuándo */}
            <section className="space-y-3">
              <h4 className="text-xs font-bold text-muted-foreground uppercase tracking-wider">{source === 'filters' ? '3' : '2'} · ¿Cuándo?</h4>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <label className={choice(apply === 'immediate')}>
                  <input type="radio" name="cp-apply" checked={apply === 'immediate'} onChange={() => setApply('immediate')} className="mt-0.5 accent-brand-500" />
                  <span><span className="font-semibold text-foreground block">Ahora</span><span className="text-muted-foreground">Cambia la velocidad en el router y genera una factura de ajuste prorrateada por los días restantes del período. No incluye clientes suspendidos.</span></span>
                </label>
                <label className={choice(apply === 'next_period')}>
                  <input type="radio" name="cp-apply" checked={apply === 'next_period'} onChange={() => setApply('next_period')} className="mt-0.5 accent-brand-500" />
                  <span><span className="font-semibold text-foreground block">En el próximo período</span><span className="text-muted-foreground">Conservan su plan hasta la próxima factura mensual, sin prorrateo. Requiere que ya tengan un plan activo.</span></span>
                </label>
              </div>
            </section>

            {/* Vista previa */}
            <section className="space-y-3">
              <h4 className="text-xs font-bold text-muted-foreground uppercase tracking-wider flex items-center gap-2">
                Vista previa {previewing && <Loader2 className="w-3 h-3 animate-spin" />}
              </h4>
              {!spec ? (
                <p className="text-xs text-muted-foreground">Completa la selección y el plan destino para ver qué cambiaría.</p>
              ) : !preview ? (
                !previewing && <p className="text-xs text-muted-foreground">Sin resultados.</p>
              ) : (
                <>
                  <div className="grid grid-cols-3 gap-3">
                    <div className="p-3 bg-emerald-500/5 border border-emerald-500/20 rounded-xl text-center">
                      <span className="block text-xl font-bold text-emerald-400 font-mono">{preview.to_change}</span>
                      <span className="text-[11px] text-muted-foreground">{apply === 'next_period' ? 'Se programarán' : 'Se cambiarán'}</span>
                    </div>
                    <div className={`p-3 border rounded-xl text-center ${preview.skipped ? 'bg-amber-500/5 border-amber-500/20' : 'bg-secondary/20 border-border/30'}`}>
                      <span className={`block text-xl font-bold font-mono ${preview.skipped ? 'text-amber-400' : 'text-muted-foreground'}`}>{preview.skipped}</span>
                      <span className="text-[11px] text-muted-foreground">Se omiten</span>
                    </div>
                    <div className="p-3 bg-secondary/20 border border-border/30 rounded-xl text-center">
                      <span className="block text-xl font-bold font-mono text-foreground">{apply === 'immediate' ? money(preview.adjustment_total) : '—'}</span>
                      <span className="text-[11px] text-muted-foreground">{apply === 'immediate' ? `${preview.adjustments_count} factura(s) de ajuste (neto)` : 'Sin ajuste'}</span>
                    </div>
                  </div>

                  {preview.transitions.length > 0 && (
                    <div className="text-xs space-y-1">
                      {preview.transitions.map((t, i) => (
                        <p key={i} className="text-foreground"><span className="font-mono font-bold">{t.count}</span> · {t.from} <span className="text-muted-foreground">→</span> {t.to}</p>
                      ))}
                    </div>
                  )}

                  {preview.skipped_reasons.length > 0 && (
                    <div className="text-xs text-amber-300 space-y-0.5">
                      {preview.skipped_reasons.map((r, i) => <p key={i}><span className="font-mono font-bold">{r.count}</span> omitidos: {r.reason}</p>)}
                      <button type="button" onClick={() => setShowSkipped(v => !v)} className="text-brand-400 hover:underline cursor-pointer">{showSkipped ? 'Ocultar omitidos' : 'Ver omitidos'}</button>
                    </div>
                  )}
                  {showSkipped && (
                    <div className="border border-border/60 rounded-xl max-h-40 overflow-y-auto">
                      <table className="w-full text-xs"><tbody className="divide-y divide-border/30">
                        {preview.skipped_items.map((s, i) => (
                          <tr key={i}><td className="p-2 font-semibold text-foreground">{s.name || '—'}</td><td className="p-2 font-mono text-muted-foreground">{s.cedula}</td><td className="p-2 text-amber-300">{s.reason}</td></tr>
                        ))}
                      </tbody></table>
                    </div>
                  )}

                  {preview.items.length > 0 && (
                    <div className="border border-border/60 rounded-xl overflow-hidden">
                      <div className="max-h-[28vh] overflow-y-auto">
                        <table className="w-full text-xs text-left">
                          <thead className="bg-secondary border-b border-border/60 text-muted-foreground uppercase font-bold text-[10px] sticky top-0">
                            <tr><th className="p-2.5">Cliente</th><th className="p-2.5">Cédula</th><th className="p-2.5">Plan actual</th><th className="p-2.5">Plan nuevo</th>{apply === 'immediate' && <th className="p-2.5 text-right">Ajuste</th>}</tr>
                          </thead>
                          <tbody className="divide-y divide-border/30">
                            {preview.items.map((it, i) => (
                              <tr key={i}>
                                <td className="p-2.5 font-semibold text-foreground">{it.name}</td>
                                <td className="p-2.5 font-mono text-muted-foreground">{it.cedula}</td>
                                <td className="p-2.5">{it.old_plan ?? 'Sin plan'}</td>
                                <td className="p-2.5 text-emerald-400">{it.new_plan}</td>
                                {apply === 'immediate' && <td className="p-2.5 text-right font-mono">{it.adjustment ? money(it.adjustment) : '—'}</td>}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      {preview.to_change > preview.items.length && (
                        <p className="p-2 text-[11px] text-muted-foreground text-center border-t border-border/40">Mostrando {preview.items.length} de {preview.to_change}.</p>
                      )}
                    </div>
                  )}
                </>
              )}
            </section>
          </>
        )}
      </div>

      {!job && (
        <div className="p-5 border-t border-border space-y-3">
          {confirming && preview && (
            <div className="flex items-start gap-2 p-3 bg-amber-500/5 border border-amber-500/30 rounded-lg text-xs text-amber-200">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                {apply === 'immediate'
                  ? <>Se cambiará el plan de <b>{preview.to_change}</b> cliente(s) <b>ahora</b>, se actualizará su velocidad en el router y se generarán <b>{preview.adjustments_count}</b> factura(s) de ajuste (neto {money(preview.adjustment_total)}).</>
                  : <>Se programará el cambio de plan de <b>{preview.to_change}</b> cliente(s) para su <b>próximo período</b> de facturación.</>}
                {' '}Los que fallen conservan su plan actual y podrás reintentarlos.
              </span>
            </div>
          )}
          <div className="flex items-center justify-between gap-3">
            <button onClick={onBack} className="btn-secondary px-4 py-2">Volver</button>
            {confirming ? (
              <div className="flex gap-2">
                <button onClick={() => setConfirming(false)} className="btn-secondary px-4 py-2">Cancelar</button>
                <button onClick={() => spec && start('/clients/bulk/plan-change/jobs', spec)} disabled={starting} className="btn-primary bg-emerald-600 hover:bg-emerald-700 px-6 py-2 flex items-center gap-1.5 disabled:opacity-50">
                  {starting ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle className="w-4 h-4" />} Confirmar
                </button>
              </div>
            ) : (
              <button onClick={() => setConfirming(true)} disabled={!preview || previewing || preview.to_change === 0} className="btn-primary px-6 py-2 flex items-center gap-1.5 disabled:opacity-50">
                <Gauge className="w-4 h-4" /> {apply === 'next_period' ? 'Programar' : 'Cambiar plan de'} {preview?.to_change ?? 0} cliente{preview?.to_change === 1 ? '' : 's'}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
