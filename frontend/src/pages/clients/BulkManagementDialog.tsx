/**
 * BulkManagementDialog — «Gestión masiva»: punto de entrada único de las operaciones masivas
 * sobre clientes. Muestra las acciones como tarjetas y la actividad reciente (trabajos en
 * segundo plano). Hoy está activa la importación rápida; el resto se habilita por fases
 * (ver docs/PLAN_NUEVA_IMPORTACION.md).
 */
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { useQuery } from '@tanstack/react-query'
import {
  X, Upload, FileSpreadsheet, Download, Gauge, ArrowLeftRight, Layers, Loader2, CheckCircle,
  AlertTriangle, ChevronDown, ChevronUp,
} from 'lucide-react'
import api from '@/services/api'
import { ClientImportDialog } from './ClientImportDialog'
import { ClientExportPanel } from './ClientExportPanel'
import { ChangePlanPanel } from './ChangePlanPanel'
import { MigrateRouterPanel } from './MigrateRouterPanel'
import { FullImportPanel } from './FullImportPanel'
import { useAuthStore } from '@/stores/authStore'
import { downloadCsv } from './csvDownload'

interface BulkManagementDialogProps {
  isOpen: boolean
  onClose: () => void
  onSuccess?: () => void
}

interface BulkJob {
  id: string
  kind: string
  status: 'pending' | 'running' | 'done' | 'failed'
  total: number
  processed: number
  imported_count: number
  updated_count: number
  failed_count: number
  sync_pending_count: number
  failures: { name?: string; cedula?: string; error?: string }[]
  error: string | null
  created_at: string | null
}

type Action = {
  key: string
  title: string
  description: string
  icon: typeof Upload
  available: boolean
  adminOnly?: boolean
}

const ACTIONS: Action[] = [
  { key: 'import_quick', title: 'Importación rápida', description: 'Cargar clientes nuevos desde un Excel o CSV sencillo.', icon: Upload, available: true },
  { key: 'import_full', title: 'Importación completa', description: 'Actualizar datos, plan y router desde un archivo exportado, con vista Antes → Después.', icon: FileSpreadsheet, available: true, adminOnly: true },
  { key: 'export', title: 'Exportar clientes', description: 'Descargar clientes con filtros, en Excel o CSV.', icon: Download, available: true },
  { key: 'change_plan', title: 'Cambiar de plan', description: 'Mover un grupo de clientes a otro plan.', icon: Gauge, available: true },
  { key: 'migrate_router', title: 'Migrar de router', description: 'Pasar clientes de un router a otro, con simulación y reversión.', icon: ArrowLeftRight, available: true, adminOnly: true },
]

const KIND_LABELS: Record<string, string> = {
  import_quick: 'Importación rápida',
  import_full: 'Importación completa',
  export: 'Exportación',
  change_plan: 'Cambio de plan',
  migrate_router: 'Migración de router',
  router_sync: 'Sincronización de router',
}

const STATUS_LABELS: Record<BulkJob['status'], string> = {
  pending: 'En cola',
  running: 'En curso',
  done: 'Terminada',
  failed: 'Falló',
}

