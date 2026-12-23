import { apiDetail, errorMessage, hasHttpResponse } from '@/lib/apiError'
/**
 * FullImportPanel — «Importación completa» dentro de Gestión masiva (solo administradores).
 * Lee un archivo de la exportación completa (tal cual o editado), muestra «Antes → Después» por cliente
 * y aplica solo los grupos de cambios que el usuario autoriza. Nunca borra clientes.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { useDepsChanged } from '@/lib/useDepsChanged'
import { X, FileSpreadsheet, Loader2, AlertTriangle, CheckCircle, Download, Upload } from 'lucide-react'
import api from '@/services/api'
import { downloadCsv } from './csvDownload'
import { readTableFile, type TableData } from './tableFile'

interface FullImportPanelProps {
  onClose: () => void
  onBack: () => void
  onSuccess?: () => void
}

type Group = 'create' | 'contact' | 'billing' | 'plan' | 'router'

interface Change { group: Group; field: string; label: string; before: string; after: string }
interface PreviewItem { kind: 'create' | 'update'; row: number; name: string; cedula: string; changes: Change[] }
interface Preview {
  group_counts: Record<Group, number>
  to_apply: number
  unchanged: number
  errors: { row: number; name: string; cedula: string; reason: string }[]
  unsupported: { name: string; cedula: string; label: string; before: string; after: string }[]
  unsupported_count: number
  items: PreviewItem[]
}
interface Job {
  id: string
  status: 'pending' | 'running' | 'done' | 'failed'
  total: number
  processed: number
  imported_count: number
  updated_count: number
  failed_count: number
  sync_pending_count: number
  failures: { name?: string; cedula?: string; row?: number; error?: string }[]
  error: string | null
}

const GROUP_INFO: { key: Group; label: string; hint: string }[] = [
  { key: 'create', label: 'Clientes nuevos', hint: 'Cédulas que no existen: se crean con todos sus datos.' },
  { key: 'contact', label: 'Contacto', hint: 'Nombres, teléfono, dirección, email, coordenadas y medio.' },
  { key: 'billing', label: 'Facturación', hint: 'Inicio, día de período y tipo de facturación.' },
  { key: 'plan', label: 'Plan', hint: 'Misma lógica que el cambio de plan (con ajuste y sincronización).' },
  { key: 'router', label: 'Router y red', hint: 'Misma lógica que la migración: crea en el destino y luego quita del origen.' },
]

export function FullImportPanel({ onClose, onBack, onSuccess }: FullImportPanelProps) {
  const [fileName, setFileName] = useState('')
  const [table, setTable] = useState<TableData | null>(null)
  const [groups, setGroups] = useState<Group[]>(['create', 'contact', 'billing', 'plan', 'router'])
  const [planApply, setPlanApply] = useState<'immediate' | 'next_period'>('immediate')
  const [preview, setPreview] = useState<Preview | null>(null)
  const [previewing, setPreviewing] = useState(false)
  const [understood, setUnderstood] = useState(false)
  const [job, setJob] = useState<Job | null>(null)
  const [starting, setStarting] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [onlyShow, setOnlyShow] = useState<'all' | Group>('all')

  const seq = useRef(0)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  const rows = useMemo(() => table?.rows.map(r => Object.fromEntries(table.headers.map((h, i) => [h, r[i] ?? '']))) ?? [], [table])

  // El reinicio se hace durante el render; el efecto solo programa la consulta.
  const rowsChanged = useDepsChanged([rows, groups, planApply, job])
  if (rowsChanged) {
    setUnderstood(false)
    if (!rows.length || job) { setPreview(null); setPreviewing(false) }
    else setPreviewing(true)
  }

  useEffect(() => {
    if (!rows.length || job) return
    const n = ++seq.current
    const t = setTimeout(async () => {
      try {
        const { data } = await api.post('/clients/bulk/full-import/preview', { rows, groups, plan_apply: planApply }, { timeout: 180_000 })
        if (n !== seq.current) return
        setPreview(data); setErrorMsg(null)
      } catch (err: unknown) {
        if (n !== seq.current) return
        setPreview(null)
        setErrorMsg(typeof apiDetail(err) === 'string' ? apiDetail(err) : 'No se pudo comparar el archivo.')
      } finally {
        if (n === seq.current) setPreviewing(false)
      }
    }, 400)
    return () => clearTimeout(t)
  }, [rows, groups, planApply, job])

  const handleFile = async (file: File) => {
    setErrorMsg(null)
    try {
      const t = await readTableFile(file)
      if (!t.rows.length) { setErrorMsg('El archivo solo tiene encabezados.'); return }
      setFileName(file.name); setTable(t)
    } catch (err: unknown) { setErrorMsg(errorMessage(err) ?? 'Error inesperado.') }
  }

  const toggle = (g: Group) => setGroups(cur => cur.includes(g) ? cur.filter(x => x !== g) : [...cur, g])

  const poll = async (id: string) => {
    let fails = 0
    while (alive.current) {
      await new Promise(r => setTimeout(r, 1500))
      try {
        const { data } = await api.get<Job>(`/clients/import/jobs/${id}`)
        fails = 0
        if (!alive.current) return
        setJob(data)
        if (data.status === 'done' || data.status === 'failed') { onSuccess?.(); return }
      } catch (err: unknown) {
        if (hasHttpResponse(err) || ++fails >= 5) { setErrorMsg('Se perdió el seguimiento. La operación continúa en el servidor: revísala en «Actividad reciente».'); return }
      }
    }
  }

  const start = async () => {
    setStarting(true); setErrorMsg(null)
    try {
      const { data } = await api.post<Job>('/clients/bulk/full-import/jobs', { rows, groups, plan_apply: planApply }, { timeout: 180_000 })
      setJob(data); void poll(data.id)
    } catch (err: unknown) {
      setErrorMsg(typeof apiDetail(err) === 'string' ? apiDetail(err) : 'No se pudo iniciar la importación.')
    } finally { setStarting(false) }
  }

  const running = job?.status === 'pending' || job?.status === 'running'
  const pct = job?.total ? Math.round((job.processed / job.total) * 100) : 0
  const shown = (preview?.items ?? []).filter(i => onlyShow === 'all' || (onlyShow === 'create' ? i.kind === 'create' : i.changes.some(c => c.group === onlyShow)))
  const needsConfirm = groups.includes('plan') || groups.includes('router')

  return (
    <div className="glass-card w-full max-w-5xl shadow-2xl relative flex flex-col max-h-[92vh]">
      <div className="flex items-center justify-between p-5 border-b border-border">
        <h3 className="text-lg font-bold text-foreground flex items-center gap-2">
          <button onClick={onBack} className="text-sm bg-secondary hover:bg-primary-foreground rounded-sm font-semibold text-brand-400 cursor-pointer p-2 mr-1">← Gestión masiva</button>
          <FileSpreadsheet className="w-5 h-5 text-brand-400" />
          Importación completa
        </h3>
        <button onClick={onClose} className="p-1 text-muted-foreground hover:text-foreground hover:bg-secondary/50 rounded-lg transition-all cursor-pointer" aria-label="Cerrar"><X className="w-4 h-4" /></button>
      </div>

      {errorMsg && (
        <div className="mx-6 mt-4 p-3 bg-red-500/10 border border-red-500/25 rounded-lg text-red-400 text-xs font-semibold flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" /><span>{errorMsg}</span>
        </div>
      )}

      <div className="flex-1 overflow-y-auto p-6 space-y-6">
        {job ? (
          <div className="space-y-5 py-2">
            {running ? (
              <div className="space-y-2">
                <div className="flex justify-between text-xs text-muted-foreground">
                  <span className="flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin text-brand-400" /> Importando en segundo plano… puedes cerrar esta ventana; el avance queda en «Actividad».</span>
                  <span className="font-mono">{job.processed} / {job.total}</span>
                </div>
                <div className="h-2 rounded-full bg-secondary/50 overflow-hidden"><div className="h-full bg-emerald-500 transition-all duration-500" style={{ width: `${pct}%` }} /></div>
              </div>
            ) : (
              <div className="text-center space-y-4">
                <div className={`mx-auto w-14 h-14 rounded-full flex items-center justify-center border ${job.status === 'failed' || job.failed_count > 0 ? 'bg-amber-500/10 text-amber-400 border-amber-500/20' : 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'}`}>
                  {job.status === 'failed' ? <AlertTriangle className="w-7 h-7" /> : <CheckCircle className="w-7 h-7" />}
                </div>
                <h4 className="text-xl font-bold text-foreground">{job.status === 'failed' ? 'La importación falló' : 'Importación finalizada'}</h4>
                {job.error && <p className="text-sm text-red-400">{job.error}</p>}
                <div className="grid grid-cols-3 gap-4 max-w-md mx-auto">
                  <div className="p-4 bg-emerald-500/5 border border-emerald-500/20 rounded-xl"><span className="block text-2xl font-bold text-emerald-400 font-mono">{job.imported_count}</span><span className="text-xs text-muted-foreground">Creados</span></div>
                  <div className="p-4 bg-brand-500/5 border border-brand-500/20 rounded-xl"><span className="block text-2xl font-bold text-brand-400 font-mono">{job.updated_count}</span><span className="text-xs text-muted-foreground">Actualizados</span></div>
                  <div className="p-4 bg-secondary/30 border border-border/40 rounded-xl"><span className="block text-2xl font-bold text-red-400 font-mono">{job.failed_count}</span><span className="text-xs text-muted-foreground">Fallidos</span></div>
                </div>
                {job.sync_pending_count > 0 && <p className="text-xs text-amber-300">{job.sync_pending_count} baja(s) en el router de origen quedaron pendientes y se reintentan solas (router → Sync Pendiente).</p>}
                {job.failures.length > 0 && (
                  <div className="text-left space-y-2">
                    <div className="flex items-center justify-between">
                      <p className="text-xs font-bold text-foreground">Filas con error (corrige el archivo y vuelve a importarlo: lo ya aplicado se omite solo)</p>
                      <button type="button" onClick={() => downloadCsv('importacion_completa_fallidos.csv', [['fila', 'nombre', 'cedula', 'motivo'], ...job.failures.map(f => [String(f.row ?? ''), f.name ?? '', f.cedula ?? '', f.error ?? ''])])} className="btn-secondary px-3 py-1.5 text-xs flex items-center gap-1 cursor-pointer"><Download className="w-3 h-3" /> Descargar</button>
                    </div>
                    <div className="border border-border/60 rounded-xl max-h-52 overflow-y-auto">
                      <table className="w-full text-xs"><tbody className="divide-y divide-border/30">
                        {job.failures.map((f, i) => (<tr key={i}><td className="p-2.5 font-semibold text-foreground">{f.name || '—'}</td><td className="p-2.5 font-mono text-muted-foreground">{f.cedula || '—'}</td><td className="p-2.5 text-red-400">{f.error}</td></tr>))}
                      </tbody></table>
                    </div>
                  </div>
                )}
                <button onClick={onClose} className="btn-primary px-8 py-2">Cerrar</button>
              </div>
            )}
          </div>
        ) : (
          <>
            <section className="space-y-3">
              <h4 className="text-xs font-bold text-muted-foreground uppercase tracking-wider">1 · Archivo</h4>
              <label className="relative flex items-center justify-center gap-2 h-20 border-2 border-dashed border-border/80 rounded-xl hover:border-brand-500/50 bg-secondary/10 cursor-pointer text-sm">
                <input type="file" accept=".csv,.xlsx,.txt" className="absolute inset-0 opacity-0 cursor-pointer w-full h-full" onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void handleFile(f) }} />
                <Upload className="w-5 h-5 text-muted-foreground" />
                <span className="font-semibold text-foreground">{fileName || 'Selecciona el Excel/CSV de la exportación completa (puedes editarlo antes)'}</span>
                {table && <span className="text-xs text-muted-foreground">· {table.rows.length} filas</span>}
              </label>
              <p className="text-[11px] text-muted-foreground">Se reconoce por <b>id</b> o, si no viene, por <b>cédula</b>. Una celda vacía significa «sin cambio». Nunca se borran clientes ni se tocan los que no están en el archivo.</p>
            </section>

            {table && (
              <section className="space-y-3">
                <h4 className="text-xs font-bold text-muted-foreground uppercase tracking-wider">2 · ¿Qué cambios aplicar?</h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {GROUP_INFO.map(g => (
                    <label key={g.key} className={`flex items-start gap-2 p-3 rounded-lg border cursor-pointer select-none text-xs ${groups.includes(g.key) ? 'bg-brand-500/15 border-brand-500/50' : 'bg-secondary/30 border-border/40'}`}>
                      <input type="checkbox" checked={groups.includes(g.key)} onChange={() => toggle(g.key)} className="mt-0.5 accent-brand-500" />
                      <span>
                        <span className="font-semibold text-foreground block">{g.label} {preview && <span className="font-mono text-brand-400">({preview.group_counts[g.key]})</span>}</span>
                        <span className="text-muted-foreground">{g.hint}</span>
                      </span>
                    </label>
                  ))}
                </div>
                {groups.includes('plan') && (
                  <label className="flex items-center gap-2 text-xs font-semibold text-foreground">Cambios de plan:
                    <select value={planApply} onChange={e => setPlanApply(e.target.value as 'immediate' | 'next_period')} className="input-field text-xs cursor-pointer">
                      <option value="immediate">Ahora (con ajuste prorrateado)</option>
                      <option value="next_period">En el próximo período</option>
                    </select>
                  </label>
                )}
              </section>
            )}

            {table && (
              <section className="space-y-3">
                <h4 className="text-xs font-bold text-muted-foreground uppercase tracking-wider flex items-center gap-2">Vista previa «Antes → Después» {previewing && <Loader2 className="w-3 h-3 animate-spin" />}</h4>
                {preview && (
                  <>
                    <div className="grid grid-cols-3 gap-3">
                      <div className="p-3 bg-emerald-500/5 border border-emerald-500/20 rounded-xl text-center"><span className="block text-xl font-bold text-emerald-400 font-mono">{preview.to_apply}</span><span className="text-[11px] text-muted-foreground">Clientes con cambios a aplicar</span></div>
                      <div className="p-3 bg-secondary/20 border border-border/30 rounded-xl text-center"><span className="block text-xl font-bold font-mono text-foreground">{preview.unchanged}</span><span className="text-[11px] text-muted-foreground">Sin cambios (se omiten)</span></div>
                      <div className={`p-3 border rounded-xl text-center ${preview.errors.length ? 'bg-red-500/5 border-red-500/20' : 'bg-secondary/20 border-border/30'}`}><span className={`block text-xl font-bold font-mono ${preview.errors.length ? 'text-red-400' : 'text-muted-foreground'}`}>{preview.errors.length}</span><span className="text-[11px] text-muted-foreground">Filas con error (no se tocan)</span></div>
                    </div>

                    {preview.errors.length > 0 && (
                      <div className="border border-red-500/20 rounded-xl max-h-32 overflow-y-auto">
                        <table className="w-full text-xs"><tbody className="divide-y divide-border/30">
                          {preview.errors.map((e, i) => (<tr key={i}><td className="p-2 font-mono text-muted-foreground">Fila {e.row}</td><td className="p-2 font-semibold text-foreground">{e.name}</td><td className="p-2 text-red-300">{e.reason}</td></tr>))}
                        </tbody></table>
                      </div>
                    )}

                    {preview.unsupported_count > 0 && (
                      <details className="text-xs text-amber-300">
                        <summary className="cursor-pointer font-semibold">{preview.unsupported_count} diferencia(s) que esta importación no aplica (estado, IP o usuario PPPoE dentro del mismo router)</summary>
                        <div className="mt-2 border border-amber-500/20 rounded-xl max-h-32 overflow-y-auto">
                          <table className="w-full"><tbody className="divide-y divide-border/30">
                            {preview.unsupported.map((u, i) => (<tr key={i}><td className="p-2 font-semibold text-foreground">{u.name}</td><td className="p-2">{u.label}</td><td className="p-2 font-mono">{u.before || '—'} → {u.after}</td></tr>))}
                          </tbody></table>
                        </div>
                      </details>
                    )}

                    {preview.items.length > 0 && (
                      <div className="space-y-2">
                        <div className="flex items-center gap-2 text-xs">
                          <span className="text-muted-foreground">Mostrar:</span>
                          <select value={onlyShow} onChange={e => setOnlyShow(e.target.value as 'all' | Group)} className="input-field text-xs cursor-pointer">
                            <option value="all">Todos</option>
                            {GROUP_INFO.filter(g => groups.includes(g.key)).map(g => <option key={g.key} value={g.key}>{g.label}</option>)}
                          </select>
                        </div>
                        <div className="border border-border/60 rounded-xl overflow-hidden">
                          <div className="max-h-[32vh] overflow-y-auto">
                            <table className="w-full text-xs text-left">
                              <thead className="bg-secondary border-b border-border/60 text-muted-foreground uppercase font-bold text-[10px] sticky top-0"><tr><th className="p-2.5">Cliente</th><th className="p-2.5">Cambios</th></tr></thead>
                              <tbody className="divide-y divide-border/30">
                                {shown.map((it, i) => (
                                  <tr key={i} className="align-top">
                                    <td className="p-2.5"><span className="font-semibold text-foreground block">{it.name}</span><span className="font-mono text-muted-foreground">{it.cedula}</span>{it.kind === 'create' && <span className="ml-2 text-[10px] text-emerald-400 font-bold uppercase">Nuevo</span>}</td>
                                    <td className="p-2.5 space-y-0.5">
                                      {it.changes.map((c, j) => (<div key={j}><span className="text-muted-foreground">{c.label}:</span> <span className="font-mono text-red-300 line-through">{c.before || '—'}</span> → <span className="font-mono text-emerald-300">{c.after}</span></div>))}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                          {preview.to_apply > preview.items.length && <p className="p-2 text-[11px] text-muted-foreground text-center border-t border-border/40">Mostrando {preview.items.length} de {preview.to_apply}.</p>}
                        </div>
                      </div>
                    )}
                  </>
                )}
              </section>
            )}
          </>
        )}
      </div>

      {!job && (
        <div className="p-5 border-t border-border space-y-3">
          {preview && preview.to_apply > 0 && needsConfirm && (
            <label className="flex items-start gap-2 p-3 bg-amber-500/5 border border-amber-500/30 rounded-lg text-xs text-amber-200 cursor-pointer select-none">
              <input type="checkbox" checked={understood} onChange={e => setUnderstood(e.target.checked)} className="mt-0.5 accent-brand-500" />
              <span>Entiendo que se aplicarán cambios en <b>{preview.to_apply}</b> cliente(s), incluidos cambios de plan y/o de router que se sincronizan con MikroTik.</span>
            </label>
          )}
          <div className="flex items-center justify-between gap-3">
            <button onClick={onBack} className="btn-secondary px-4 py-2">Volver</button>
            <button onClick={start} disabled={!preview || previewing || preview.to_apply === 0 || (needsConfirm && !understood) || starting} className="btn-primary px-6 py-2 flex items-center gap-1.5 disabled:opacity-50">
              {starting ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileSpreadsheet className="w-4 h-4" />} Aplicar a {preview?.to_apply ?? 0} cliente{preview?.to_apply === 1 ? '' : 's'}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
