import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ClipboardList, Clock, Download, RefreshCw,
} from 'lucide-react'
import api from '@/services/api'
import { useTimeFormat } from '@/hooks/useDateFormat'
import { AuditLogGroupButton, AuditLogGroupModal } from '@/components/AuditLogGroupModal'
import {
  AuditActionBadge, AuditDetail,
} from '@/components/AuditLogPresentation'
import {
  ACTION_OPTIONS, ENTITY_OPTIONS,
  type AuditLogGroup, type AuditLogGroupedResponse,
} from '@/components/auditLogMeta'

function formatLogDate(iso: string, hour12: boolean): string {
  return new Date(iso).toLocaleString('es-EC', {
    day: '2-digit', month: '2-digit', year: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hour12,
  })
}

function LogCard({ group, onOpen }: { group: AuditLogGroup; onOpen: () => void }) {
  const hour12 = useTimeFormat() === '12H'
  const log = group.items[0]

  return (
    <div className="glass-card p-4 space-y-2.5">
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <AuditActionBadge action={log.action} />
          <AuditLogGroupButton group={group} onOpen={onOpen} />
        </div>
        <span className="text-[10px] font-mono text-muted-foreground whitespace-nowrap pt-0.5">
          {formatLogDate(log.created_at, hour12)}
        </span>
      </div>

      {log.entity_name && (
        <div>
          <span className="text-sm font-medium text-foreground">{log.entity_name}</span>
          {log.entity_type && (
            <span className="ml-1.5 text-[10px] text-muted-foreground">({log.entity_type})</span>
          )}
        </div>
      )}

      <AuditDetail detail={log.detail} />

      <div className="flex items-center justify-between gap-2 pt-2 border-t border-border/50">
        <span className="text-xs text-foreground font-medium">
          {log.user_name ?? <span className="text-muted-foreground italic">Sistema</span>}
        </span>
        {log.ip_address && (
          <code className="text-[10px] text-muted-foreground font-mono">{log.ip_address}</code>
        )}
      </div>
    </div>
  )
}

const LOG_LIMIT = 10

const REFRESH_KEY = 'audit_refresh_ms'
const DEFAULT_REFRESH_MS = 30_000
const REFRESH_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 0, label: 'Sin actualización automática' },
  { value: 15_000, label: 'Cada 15 s' },
  { value: 30_000, label: 'Cada 30 s' },
  { value: 60_000, label: 'Cada minuto' },
  { value: 300_000, label: 'Cada 5 minutos' },
]

/** Intervalo de actualización elegido en este navegador (preferencia personal, no del sistema). */
function readRefreshMs(): number {
  const raw = localStorage.getItem(REFRESH_KEY)
  if (raw === null) return DEFAULT_REFRESH_MS
  const saved = Number(raw)
  return REFRESH_OPTIONS.some((option) => option.value === saved) ? saved : DEFAULT_REFRESH_MS
}

