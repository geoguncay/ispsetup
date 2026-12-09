import React, { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  Server, Wifi, WifiOff, Download, UserPlus, UserX, UserCheck, Zap, ToggleLeft,
  ClipboardList, RefreshCw, Loader2,
} from 'lucide-react'
import api from '@/services/api'
import { useTimeFormat } from '@/hooks/useDateFormat'
import { PaginationBar } from '@/pages/devices/shared/PaginationBar'
import { describeEvent } from '../eventDescription'

const PAGE_SIZE = 10

export const AUDIT_META: Record<string, { label: string; color: string; icon: React.ComponentType<any> }> = {
    CREATE_GATEWAY:  { label: 'Router creado',       color: 'text-emerald-400 bg-emerald-500/10 border-emerald-500/20', icon: Server },
    UPDATE_GATEWAY:  { label: 'Configuración editada', color: 'text-amber-400 bg-amber-500/10 border-amber-500/20',      icon: Server },
    DELETE_GATEWAY:  { label: 'Router eliminado',    color: 'text-red-400 bg-red-500/10 border-red-500/20',            icon: Server },
    GATEWAY_ONLINE:  { label: 'Conectado',            color: 'text-emerald-400 bg-emerald-500/10 border-emerald-500/20', icon: Wifi },
    GATEWAY_OFFLINE: { label: 'Desconectado',         color: 'text-red-400 bg-red-500/10 border-red-500/20',            icon: WifiOff },
    IMPORT_CLIENTS:  { label: 'Importación clientes', color: 'text-purple-400 bg-purple-500/10 border-purple-500/20',   icon: Download },
    CREATE_CLIENT:   { label: 'Cliente creado',       color: 'text-emerald-400 bg-emerald-500/10 border-emerald-500/20', icon: UserPlus },
    SUSPEND_CLIENT:  { label: 'Cliente suspendido',   color: 'text-orange-400 bg-orange-500/10 border-orange-500/20',   icon: UserX },
    ACTIVATE_CLIENT: { label: 'Cliente activado',     color: 'text-emerald-400 bg-emerald-500/10 border-emerald-500/20', icon: UserCheck },
    ASSIGN_PLAN:     { label: 'Plan asignado',        color: 'text-brand-400 bg-brand-500/10 border-brand-500/20',      icon: Zap },
    TOGGLE_QUEUE:    { label: 'Cola modificada',      color: 'text-amber-400 bg-amber-500/10 border-amber-500/20',      icon: ToggleLeft },
    TEST_GATEWAY_CONNECTION: { label: 'Prueba de conexión', color: 'text-sky-400 bg-sky-500/10 border-sky-500/20', icon: Wifi },
    ROUTER_CLIENT_SYNC: { label: 'Clientes sincronizados', color: 'text-brand-400 bg-brand-500/10 border-brand-500/20', icon: RefreshCw },
    SYNC_GATEWAY: { label: 'Router sincronizado', color: 'text-brand-400 bg-brand-500/10 border-brand-500/20', icon: RefreshCw },
    SYNC_PPPOE_PROFILES: { label: 'Perfiles PPPoE sincronizados', color: 'text-brand-400 bg-brand-500/10 border-brand-500/20', icon: RefreshCw },
    UPDATE_GATEWAY_QUEUE: { label: 'Cola padre actualizada', color: 'text-amber-400 bg-amber-500/10 border-amber-500/20', icon: ToggleLeft },
}

interface HistoryTabProps {
  routerId: string | undefined
  pollingPaused: boolean
}

