import axios from 'axios'
/**
 * ClientExportPanel — «Exportar clientes» dentro de Gestión masiva.
 * Descarga Excel o CSV con los filtros de la lista. El archivo "completo" usa los mismos
 * encabezados que el importador, así que se puede volver a importar sin mapear columnas.
 */
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { X, Download, Loader2, AlertTriangle, ShieldAlert } from 'lucide-react'
import api from '@/services/api'
import { useAuthStore } from '@/stores/authStore'

interface ClientExportPanelProps {
  onClose: () => void
  onBack: () => void
}

interface Option { id: string; name: string }

const BASIC_HELP = 'Apellidos, nombres, cédula, teléfono, dirección, correo, estado, router, plan, tipo, IP, MAC, usuario PPPoE y medio.'
const FULL_HELP = 'Todo lo básico, más id, coordenadas, inicio de facturación, día de inicio de período, tipo de facturación, fecha de creación y el contrato: precio especial, promociones, instalación, permanencia y cargo por cancelación hoy.'

export function ClientExportPanel({ onClose, onBack }: ClientExportPanelProps) {
  const isAdmin = useAuthStore(s => s.user?.role) === 'admin'
  const [routerId, setRouterId] = useState('')
  const [planId, setPlanId] = useState('')
  const [status, setStatus] = useState<'' | 'true' | 'false'>('')
  const [accessMethod, setAccessMethod] = useState('')
  const [detail, setDetail] = useState<'basic' | 'full'>('basic')
  const [format, setFormat] = useState<'xlsx' | 'csv'>('xlsx')
  const [includePasswords, setIncludePasswords] = useState(false)
  const [busy, setBusy] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  const { data: routers = [] } = useQuery<Option[]>({
    queryKey: ['routers-import-dropdown'],
    queryFn: async () => (await api.get('/routers')).data,
  })
  const { data: plans = [] } = useQuery<Option[]>({
    queryKey: ['plans-import-dropdown'],
    queryFn: async () => (await api.get('/plans')).data,
  })

  const filters = {
    router_id: routerId || undefined,
    plan_id: planId || undefined,
    active: status || undefined,
    access_method: accessMethod || undefined,
  }

  const { data: countInfo, isFetching: counting } = useQuery<{ count: number; max: number }>({
    queryKey: ['client-export-count', filters],
    queryFn: async () => (await api.get('/clients/export/count', { params: filters })).data,
  })

  const tooMany = !!countInfo && countInfo.count > countInfo.max
  const empty = countInfo?.count === 0

  const handleExport = async () => {
    setBusy(true)
    setErrorMsg(null)
    try {
      const res = await api.get('/clients/export', {
        params: { ...filters, format, detail, include_passwords: includePasswords && isAdmin ? true : undefined },
        responseType: 'blob',
      })
      const disposition: string = res.headers['content-disposition'] ?? ''
      const filename = disposition.match(/filename="?([^";]+)"?/)?.[1] ?? `clientes.${format}`
      const url = URL.createObjectURL(res.data as Blob)
      const link = document.createElement('a')
      link.href = url
      link.download = filename
      link.style.visibility = 'hidden'
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
      URL.revokeObjectURL(url)
    } catch (err: unknown) {
      // Con responseType blob, el cuerpo del error también llega como Blob
      let detailMsg: string | undefined
      try {
        const body = axios.isAxiosError(err) ? (err.response?.data as Blob | undefined) : undefined
        const parsed = JSON.parse(await body?.text() ?? '') as { detail?: unknown }
        detailMsg = typeof parsed.detail === 'string' ? parsed.detail : undefined
      } catch { /* sin detalle */ }
      setErrorMsg(detailMsg ?? 'No se pudo generar la exportación.')
    } finally {
      setBusy(false)
    }
  }

  const choice = (active: boolean) =>
    `flex items-start gap-2 p-3 rounded-lg border cursor-pointer select-none text-xs ${active ? 'bg-brand-500/15 border-brand-500/50' : 'bg-secondary/30 border-border/40'}`

  return (
    <div className="glass-card w-full max-w-5xl shadow-2xl relative flex flex-col max-h-[92vh]">
      <div className="flex items-center justify-between p-5 border-b border-border">
        <h3 className="text-lg font-bold text-foreground flex items-center gap-2">
          <button onClick={onBack} className="text-sm bg-secondary hover:bg-primary-foreground rounded-sm font-semibold text-brand-400 cursor-pointer p-2 mr-1">← Gestión masiva</button>
          <Download className="w-5 h-5 text-brand-400" />
          Exportar clientes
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
        <section className="space-y-2">
          <h4 className="text-xs font-bold text-muted-foreground uppercase tracking-wider">¿Qué clientes?</h4>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <label className="flex flex-col gap-1 text-xs font-semibold text-foreground">Router
              <select value={routerId} onChange={e => setRouterId(e.target.value)} className="input-field text-xs cursor-pointer">
                <option value="">Todos</option>
                {routers.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs font-semibold text-foreground">Plan
              <select value={planId} onChange={e => setPlanId(e.target.value)} className="input-field text-xs cursor-pointer">
                <option value="">Todos</option>
                {plans.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs font-semibold text-foreground">Estado
              <select value={status} onChange={e => setStatus(e.target.value as '' | 'true' | 'false')} className="input-field text-xs cursor-pointer">
                <option value="">Todos</option>
                <option value="true">Activos</option>
                <option value="false">Inactivos / suspendidos</option>
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs font-semibold text-foreground">Tipo de conexión
              <select value={accessMethod} onChange={e => setAccessMethod(e.target.value)} className="input-field text-xs cursor-pointer">
                <option value="">Todos</option>
                <option value="static">IP estática</option>
                <option value="pppoe">PPPoE</option>
              </select>
            </label>
          </div>
          <p className="text-xs text-muted-foreground flex items-center gap-1.5">
            {counting && <Loader2 className="w-3 h-3 animate-spin" />}
            {countInfo
              ? <><span className="font-mono font-bold text-foreground">{countInfo.count}</span> cliente{countInfo.count === 1 ? '' : 's'} coinciden con los filtros.</>
              : 'Contando…'}
          </p>
          {tooMany && <p className="text-xs text-amber-400">Máximo {countInfo?.max} clientes por exportación. Aplica filtros para reducirla.</p>}
        </section>

        <section className="space-y-2">
          <h4 className="text-xs font-bold text-muted-foreground uppercase tracking-wider">Nivel de detalle</h4>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <label className={choice(detail === 'basic')}>
              <input type="radio" name="export-detail" checked={detail === 'basic'} onChange={() => setDetail('basic')} className="mt-0.5 accent-brand-500" />
              <span><span className="font-semibold text-foreground block">Básica</span><span className="text-muted-foreground">{BASIC_HELP}</span></span>
            </label>
            <label className={choice(detail === 'full')}>
              <input type="radio" name="export-detail" checked={detail === 'full'} onChange={() => setDetail('full')} className="mt-0.5 accent-brand-500" />
              <span><span className="font-semibold text-foreground block">Completa</span><span className="text-muted-foreground">{FULL_HELP}</span></span>
            </label>
          </div>
        </section>

        <section className="space-y-2">
          <h4 className="text-xs font-bold text-muted-foreground uppercase tracking-wider">Formato</h4>
          <div className="flex flex-wrap gap-3">
            <label className={choice(format === 'xlsx')}>
              <input type="radio" name="export-format" checked={format === 'xlsx'} onChange={() => setFormat('xlsx')} className="mt-0.5 accent-brand-500" />
              <span><span className="font-semibold text-foreground block">Excel (.xlsx)</span><span className="text-muted-foreground">Recomendado: conserva los ceros de cédulas y teléfonos.</span></span>
            </label>
            <label className={choice(format === 'csv')}>
              <input type="radio" name="export-format" checked={format === 'csv'} onChange={() => setFormat('csv')} className="mt-0.5 accent-brand-500" />
              <span><span className="font-semibold text-foreground block">CSV</span><span className="text-muted-foreground">Texto plano. Excel puede quitar ceros iniciales al abrirlo.</span></span>
            </label>
          </div>
        </section>

        {isAdmin && (
          <section className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3">
            <label className="flex items-start gap-2.5 text-xs cursor-pointer select-none">
              <input type="checkbox" checked={includePasswords} onChange={e => setIncludePasswords(e.target.checked)} className="mt-0.5 w-3.5 h-3.5 accent-brand-500" />
              <span>
                <span className="font-semibold text-foreground flex items-center gap-1"><ShieldAlert className="w-3.5 h-3.5 text-amber-400" /> Incluir contraseñas PPPoE</span>
                <span className="text-muted-foreground block mt-0.5">
                  El archivo contendrá credenciales en texto legible: guárdalo en un lugar seguro y bórralo cuando ya no lo necesites. La exportación queda registrada en auditoría.
                </span>
              </span>
            </label>
          </section>
        )}
      </div>

      <div className="flex items-center justify-between gap-3 p-5 border-t border-border">
        <button onClick={onBack} className="btn-secondary px-4 py-2">Volver</button>
        <button
          onClick={handleExport}
          disabled={busy || counting || tooMany || empty || !countInfo}
          className="btn-primary px-6 py-2 flex items-center gap-1.5 disabled:opacity-50"
        >
          {busy ? <><Loader2 className="w-4 h-4 animate-spin" /> Generando…</> : <><Download className="w-4 h-4" /> Exportar{countInfo ? ` ${countInfo.count} cliente${countInfo.count === 1 ? '' : 's'}` : ''}</>}
        </button>
      </div>
    </div>
  )
}
