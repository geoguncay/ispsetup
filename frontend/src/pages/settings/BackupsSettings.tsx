/**
 * Respaldos (Ajustes ▸ Sistema ▸ Mantenimiento): respaldo automático diario de la BD y de la
 * configuración de los routers, retención, historial con descarga y respaldo manual.
 * Las alertas por respaldos fallidos o atrasados se configuran en Notificaciones ▸ Reglas.
 */
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, CheckCircle2, DatabaseBackup, Download, Loader2, Router as RouterIcon, Save, XCircle } from 'lucide-react'
import api from '@/services/api'
import { runManualBackup } from '@/services/systemSettings'
import {
  downloadBackupRun,
  getBackupSettings,
  listBackupRuns,
  runRouterBackup,
  updateBackupSettings,
  type BackupSettings,
} from '@/services/alerts'
import { cn, formatDateTime } from '@/lib/utils'
import { useDateFormat, useTimeFormat } from '@/hooks/useDateFormat'

type StatusSetter = (msg: { type: 'success' | 'error'; text: string } | null) => void

function errorText(err: unknown, fallback: string): string {
  const detail = (err as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail
  return typeof detail === 'string' ? detail : fallback
}

function formatSize(bytes: number | null): string {
  if (bytes == null) return '—'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function Toggle({ checked, onChange, title, hint }: { checked: boolean; onChange: (v: boolean) => void; title: string; hint: string }) {
  return (
    <label className="flex items-start gap-3 cursor-pointer select-none">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="w-4 h-4 rounded mt-0.5" />
      <span>
        <span className="text-sm font-medium text-foreground block">{title}</span>
        <span className="text-xs text-muted-foreground">{hint}</span>
      </span>
    </label>
  )
}

function SettingsForm({ initial, setStatusMessage }: { initial: BackupSettings; setStatusMessage: StatusSetter }) {
  const queryClient = useQueryClient()
  const [form, setForm] = useState(initial)
  const dirty = JSON.stringify(form) !== JSON.stringify(initial)
  const save = useMutation({
    mutationFn: () => updateBackupSettings(form),
    onSuccess: (data) => {
      queryClient.setQueryData(['backup-settings'], data)
      setStatusMessage({ type: 'success', text: 'Ajustes de respaldos guardados.' })
    },
    onError: (err) => setStatusMessage({ type: 'error', text: errorText(err, 'No se pudieron guardar los respaldos.') }),
  })
  const set = <K extends keyof BackupSettings>(k: K, v: BackupSettings[K]) => setForm((f) => ({ ...f, [k]: v }))

  return (
    <form onSubmit={(e) => { e.preventDefault(); save.mutate() }} className="space-y-4">
      <Toggle
        checked={form.backup_auto_enabled} onChange={(v) => set('backup_auto_enabled', v)}
        title="Respaldo diario de la base de datos" hint="pg_dump completo de ISPSETUP en el disco del servidor."
      />
      <Toggle
        checked={form.router_backup_enabled} onChange={(v) => set('router_backup_enabled', v)}
        title="Respaldo diario de la configuración de los routers"
        hint="Exporta /export de cada router activo (sin contraseñas ni claves; requiere RouterOS 7.8+). Indica si la configuración cambió."
      />
      <div className="grid grid-cols-2 gap-4 max-w-md">
        <div className="space-y-1.5">
          <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider block">Hora</label>
          <select value={form.backup_hour} onChange={(e) => set('backup_hour', Number(e.target.value))} className="input-field">
            {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, '0')}:15</option>)}
          </select>
        </div>
        <div className="space-y-1.5">
          <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider block">Conservar (por destino)</label>
          <input type="number" min={1} max={365} value={form.backup_retention}
            onChange={(e) => set('backup_retention', Number(e.target.value))} className="input-field font-mono" />
        </div>
      </div>
      <div className="flex justify-end">
        <button type="submit" disabled={!dirty || save.isPending} className="btn-primary">
          {save.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />} Guardar
        </button>
      </div>
    </form>
  )
}