/** Historial: eventos de auditoría de este router. */
export function HistoryTab({ routerId: id, pollingPaused }: HistoryTabProps) {
  const hour12 = useTimeFormat() === '12H'
  const [page, setPage] = useState(1)

  const { data: auditData, isFetching: fetchingAudit, refetch: refetchAudit } = useQuery<{
    items: Array<{
      id: string; action: string; user_name: string | null
      entity_name: string | null; detail: Record<string, unknown> | null
      ip_address: string | null; created_at: string
    }>
    total: number
  }>({
    queryKey: ['router-audit', id, page],
    queryFn: async () => {
      const { data } = await api.get('/audit-logs', {
        params: { entity_id: id, skip: (page - 1) * PAGE_SIZE, limit: PAGE_SIZE }
      })
      return data
    },
    placeholderData: (previous) => previous,
    refetchInterval: pollingPaused ? false : 15_000,
  })

  return (
            <div className="space-y-4 animate-fade-in">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <ClipboardList className="w-4 h-4 text-brand-400" />
                  <span className="text-sm font-semibold text-foreground">Historial de eventos</span>
                  {auditData && (
                    <span className="text-xs text-muted-foreground">
                      — {auditData.total} eventos
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => refetchAudit()}
                  disabled={fetchingAudit}
                  className="btn-secondary text-xs py-1.5 px-3"
                >
                  {fetchingAudit
                    ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    : <RefreshCw className="w-3.5 h-3.5" />}
                  Actualizar
                </button>
              </div>

              {fetchingAudit && !auditData ? (
                <div className="flex items-center justify-center py-12 text-muted-foreground gap-2">
                  <Loader2 className="w-5 h-5 animate-spin" />
                  <span className="text-sm">Cargando historial...</span>
                </div>
              ) : auditData && auditData.items.length > 0 ? (
                <div className="glass-card overflow-hidden overflow-x-auto">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Fecha / Hora</th>
                        <th>Evento</th>
                        <th>Detalle</th>
                        <th>Usuario</th>
                      </tr>
                    </thead>
                    <tbody>
                      {auditData.items.map((entry) => {
                        const meta = AUDIT_META[entry.action] ?? {
                          label: entry.action,
                          color: 'text-slate-400 bg-slate-500/10 border-slate-500/20',
                          icon: ClipboardList,
                        }
                        const Icon = meta.icon
                        const detailLines = describeEvent(entry.action, entry.detail)
                        return (
                          <tr key={entry.id} className="hover:bg-secondary/30 transition-colors">
                            <td className="md:whitespace-nowrap">
                              <span className="text-xs font-mono text-muted-foreground">
                                {new Date(entry.created_at).toLocaleString('es-EC', {
                                  day: '2-digit', month: '2-digit', year: '2-digit',
                                  hour: '2-digit', minute: '2-digit', second: '2-digit',
                                  hour12,
                                })}
                              </span>
                            </td>
                            <td className="md:whitespace-nowrap">
                              <span className={`inline-flex items-center gap-1.5 text-[10px] font-bold uppercase px-2 py-0.5 rounded-lg border ${meta.color}`}>
                                <Icon className="h-3" />
                                {meta.label}
                              </span>
                            </td>
                            <td>
                              {detailLines.length > 0 ? (
                                <ul className="space-y-0.5 text-xs text-muted-foreground">
                                  {detailLines.map((line) => <li key={line}>{line}</li>)}
                                </ul>
                              ) : (
                                <span className="text-xs text-muted-foreground">—</span>
                              )}
                            </td>
                            <td>
                              <span className="text-xs text-foreground font-medium">
                                {entry.user_name ?? (
                                  <span className="text-muted-foreground italic">Sistema</span>
                                )}
                              </span>
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="text-center py-12 text-muted-foreground text-sm border border-dashed border-border/40 rounded-xl">
                  <ClipboardList className="w-8 h-8 mx-auto mb-2 opacity-30" />
                  <p>No hay eventos registrados para este router.</p>
                </div>
              )}

              {auditData && (
                <PaginationBar page={page} pageSize={PAGE_SIZE} total={auditData.total} noun="eventos" onPageChange={setPage} />
              )}

              <p className="text-[11px] text-muted-foreground text-center">
                Se actualiza automáticamente cada 15 segundos
              </p>
            </div>
  )
}