export function LogsSettingsTab() {
  const hour12 = useTimeFormat() === '12H'
  const queryClient = useQueryClient()
  const [logPage, setLogPage] = useState(1)
  const [logFilterAction, setLogFilterAction] = useState('')
  const [logFilterEntityType, setLogFilterEntityType] = useState('')
  const [selectedGroup, setSelectedGroup] = useState<AuditLogGroup | null>(null)
  const [refreshMs, setRefreshMs] = useState<number>(readRefreshMs)
  const [exporting, setExporting] = useState(false)
  const [retentionInput, setRetentionInput] = useState<string | null>(null)

  const changeRefresh = (value: number) => {
    setRefreshMs(value)
    localStorage.setItem(REFRESH_KEY, String(value))
  }

  const { data: logsData, isLoading: logsLoading, isFetching: logsFetching, refetch: refetchLogs } = useQuery<AuditLogGroupedResponse>({
    queryKey: ['audit-logs', logPage, logFilterAction, logFilterEntityType],
    queryFn: async () => {
      const params: Record<string, string | number> = { skip: (logPage - 1) * LOG_LIMIT, limit: LOG_LIMIT }
      if (logFilterAction) params.action = logFilterAction
      if (logFilterEntityType) params.entity_type = logFilterEntityType
      const { data } = await api.get('/audit-logs/grouped', { params })
      return data
    },
    refetchInterval: refreshMs > 0 ? refreshMs : false,
  })

  const { data: auditSettings } = useQuery<{ retention_days: number }>({
    queryKey: ['audit-settings'],
    queryFn: async () => (await api.get('/audit-logs/settings')).data,
  })
  const retentionValue = retentionInput ?? String(auditSettings?.retention_days ?? '')
  const retentionNumber = Number(retentionValue)
  const retentionValid = Number.isInteger(retentionNumber) && retentionNumber >= 1 && retentionNumber <= 3650
  const retentionMutation = useMutation({
    mutationFn: async (days: number) => (await api.put('/audit-logs/settings', { retention_days: days })).data,
    onSuccess: () => {
      setRetentionInput(null)
      queryClient.invalidateQueries({ queryKey: ['audit-settings'] })
    },
  })

  const handleExport = async () => {
    setExporting(true)
    try {
      const params: Record<string, string> = {}
      if (logFilterAction) params.action = logFilterAction
      if (logFilterEntityType) params.entity_type = logFilterEntityType
      const response = await api.get('/audit-logs/export', { params, responseType: 'blob' })
      const url = URL.createObjectURL(response.data as Blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `auditoria-${new Date().toISOString().slice(0, 10)}.csv`
      document.body.appendChild(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(url)
    } finally {
      setExporting(false)
    }
  }
  const logTotalPages = Math.ceil((logsData?.total ?? 0) / LOG_LIMIT)

  return (
    <div className="space-y-4 animate-fade-in">
      {/* Filtros */}
      <div className="glass-card p-4 flex flex-wrap items-center gap-3 sm:gap-4">
        <div className="flex items-center gap-2 text-xs font-semibold text-brand-400 uppercase tracking-wider w-full sm:w-auto">
          <ClipboardList className="w-3.5 h-3.5" />
          Filtros
        </div>
        <select
          value={logFilterAction}
          onChange={(e) => { setLogFilterAction(e.target.value); setLogPage(1) }}
          className="input-field flex-1 min-w-[160px] sm:flex-none sm:w-52"
        >
          <option value="">Todas las acciones</option>
          {ACTION_OPTIONS.map(({ value, label }) => (
            <option key={value} value={value}>{label}</option>
          ))}
        </select>
        <select
          value={logFilterEntityType}
          onChange={(e) => { setLogFilterEntityType(e.target.value); setLogPage(1) }}
          className="input-field flex-1 min-w-[140px] sm:flex-none sm:w-40"
        >
          <option value="">Todas las entidades</option>
          {ENTITY_OPTIONS.map(([value, label]) => (
            <option key={value} value={value}>{label}</option>
          ))}
        </select>
        {(logFilterAction || logFilterEntityType) && (
          <button
            onClick={() => { setLogFilterAction(''); setLogFilterEntityType(''); setLogPage(1) }}
            className="text-xs text-muted-foreground hover:text-foreground transition-colors"
          >
            Limpiar filtros
          </button>
        )}
        <div className="w-full sm:w-auto sm:ml-auto flex items-center justify-between sm:justify-start gap-3">
          {logsData && (
            <span className="text-xs text-muted-foreground">
              {logsData.event_total} eventos · {logsData.total} grupos
            </span>
          )}
          <select
            value={refreshMs}
            onChange={(e) => changeRefresh(Number(e.target.value))}
            aria-label="Intervalo de actualización"
            className="input-field w-auto"
          >
            {REFRESH_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
          <button
            onClick={handleExport}
            disabled={exporting || !logsData?.event_total}
            className="btn-secondary"
          >
            <Download className="w-4 h-4" />
            {exporting ? 'Exportando…' : 'Exportar CSV'}
          </button>
          <button
            onClick={() => refetchLogs()}
            disabled={logsFetching}
            className="btn-secondary"
          >
            <RefreshCw className={`w-4 h-4 ${logsFetching ? 'animate-spin' : ''}`} />
            Actualizar
          </button>
        </div>
      </div>

      {/* Retención */}
      <div className="glass-card p-4 flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-2 text-xs font-semibold text-brand-400 uppercase tracking-wider w-full sm:w-auto">
          <Clock className="w-3.5 h-3.5" />
          Retención
        </div>
        <span className="text-xs text-muted-foreground">Conservar los eventos de los últimos</span>
        <input
          type="number"
          min={1}
          max={3650}
          value={retentionValue}
          onChange={(e) => setRetentionInput(e.target.value)}
          aria-label="Días de retención"
          className="input-field font-mono w-24"
        />
        <span className="text-xs text-muted-foreground">días. Cada noche se borran los más antiguos.</span>
        <button
          onClick={() => retentionMutation.mutate(retentionNumber)}
          disabled={!retentionValid || retentionMutation.isPending || retentionValue === String(auditSettings?.retention_days)}
          className="btn-primary py-1.5 px-3 text-xs"
        >
          Guardar
        </button>
        {retentionInput !== null && !retentionValid && (
          <span className="text-xs text-red-400">Ingresa un número entre 1 y 3650.</span>
        )}
      </div>

      {/* Registros */}
      {logsLoading ? (
        <div className="flex items-center justify-center h-48 text-muted-foreground gap-2">
          <RefreshCw className="w-5 h-5 animate-spin" />
          <span>Cargando registros...</span>
        </div>
      ) : !logsData?.items.length ? (
        <div className="glass-card p-12 text-center">
          <ClipboardList className="w-12 h-12 text-muted-foreground mx-auto mb-4" />
          <h3 className="text-lg font-semibold text-foreground mb-2">Sin eventos registrados</h3>
          <p className="text-sm text-muted-foreground">
            Los eventos del sistema aparecerán aquí conforme se realicen acciones.
          </p>
        </div>
      ) : (
        <>
          {/* Mobile: tarjetas */}
          <div className="md:hidden space-y-3">
            {logsData.items.map((group) => (
              <LogCard key={group.id} group={group} onOpen={() => setSelectedGroup(group)} />
            ))}
          </div>

          {/* Desktop: tabla */}
          <div className="hidden md:block glass-card overflow-hidden">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Fecha / Hora</th>
                  <th>Evento</th>
                  <th>Entidad</th>
                  <th>Detalle</th>
                  <th>Usuario</th>
                  <th>IP</th>
                </tr>
              </thead>
              <tbody>
                {logsData.items.map((group) => {
                  const log = group.items[0]
                  return (
                  <tr key={group.id} className="hover:bg-secondary/30 transition-colors">
                    <td className="whitespace-nowrap">
                      <span className="text-xs font-mono text-muted-foreground">
                        {formatLogDate(log.created_at, hour12)}
                      </span>
                    </td>
                    <td>
                      <div className="flex items-center gap-1.5">
                        <AuditActionBadge action={log.action} />
                        <AuditLogGroupButton group={group} onOpen={() => setSelectedGroup(group)} />
                      </div>
                    </td>
                    <td>
                      {log.entity_name ? (
                        <div>
                          <span className="text-xs font-medium text-foreground">{log.entity_name}</span>
                          {log.entity_type && (
                            <span className="block text-[10px] text-muted-foreground">{log.entity_type}</span>
                          )}
                        </div>
                      ) : (
                        <span className="text-xs text-muted-foreground">—</span>
                      )}
                    </td>
                    <td><AuditDetail detail={log.detail} /></td>
                    <td>
                      <span className="text-xs text-foreground font-medium">
                        {log.user_name ?? <span className="text-muted-foreground italic">Sistema</span>}
                      </span>
                    </td>
                    <td>
                      <code className="text-[10px] text-muted-foreground font-mono">
                        {log.ip_address ?? '—'}
                      </code>
                    </td>
                  </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </>
      )}

      {/* Paginación */}
      {logTotalPages > 1 && (
        <div className="flex items-center justify-between">
          <span className="text-xs text-muted-foreground">
            Página {logPage} de {logTotalPages} · {logsData?.total} grupos
          </span>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setLogPage((p) => Math.max(p - 1, 1))}
              disabled={logPage === 1}
              className="btn-secondary py-1.5 px-3 text-xs"
            >
              Anterior
            </button>
            <button
              onClick={() => setLogPage((p) => Math.min(p + 1, logTotalPages))}
              disabled={logPage === logTotalPages}
              className="btn-secondary py-1.5 px-3 text-xs"
            >
              Siguiente
            </button>
          </div>
        </div>
      )}

      <AuditLogGroupModal
        group={selectedGroup}
        hour12={hour12}
        onClose={() => setSelectedGroup(null)}
      />
    </div>
  )
}