function RunsTable() {
  const dateFormat = useDateFormat()
  const timeFormat = useTimeFormat()
  const [kind, setKind] = useState<'' | 'system' | 'router'>('')
  const { data, isLoading } = useQuery({
    queryKey: ['backup-runs', kind],
    queryFn: () => listBackupRuns({ kind: kind || undefined, page_size: 30 }),
  })
  const [downloading, setDownloading] = useState<string | null>(null)
  const items = data?.items ?? []

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <h4 className="text-sm font-semibold text-foreground">Historial</h4>
        <select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)} className="input-field w-44 text-xs">
          <option value="">Todos</option>
          <option value="system">Base de datos</option>
          <option value="router">Routers</option>
        </select>
      </div>
      {isLoading ? (
        <div className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="w-3.5 h-3.5 animate-spin" /> Cargando...</div>
      ) : items.length === 0 ? (
        <p className="text-xs text-muted-foreground">Aún no hay respaldos registrados.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border/50">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left uppercase tracking-wider text-muted-foreground border-b border-border/50">
                <th className="px-3 py-2 font-semibold">Fecha</th>
                <th className="px-3 py-2 font-semibold">Destino</th>
                <th className="px-3 py-2 font-semibold">Resultado</th>
                <th className="px-3 py-2 font-semibold">Tamaño</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {items.map((r) => (
                <tr key={r.id} className="border-b border-border/30 last:border-0">
                  <td className="px-3 py-2 whitespace-nowrap text-muted-foreground">
                    {formatDateTime(r.created_at, dateFormat, timeFormat)}
                    <span className="ml-1.5 text-[10px]">{r.trigger === 'auto' ? 'auto' : 'manual'}</span>
                  </td>
                  <td className="px-3 py-2 text-foreground">{r.target_name}</td>
                  <td className="px-3 py-2">
                    {r.status === 'ok' ? (
                      <span className="inline-flex items-center gap-1 text-emerald-400">
                        <CheckCircle2 className="w-3.5 h-3.5" /> Correcto
                        {r.changed === true && <span className="ml-1 text-amber-400">· configuración cambiada</span>}
                        {r.changed === false && <span className="ml-1 text-muted-foreground">· sin cambios</span>}
                      </span>
                    ) : (
                      <span className="inline-flex items-start gap-1 text-destructive" title={r.error ?? ''}>
                        <XCircle className="w-3.5 h-3.5 shrink-0 mt-px" /> <span className="line-clamp-2 max-w-xs">{r.error || 'Falló'}</span>
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2 font-mono text-muted-foreground">{formatSize(r.size_bytes)}</td>
                  <td className="px-3 py-2 text-right">
                    {r.filename ? (
                      <button
                        type="button"
                        className="btn-secondary px-2 py-1 text-xs"
                        disabled={downloading === r.id}
                        onClick={async () => {
                          setDownloading(r.id)
                          try { await downloadBackupRun(r) } finally { setDownloading(null) }
                        }}
                        title="Descargar"
                      >
                        {downloading === r.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                      </button>
                    ) : r.status === 'ok' ? <span className="text-[11px] text-muted-foreground">Podado</span> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

export function BackupsSection({ setStatusMessage }: { setStatusMessage: StatusSetter }) {
  const queryClient = useQueryClient()
  const { data: settings } = useQuery({ queryKey: ['backup-settings'], queryFn: getBackupSettings })
  const { data: routers = [] } = useQuery<{ id: string; name: string }[]>({
    queryKey: ['routers'],
    queryFn: async () => (await api.get('/routers')).data,
  })
  const [routerId, setRouterId] = useState('')

  const refreshRuns = () => queryClient.invalidateQueries({ queryKey: ['backup-runs'] })
  const systemBackup = useMutation({
    mutationFn: runManualBackup,
    onSuccess: (result) => {
      refreshRuns()
      setStatusMessage({ type: 'success', text: `Respaldo generado: ${result.filename} (${formatSize(result.size_bytes)}).` })
    },
    onError: (err) => { refreshRuns(); setStatusMessage({ type: 'error', text: errorText(err, 'Error al generar el respaldo.') }) },
  })
  const routerBackup = useMutation({
    mutationFn: () => runRouterBackup(routerId),
    onSuccess: (run) => {
      refreshRuns()
      setStatusMessage(run.status === 'ok'
        ? { type: 'success', text: `Configuración de ${run.target_name} respaldada (${formatSize(run.size_bytes)}).` }
        : { type: 'error', text: `Falló el respaldo de ${run.target_name}: ${run.error}` })
    },
    onError: (err) => { refreshRuns(); setStatusMessage({ type: 'error', text: errorText(err, 'Error al respaldar el router.') }) },
  })

  return (
    <div className="glass-card p-6 space-y-6">
      <div>
        <h3 className="text-base font-semibold text-foreground flex items-center gap-2">
          <DatabaseBackup className="w-5 h-5 text-brand-400" /> Respaldos
        </h3>
        <p className="text-muted-foreground text-xs mt-1">
          Respaldos automáticos diarios en el disco del servidor. Para recibir avisos si fallan o se atrasan, crea
          las reglas «Respaldo del sistema» y «Respaldo de routers» en Notificaciones ▸ Reglas.
        </p>
      </div>

      {settings ? (
        <SettingsForm key={JSON.stringify(settings)} initial={settings} setStatusMessage={setStatusMessage} />
      ) : (
        <div className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="w-3.5 h-3.5 animate-spin" /> Cargando...</div>
      )}

      {settings && !settings.backup_auto_enabled && !settings.router_backup_enabled && (
        <p className="text-xs text-amber-400 flex items-center gap-1.5">
          <AlertTriangle className="w-3.5 h-3.5" /> Los respaldos automáticos están desactivados.
        </p>
      )}

      <div className="flex flex-col sm:flex-row gap-3 pt-4 border-t border-border/50">
        <button type="button" onClick={() => systemBackup.mutate()} disabled={systemBackup.isPending} className="btn-secondary">
          {systemBackup.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <DatabaseBackup className="w-4 h-4" />}
          {systemBackup.isPending ? 'Generando...' : 'Respaldar base de datos ahora'}
        </button>
        <div className="flex gap-2 flex-1">
          <select value={routerId} onChange={(e) => setRouterId(e.target.value)} className="input-field">
            <option value="">Elegir router...</option>
            {routers.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
          <button type="button" onClick={() => routerBackup.mutate()} disabled={!routerId || routerBackup.isPending}
            className={cn('btn-secondary shrink-0')}>
            {routerBackup.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <RouterIcon className="w-4 h-4" />}
            Respaldar configuración
          </button>
        </div>
      </div>

      <RunsTable />
    </div>
  )
}
