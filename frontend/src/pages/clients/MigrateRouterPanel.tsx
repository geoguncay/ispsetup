import { apiDetail, errorMessage, hasHttpResponse } from '@/lib/apiError'
/**
 * MigrateRouterPanel — «Migrar de router» dentro de Gestión masiva (solo administradores).
 * Simulación con conflictos antes de ejecutar; la migración corre en segundo plano
 * (crea en el destino, mueve en la base y recién entonces quita del origen) y se puede revertir.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { useDepsChanged } from '@/lib/useDepsChanged'
import { useQuery } from '@tanstack/react-query'
import { X, ArrowLeftRight, Loader2, AlertTriangle, CheckCircle, Download, Upload } from 'lucide-react'
import api from '@/services/api'
import { downloadCsv } from './csvDownload'
import { readTableFile, type TableData } from './tableFile'

interface MigrateRouterPanelProps {
  onClose: () => void
  onBack: () => void
  onSuccess?: () => void
}

interface Option { id: string; name: string }

interface MigrationItem {
  name: string
  cedula: string
  access_method: string
  active: boolean
  from_ip: string | null
  to_ip: string | null
  username: string | null
  reason?: string
}

interface Preview {
  from_router: string
  to_router: string
  to_migrate: number
  conflicts: number
  static: number
  pppoe: number
  inactive: number
  items: MigrationItem[]
  conflict_items: MigrationItem[]
  conflict_reasons: { reason: string; count: number }[]
}

interface Job {
  id: string
  status: 'pending' | 'running' | 'done' | 'failed'
  total: number
  processed: number
  imported_count: number
  failed_count: number
  sync_pending_count: number
  has_results?: boolean
  params: { from_router?: string; to_router?: string; revert_of?: string; conflicts_skipped?: number }
  failures: { name?: string; cedula?: string; error?: string }[]
  error: string | null
}

const norm = (v: string) => v.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim()

export function MigrateRouterPanel({ onClose, onBack, onSuccess }: MigrateRouterPanelProps) {
  const [fromId, setFromId] = useState('')
  const [toId, setToId] = useState('')
  const [planId, setPlanId] = useState('')
  const [status, setStatus] = useState<'' | 'true' | 'false'>('')
  const [accessMethod, setAccessMethod] = useState('')
  const [search, setSearch] = useState('')

  const [ipMode, setIpMode] = useState<'keep' | 'file'>('keep')
  const [fileName, setFileName] = useState('')
  const [fileTable, setFileTable] = useState<TableData | null>(null)
  const [cedulaCol, setCedulaCol] = useState('')
  const [ipCol, setIpCol] = useState('')

  const [preview, setPreview] = useState<Preview | null>(null)
  const [previewing, setPreviewing] = useState(false)
  const [understood, setUnderstood] = useState(false)
  const [confirmRevert, setConfirmRevert] = useState(false)
  const [job, setJob] = useState<Job | null>(null)
  const [starting, setStarting] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [showConflicts, setShowConflicts] = useState(true)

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
  const { data: plans = [] } = useQuery<Option[]>({
    queryKey: ['plans-import-dropdown'],
    queryFn: async () => (await api.get('/plans')).data,
  })

  const spec = useMemo(() => {
    if (!fromId || !toId || fromId === toId) return null
    const base = {
      from_router_id: fromId,
      to_router_id: toId,
      selection: {
        plan_id: planId || undefined,
        active: status === '' ? undefined : status === 'true',
        access_method: accessMethod || undefined,
        search: search.trim() || undefined,
      },
    }
    if (ipMode === 'keep') return { ...base, ip_mode: 'keep' as const, ip_rows: [] }
    if (!fileTable || !cedulaCol || !ipCol) return null
    const ci = fileTable.headers.indexOf(cedulaCol)
    const ii = fileTable.headers.indexOf(ipCol)
    const rows = fileTable.rows.map(r => ({ cedula: (r[ci] ?? '').trim(), ip: (r[ii] ?? '').trim() })).filter(r => r.cedula)
    return rows.length ? { ...base, ip_mode: 'file' as const, ip_rows: rows } : null
  }, [fromId, toId, planId, status, accessMethod, search, ipMode, fileTable, cedulaCol, ipCol])

  // El reinicio se hace durante el render; el efecto solo programa la consulta.
  const specChanged = useDepsChanged([spec, job])
  if (specChanged) {
    setUnderstood(false)
    if (!spec || job) { setPreview(null); setPreviewing(false) }
    else setPreviewing(true)
  }

  useEffect(() => {
    if (!spec || job) return
    const seq = ++previewSeq.current
    const timer = setTimeout(async () => {
      try {
        const { data } = await api.post('/clients/bulk/router-migration/preview', spec, { timeout: 120_000 })
        if (seq !== previewSeq.current) return
        setPreview(data)
        setErrorMsg(null)
      } catch (err: unknown) {
        if (seq !== previewSeq.current) return
        setPreview(null)
        setErrorMsg(apiDetail(err) ?? 'No se pudo calcular la simulación.')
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
      setIpCol(find(['ip_nueva', 'ip nueva', 'nueva ip', 'ip_destino', 'ip destino', 'ip']))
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
      setConfirmRevert(false)
      void pollJob(data.id)
    } catch (err: unknown) {
      setErrorMsg(apiDetail(err) ?? 'No se pudo iniciar la operación.')
    } finally {
      setStarting(false)
    }
  }

  const running = job?.status === 'pending' || job?.status === 'running'
  const pct = job?.total ? Math.round((job.processed / job.total) * 100) : 0
  const isRevert = !!job?.params.revert_of
  const field = 'flex flex-col gap-1 text-xs font-semibold text-foreground'
  const choice = (on: boolean) =>
    `flex items-start gap-2 p-3 rounded-lg border cursor-pointer select-none text-xs ${on ? 'bg-brand-500/15 border-brand-500/50' : 'bg-secondary/30 border-border/40'}`

  return (
    <div className="glass-card w-full max-w-5xl shadow-2xl relative flex flex-col max-h-[92vh]">
      <div className="flex items-center justify-between p-5 border-b border-border">
        <h3 className="text-lg font-bold text-foreground flex items-center gap-2">
          <button onClick={onBack} className="text-sm bg-secondary hover:bg-primary-foreground rounded-sm font-semibold text-brand-400 cursor-pointer p-2 mr-1">← Gestión masiva</button>
          <ArrowLeftRight className="w-5 h-5 text-brand-400" />
          Migrar de router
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
                  <span className="flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin text-brand-400" /> {isRevert ? 'Revirtiendo la migración' : 'Migrando clientes'} en segundo plano… puedes cerrar esta ventana; el avance queda en «Actividad».</span>
                  <span className="font-mono">{job.processed} / {job.total}</span>
                </div>
                <div className="h-2 rounded-full bg-secondary/50 overflow-hidden">
                  <div className="h-full bg-emerald-500 transition-all duration-500" style={{ width: `${pct}%` }} />
                </div>
              </div>
            ) : (
              <div className="text-center space-y-4">
                <div className={`mx-auto w-14 h-14 rounded-full flex items-center justify-center border ${job.status === 'failed' || job.failed_count > 0 || job.sync_pending_count > 0 ? 'bg-amber-500/10 text-amber-400 border-amber-500/20' : 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'}`}>
                  {job.status === 'failed' ? <AlertTriangle className="w-7 h-7" /> : <CheckCircle className="w-7 h-7" />}
                </div>
                <h4 className="text-xl font-bold text-foreground">
                  {job.status === 'failed' ? 'La operación falló' : isRevert ? 'Reversión finalizada' : 'Migración finalizada'}
                </h4>
                <p className="text-xs text-muted-foreground">{job.params.from_router} → {job.params.to_router}</p>
                {job.error && <p className="text-sm text-red-400">{job.error}</p>}
                <div className={`grid gap-4 max-w-md mx-auto ${job.sync_pending_count > 0 ? 'grid-cols-3' : 'grid-cols-2'}`}>
                  <div className="p-4 bg-emerald-500/5 border border-emerald-500/20 rounded-xl">
                    <span className="block text-2xl font-bold text-emerald-400 font-mono">{job.imported_count}</span>
                    <span className="text-xs text-muted-foreground">{isRevert ? 'Revertidos' : 'Migrados'}</span>
                  </div>
                  {job.sync_pending_count > 0 && (
                    <div className="p-4 bg-amber-500/5 border border-amber-500/20 rounded-xl">
                      <span className="block text-2xl font-bold text-amber-400 font-mono">{job.sync_pending_count}</span>
                      <span className="text-xs text-muted-foreground">Bajas pendientes</span>
                    </div>
                  )}
                  <div className="p-4 bg-secondary/30 border border-border/40 rounded-xl">
                    <span className="block text-2xl font-bold text-red-400 font-mono">{job.failed_count}</span>
                    <span className="text-xs text-muted-foreground">Fallidos</span>
                  </div>
                </div>
                {job.sync_pending_count > 0 && (
                  <p className="text-xs text-amber-300 max-w-xl mx-auto">
                    {job.sync_pending_count} cliente(s) ya están en el router destino, pero su configuración anterior no se pudo quitar del origen. La baja se reintenta sola, o desde la página del router → Sync Pendiente.
                  </p>
                )}
                {job.failures.length > 0 && (
                  <div className="text-left space-y-2">
                    <div className="flex items-center justify-between">
                      <p className="text-xs font-bold text-foreground">Clientes que no se migraron (siguen donde estaban)</p>
                      <div className="flex gap-2">
                        <button type="button" onClick={() => downloadCsv('migracion_fallidos.csv', [['nombre', 'cedula', 'motivo'], ...job.failures.map(f => [f.name ?? '', f.cedula ?? '', f.error ?? ''])])} className="btn-secondary px-3 py-1.5 text-xs flex items-center gap-1 cursor-pointer">
                          <Download className="w-3 h-3" /> Descargar
                        </button>
                        <button type="button" disabled={starting} onClick={() => start(`/clients/bulk/router-migration/jobs/${job.id}/retry`)} className="btn-primary px-3 py-1.5 text-xs flex items-center gap-1 cursor-pointer disabled:opacity-50">
                          {starting && <Loader2 className="w-3 h-3 animate-spin" />} Reintentar solo los fallidos
                        </button>
                      </div>
                    </div>
                    <div className="border border-border/60 rounded-xl max-h-52 overflow-y-auto">
                      <table className="w-full text-xs"><tbody className="divide-y divide-border/30">
                        {job.failures.map((f, i) => (
                          <tr key={i}><td className="p-2.5 font-semibold text-foreground">{f.name || '—'}</td><td className="p-2.5 font-mono text-muted-foreground">{f.cedula || '—'}</td><td className="p-2.5 text-red-400">{f.error}</td></tr>
                        ))}
                      </tbody></table>
                    </div>
                  </div>
                )}
                <div className="flex flex-col items-center gap-3">
                  {job.has_results && !isRevert && (
                    confirmRevert ? (
                      <div className="flex items-center gap-2 p-3 bg-amber-500/5 border border-amber-500/30 rounded-lg text-xs text-amber-200">
                        <span>Se devolverán los {job.imported_count} clientes migrados a {job.params.from_router}. ¿Confirmar?</span>
                        <button onClick={() => setConfirmRevert(false)} className="btn-secondary px-3 py-1">No</button>
                        <button onClick={() => start(`/clients/bulk/router-migration/jobs/${job.id}/revert`)} disabled={starting} className="btn-primary px-3 py-1 disabled:opacity-50">Sí, revertir</button>
                      </div>
                    ) : (
                      <button onClick={() => setConfirmRevert(true)} className="text-xs text-brand-400 hover:underline cursor-pointer">Revertir esta migración</button>
                    )
                  )}
                  <button onClick={onClose} className="btn-primary px-8 py-2">Cerrar</button>
                </div>
              </div>
            )}
          </div>
        ) : (
          <>
            <section className="space-y-3">
              <h4 className="text-xs font-bold text-muted-foreground uppercase tracking-wider">1 · Routers</h4>
              <div className="grid grid-cols-1 md:grid-cols-[1fr_auto_1fr] items-end gap-3">
                <label className={field}>Router origen
                  <select value={fromId} onChange={e => setFromId(e.target.value)} className="input-field text-xs cursor-pointer">
                    <option value="">-- Seleccionar --</option>
                    {routers.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
                  </select>
                </label>
                <ArrowLeftRight className="w-4 h-4 text-muted-foreground hidden md:block mb-2" />
                <label className={field}>Router destino
                  <select value={toId} onChange={e => setToId(e.target.value)} className="input-field text-xs cursor-pointer">
                    <option value="">-- Seleccionar --</option>
                    {routers.filter(r => r.id !== fromId).map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
                  </select>
                </label>
              </div>
            </section>

            <section className="space-y-3">
              <h4 className="text-xs font-bold text-muted-foreground uppercase tracking-wider">2 · ¿Qué clientes del origen?</h4>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <label className={field}>Plan actual
                  <select value={planId} onChange={e => setPlanId(e.target.value)} className="input-field text-xs cursor-pointer" disabled={ipMode === 'file'}>
                    <option value="">Todos</option>
                    {plans.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                </label>
                <label className={field}>Estado
                  <select value={status} onChange={e => setStatus(e.target.value as '' | 'true' | 'false')} className="input-field text-xs cursor-pointer" disabled={ipMode === 'file'}>
                    <option value="">Todos</option>
                    <option value="true">Activos</option>
                    <option value="false">Inactivos / suspendidos</option>
                  </select>
                </label>
                <label className={field}>Tipo
                  <select value={accessMethod} onChange={e => setAccessMethod(e.target.value)} className="input-field text-xs cursor-pointer" disabled={ipMode === 'file'}>
                    <option value="">Todos</option>
                    <option value="static">IP estática</option>
                    <option value="pppoe">PPPoE</option>
                  </select>
                </label>
                <label className={field}>Buscar
                  <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Nombre, cédula o teléfono" className="input-field text-xs" disabled={ipMode === 'file'} />
                </label>
              </div>
              <p className="text-[11px] text-muted-foreground">Sin filtros se migran todos los clientes del router origen.</p>
            </section>

            <section className="space-y-3">
              <h4 className="text-xs font-bold text-muted-foreground uppercase tracking-wider">3 · Direcciones IP (clientes estáticos)</h4>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <label className={choice(ipMode === 'keep')}>
                  <input type="radio" name="mr-ip" checked={ipMode === 'keep'} onChange={() => setIpMode('keep')} className="mt-0.5 accent-brand-500" />
                  <span><span className="font-semibold text-foreground block">Mantener la misma IP</span><span className="text-muted-foreground">Útil si el router destino atiende la misma red. Los clientes PPPoE conservan su usuario y contraseña.</span></span>
                </label>
                <label className={choice(ipMode === 'file')}>
                  <input type="radio" name="mr-ip" checked={ipMode === 'file'} onChange={() => setIpMode('file')} className="mt-0.5 accent-brand-500" />
                  <span><span className="font-semibold text-foreground block">Asignar IP nueva desde un archivo</span><span className="text-muted-foreground">Excel o CSV con cédula e IP nueva. Solo se migran los clientes del archivo.</span></span>
                </label>
              </div>
              {ipMode === 'file' && (
                <div className="space-y-3">
                  <label className="relative flex items-center justify-center gap-2 h-20 border-2 border-dashed border-border/80 rounded-xl hover:border-brand-500/50 bg-secondary/10 cursor-pointer text-sm">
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
                      <label className={field}>Columna de la IP nueva
                        <select value={ipCol} onChange={e => setIpCol(e.target.value)} className="input-field text-xs cursor-pointer">
                          <option value="">-- Seleccionar --</option>
                          {fileTable.headers.map(h => <option key={h} value={h}>{h}</option>)}
                        </select>
                      </label>
                    </div>
                  )}
                </div>
              )}
            </section>

            <section className="space-y-3">
              <h4 className="text-xs font-bold text-muted-foreground uppercase tracking-wider flex items-center gap-2">
                Simulación {previewing && <Loader2 className="w-3 h-3 animate-spin" />}
              </h4>
              {!spec ? (
                <p className="text-xs text-muted-foreground">Elige los dos routers{ipMode === 'file' ? ' y el archivo' : ''} para simular la migración. No se cambia nada hasta que confirmes.</p>
              ) : !preview ? (
                !previewing && <p className="text-xs text-muted-foreground">Sin resultados.</p>
              ) : (
                <>
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                    <div className="p-3 bg-emerald-500/5 border border-emerald-500/20 rounded-xl text-center">
                      <span className="block text-xl font-bold text-emerald-400 font-mono">{preview.to_migrate}</span>
                      <span className="text-[11px] text-muted-foreground">Se migrarán</span>
                    </div>
                    <div className={`p-3 border rounded-xl text-center ${preview.conflicts ? 'bg-red-500/5 border-red-500/20' : 'bg-secondary/20 border-border/30'}`}>
                      <span className={`block text-xl font-bold font-mono ${preview.conflicts ? 'text-red-400' : 'text-muted-foreground'}`}>{preview.conflicts}</span>
                      <span className="text-[11px] text-muted-foreground">Con conflicto (no se tocan)</span>
                    </div>
                    <div className="p-3 bg-secondary/20 border border-border/30 rounded-xl text-center">
                      <span className="block text-xl font-bold font-mono text-foreground">{preview.static} / {preview.pppoe}</span>
                      <span className="text-[11px] text-muted-foreground">Estáticos / PPPoE</span>
                    </div>
                    <div className="p-3 bg-secondary/20 border border-border/30 rounded-xl text-center">
                      <span className="block text-xl font-bold font-mono text-foreground">{preview.inactive}</span>
                      <span className="text-[11px] text-muted-foreground">Inactivos (se mueven sin activarlos)</span>
                    </div>
                  </div>

                  {preview.conflicts > 0 && (
                    <div className="space-y-2">
                      <div className="text-xs text-red-300 space-y-0.5">
                        {preview.conflict_reasons.map((r, i) => <p key={i}><span className="font-mono font-bold">{r.count}</span> · {r.reason}</p>)}
                      </div>
                      <div className="flex gap-3 text-xs">
                        <button type="button" onClick={() => setShowConflicts(v => !v)} className="text-brand-400 hover:underline cursor-pointer">{showConflicts ? 'Ocultar conflictos' : 'Ver conflictos'}</button>
                        <button type="button" onClick={() => downloadCsv('migracion_conflictos.csv', [['nombre', 'cedula', 'tipo', 'ip_actual', 'ip_nueva', 'usuario_ppp', 'motivo'], ...preview.conflict_items.map(c => [c.name, c.cedula, c.access_method, c.from_ip ?? '', c.to_ip ?? '', c.username ?? '', c.reason ?? ''])])} className="text-brand-400 hover:underline cursor-pointer flex items-center gap-1">
                          <Download className="w-3 h-3" /> Descargar conflictos
                        </button>
                      </div>
                      {showConflicts && (
                        <div className="border border-border/60 rounded-xl max-h-40 overflow-y-auto">
                          <table className="w-full text-xs"><tbody className="divide-y divide-border/30">
                            {preview.conflict_items.map((c, i) => (
                              <tr key={i}><td className="p-2 font-semibold text-foreground">{c.name}</td><td className="p-2 font-mono text-muted-foreground">{c.cedula}</td><td className="p-2 text-red-300">{c.reason}</td></tr>
                            ))}
                          </tbody></table>
                        </div>
                      )}
                    </div>
                  )}

                  {preview.items.length > 0 && (
                    <div className="border border-border/60 rounded-xl overflow-hidden">
                      <div className="max-h-[26vh] overflow-y-auto">
                        <table className="w-full text-xs text-left">
                          <thead className="bg-secondary border-b border-border/60 text-muted-foreground uppercase font-bold text-[10px] sticky top-0">
                            <tr><th className="p-2.5">Cliente</th><th className="p-2.5">Cédula</th><th className="p-2.5">Tipo</th><th className="p-2.5">Red</th></tr>
                          </thead>
                          <tbody className="divide-y divide-border/30">
                            {preview.items.map((it, i) => (
                              <tr key={i}>
                                <td className="p-2.5 font-semibold text-foreground">{it.name}{!it.active && <span className="ml-2 text-[10px] text-muted-foreground">(inactivo)</span>}</td>
                                <td className="p-2.5 font-mono text-muted-foreground">{it.cedula}</td>
                                <td className="p-2.5">{it.access_method === 'static' ? 'IP estática' : 'PPPoE'}</td>
                                <td className="p-2.5 font-mono">{it.access_method === 'static' ? (it.from_ip === it.to_ip ? it.to_ip : `${it.from_ip} → ${it.to_ip}`) : it.username}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      {preview.to_migrate > preview.items.length && (
                        <p className="p-2 text-[11px] text-muted-foreground text-center border-t border-border/40">Mostrando {preview.items.length} de {preview.to_migrate}.</p>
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
          {preview && preview.to_migrate > 0 && (
            <label className="flex items-start gap-2 p-3 bg-amber-500/5 border border-amber-500/30 rounded-lg text-xs text-amber-200 cursor-pointer select-none">
              <input type="checkbox" checked={understood} onChange={e => setUnderstood(e.target.checked)} className="mt-0.5 accent-brand-500" />
              <span>
                Entiendo que se moverán <b>{preview.to_migrate}</b> cliente(s) de <b>{preview.from_router}</b> a <b>{preview.to_router}</b>: se crea su configuración en el destino y recién después se quita del origen.
                Los que fallen siguen donde estaban, y la migración se puede revertir.
              </span>
            </label>
          )}
          <div className="flex items-center justify-between gap-3">
            <button onClick={onBack} className="btn-secondary px-4 py-2">Volver</button>
            <button
              onClick={() => spec && start('/clients/bulk/router-migration/jobs', spec)}
              disabled={!preview || previewing || preview.to_migrate === 0 || !understood || starting}
              className="btn-primary px-6 py-2 flex items-center gap-1.5 disabled:opacity-50"
            >
              {starting ? <Loader2 className="w-4 h-4 animate-spin" /> : <ArrowLeftRight className="w-4 h-4" />} Migrar {preview?.to_migrate ?? 0} cliente{preview?.to_migrate === 1 ? '' : 's'}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
