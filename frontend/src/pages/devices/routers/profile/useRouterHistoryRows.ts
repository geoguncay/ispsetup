import type { ComponentType } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Server, Wifi, WifiOff, Download, UserPlus, UserX, UserCheck, Zap, ToggleLeft, RefreshCw } from 'lucide-react'
import api from '@/services/api'
import { HIDDEN_AUDIT_ACTIONS, NEUTRAL_CLASS, connectionEvent, useAlertHistoryRows, useDeviceLogRows, type HistoryRow } from '@/pages/devices/shared/deviceHistory'
import { describeEvent } from './eventDescription'

export const AUDIT_META: Record<string, { label: string; color: string; icon: ComponentType<any> }> = {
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

const AUDIT_FETCH_LIMIT = 200

interface AuditEntry {
  id: string
  action: string
  user_name: string | null
  entity_name: string | null
  detail: Record<string, unknown> | null
  ip_address: string | null
  created_at: string
}

interface ConnectionEvent {
  id: string
  action: string
  detail: Record<string, unknown>
  created_at: string
}

/**
 * Filas del historial de un router: conexión (todos los roles), cambios de auditoría (solo administradores),
 * alertas y, con Debug activo, logs del sistema RouterOS. Las usan la pestaña Historial y la actividad reciente.
 */
export function useRouterHistoryRows(routerId: string | undefined, pollingPaused: boolean, showLogs: boolean): { rows: HistoryRow[]; loading: boolean } {
  // La auditoría solo la ve un administrador: si falla (403), el historial sigue con conexión, alertas y logs.
  const { data: audit, isLoading: loadingAudit } = useQuery<{ items: AuditEntry[]; total: number }>({
    queryKey: ['router-audit', routerId],
    queryFn: async () => (await api.get('/audit-logs', { params: { entity_id: routerId, limit: AUDIT_FETCH_LIMIT } })).data,
    enabled: Boolean(routerId),
    refetchInterval: pollingPaused ? false : 15_000,
    retry: false,
  })
  const { data: connectionEvents = [], isLoading: loadingConnection } = useQuery<ConnectionEvent[]>({
    queryKey: ['router-connection-events', routerId],
    queryFn: async () => (await api.get(`/routers/${routerId}/connection-events`, { params: { limit: AUDIT_FETCH_LIMIT } })).data,
    enabled: Boolean(routerId),
    refetchInterval: pollingPaused ? false : 15_000,
  })
  const alertRows = useAlertHistoryRows('Router', routerId, true, pollingPaused)
  const logRows = useDeviceLogRows(`/routers/${routerId}`, showLogs, pollingPaused)

  // Conexión y desconexión vienen de su propio endpoint (visible para técnicos); la auditoría aporta solo cambios.
  const connectionRows: HistoryRow[] = connectionEvents.map((event): HistoryRow => {
    const conn = connectionEvent(event.action)
    return {
      key: `c-${event.id}`,
      kind: 'conexion',
      at: event.created_at,
      event: conn?.event ?? { label: event.action, className: NEUTRAL_CLASS },
      details: describeEvent(event.action, event.detail),
      by: 'Sistema',
      connectivity: conn?.connectivity,
    }
  })

  const auditRows: HistoryRow[] = (audit?.items ?? [])
    .filter((entry) => !HIDDEN_AUDIT_ACTIONS.has(entry.action) && !connectionEvent(entry.action))
    .map((entry): HistoryRow => {
      const meta = AUDIT_META[entry.action]
      return {
        key: `e-${entry.id}`,
        kind: 'configuracion',
        at: entry.created_at,
        event: {
          label: meta?.label ?? entry.action,
          className: meta?.color ?? 'text-slate-400 bg-slate-500/10 border-slate-500/20',
        },
        details: describeEvent(entry.action, entry.detail),
        by: entry.user_name ?? 'Sistema',
      }
    })

  return {
    rows: [...connectionRows, ...auditRows, ...alertRows, ...logRows],
    loading: loadingAudit || loadingConnection,
  }
}