function JobRow({ job }: { job: BulkJob }) {
  const [open, setOpen] = useState(false)
  const active = job.status === 'pending' || job.status === 'running'
  const { data: detail } = useQuery<BulkJob>({
    queryKey: ['bulk-job-detail', job.id, job.status],
    queryFn: async () => (await api.get(`/clients/import/jobs/${job.id}`)).data,
    enabled: open && !active,
  })
  const failures = detail?.failures ?? []
  const pct = job.total ? Math.round((job.processed / job.total) * 100) : 0

  return (
    <div className="rounded-lg border border-border/40 bg-secondary/20">
      <button type="button" onClick={() => setOpen(v => !v)} className="w-full flex items-center justify-between gap-3 p-3 text-xs cursor-pointer text-left">
        <span className="flex items-center gap-2 min-w-0">
          {active
            ? <Loader2 className="w-4 h-4 text-brand-400 animate-spin shrink-0" />
            : job.status === 'done' && job.failed_count === 0
              ? <CheckCircle className="w-4 h-4 text-emerald-400 shrink-0" />
              : <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />}
          <span className="font-semibold text-foreground truncate">{KIND_LABELS[job.kind] ?? job.kind}</span>
          <span className="text-muted-foreground shrink-0">· {STATUS_LABELS[job.status]}</span>
          {job.created_at && <span className="text-muted-foreground shrink-0 hidden sm:inline">· {new Date(job.created_at).toLocaleString()}</span>}
        </span>
        <span className="flex items-center gap-3 shrink-0 text-muted-foreground">
          {active
            ? <span className="font-mono">{job.processed} / {job.total} ({pct}%)</span>
            : <span className="font-mono">{job.imported_count} {job.kind === 'change_plan' ? 'aplicados' : 'importados'}{job.updated_count > 0 ? ` · ${job.updated_count} actualizados` : ''} · {job.failed_count} fallidos</span>}
          {open ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
        </span>
      </button>
      {open && (
        <div className="px-3 pb-3 space-y-2 text-xs">
          {active && <p className="text-muted-foreground">La operación sigue en curso en el servidor; este detalle se actualiza solo.</p>}
          {job.error && <p className="text-red-400">{job.error}</p>}
          {job.sync_pending_count > 0 && (
            <p className="text-amber-300">{job.sync_pending_count} cliente(s) guardados con la sincronización del router pendiente.</p>
          )}
          {!active && failures.length > 0 && (
            <>
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => downloadCsv('importacion_fallidos.csv', [['nombre', 'cedula', 'motivo'], ...failures.map(f => [f.name ?? '', f.cedula ?? '', f.error ?? ''])])}
                  className="btn-secondary px-3 py-1.5 text-xs flex items-center gap-1 cursor-pointer"
                >
                  <Download className="w-3 h-3" /> Descargar fallidos
                </button>
              </div>
              <div className="border border-border/60 rounded-lg max-h-40 overflow-y-auto">
                <table className="w-full">
                  <tbody className="divide-y divide-border/30">
                    {failures.map((f, i) => (
                      <tr key={i}>
                        <td className="p-2 font-semibold text-foreground">{f.name || '—'}</td>
                        <td className="p-2 font-mono text-muted-foreground">{f.cedula || '—'}</td>
                        <td className="p-2 text-red-400">{f.error}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
          {!active && job.status === 'done' && job.failed_count === 0 && !job.error && (
            <p className="text-muted-foreground">Sin fallos.</p>
          )}
        </div>
      )}
    </div>
  )
}

export function BulkManagementDialog({ isOpen, onClose, onSuccess }: BulkManagementDialogProps) {
  const isAdmin = useAuthStore(s => s.user?.role) === 'admin'
  const [view, setView] = useState<'home' | 'import_quick' | 'export' | 'change_plan' | 'migrate_router' | 'import_full'>('home')

  // Al abrir el diálogo vuelve a la vista de inicio (ajuste de estado durante el render).
  const [prevIsOpen, setPrevIsOpen] = useState(isOpen)
  if (isOpen !== prevIsOpen) {
    setPrevIsOpen(isOpen)
    if (isOpen) setView('home')
  }

  const { data: jobs = [], isLoading } = useQuery<BulkJob[]>({
    queryKey: ['bulk-jobs'],
    queryFn: async () => (await api.get('/clients/import/jobs', { params: { limit: 10 } })).data,
    enabled: isOpen && view === 'home',
    refetchInterval: query =>
      (query.state.data ?? []).some(j => j.status === 'pending' || j.status === 'running') ? 3000 : false,
  })

  if (!isOpen) return null

  if (view === 'import_quick') {
    return createPortal(
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
        <ClientImportDialog isOpen embedded onClose={onClose} onBack={() => setView('home')} onSuccess={onSuccess} />
      </div>,
      document.body,
    )
  }

  if (view === 'import_full') {
    return createPortal(
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
        <FullImportPanel onClose={onClose} onBack={() => setView('home')} onSuccess={onSuccess} />
      </div>,
      document.body,
    )
  }

  if (view === 'migrate_router') {
    return createPortal(
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
        <MigrateRouterPanel onClose={onClose} onBack={() => setView('home')} onSuccess={onSuccess} />
      </div>,
      document.body,
    )
  }

  if (view === 'change_plan') {
    return createPortal(
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
        <ChangePlanPanel onClose={onClose} onBack={() => setView('home')} onSuccess={onSuccess} />
      </div>,
      document.body,
    )
  }

  if (view === 'export') {
    return createPortal(
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
        <ClientExportPanel onClose={onClose} onBack={() => setView('home')} />
      </div>,
      document.body,
    )
  }

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
      <div className="glass-card w-full max-w-5xl shadow-2xl relative flex flex-col max-h-[92vh]">
        <div className="flex items-center justify-between p-5 border-b border-border">
          <h3 className="text-lg font-bold text-foreground flex items-center gap-2">
            <Layers className="w-5 h-5 text-brand-400" />
            Gestión masiva de clientes
          </h3>
          <button onClick={onClose} className="p-1 text-muted-foreground hover:text-foreground hover:bg-secondary/50 rounded-lg transition-all cursor-pointer" aria-label="Cerrar">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {ACTIONS.map(({ key, title, description, icon: Icon, available: enabled, adminOnly }) => {
              const available = enabled && (!adminOnly || isAdmin)
              return (
              <button
                key={key}
                type="button"
                disabled={!available}
                onClick={() => available && setView(key as 'import_quick' | 'export' | 'change_plan' | 'migrate_router' | 'import_full')}
                className={`text-left p-4 rounded-xl border transition-all ${
                  available
                    ? 'bg-secondary/30 border-border/60 hover:border-brand-500/50 hover:bg-brand-500/5 cursor-pointer'
                    : 'bg-secondary/10 border-border/30 opacity-60 cursor-not-allowed'
                }`}
              >
                <span className="flex items-center justify-between gap-2">
                  <Icon className="w-5 h-5 text-brand-400" />
                  {!available && <span className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground border border-border/50 rounded px-1.5 py-0.5">{enabled ? 'Solo administradores' : 'Próximamente'}</span>}
                </span>
                <span className="block text-sm font-bold text-foreground mt-3">{title}</span>
                <span className="block text-xs text-muted-foreground mt-1 leading-snug">{description}</span>
              </button>
              )
            })}
          </div>

          <div className="space-y-2">
            <h4 className="text-xs font-bold text-muted-foreground uppercase tracking-wider">Actividad reciente</h4>
            {isLoading ? (
              <div className="flex items-center gap-2 text-xs text-muted-foreground py-4"><Loader2 className="w-4 h-4 animate-spin" /> Cargando…</div>
            ) : jobs.length === 0 ? (
              <p className="text-xs text-muted-foreground py-4">Todavía no hay operaciones masivas.</p>
            ) : (
              <div className="space-y-2">{jobs.map(job => <JobRow key={job.id} job={job} />)}</div>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}
