import React from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  Server, Wifi, WifiOff, Download, UserPlus, UserX, UserCheck, Zap, ToggleLeft, RefreshCw,
} from 'lucide-react'
import api from '@/services/api'
import { DeviceHistoryTable } from '@/pages/devices/shared/DeviceHistoryTable'
import { HIDDEN_AUDIT_ACTIONS, connectionEvent, useAlertHistoryRows, useDeviceLogRows, type HistoryRow } from '@/pages/devices/shared/deviceHistory'
import { describeEvent } from '../eventDescription'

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

interface HistoryTabProps {
  routerId: string | undefined
  pollingPaused: boolean
  showLogs: boolean
}

/** Historial del router: eventos de auditoría, alertas y (con Debug activo) logs del sistema RouterOS. */
export function HistoryTab({ routerId: id, pollingPaused, showLogs }: HistoryTabProps) {
  const { data: audit, isLoading: loadingAudit } = useQuery<{ items: AuditEntry[]; total: number }>({
    queryKey: ['router-audit', id],
    queryFn: async () => (await api.get('/audit-logs', { params: { entity_id: id, limit: AUDIT_FETCH_LIMIT } })).data,
    enabled: Boolean(id),
    refetchInterval: pollingPaused ? false : 15_000,
  })
  const alertRows = useAlertHistoryRows('Router', id, true, pollingPaused)
  const logRows = useDeviceLogRows(`/routers/${id}`, showLogs, pollingPaused)

  const auditRows: HistoryRow[] = (audit?.items ?? []).filter((entry) => !HIDDEN_AUDIT_ACTIONS.has(entry.action)).map((entry): HistoryRow => {
    const conn = connectionEvent(entry.action)
    const meta = AUDIT_META[entry.action]
    return {
      key: `e-${entry.id}`,
      kind: conn ? 'conexion' : 'configuracion',
      at: entry.created_at,
      event: conn?.event ?? {
        label: meta?.label ?? entry.action,
        className: meta?.color ?? 'text-slate-400 bg-slate-500/10 border-slate-500/20',
      },
      details: describeEvent(entry.action, entry.detail),
      by: entry.user_name ?? 'Sistema',
      connectivity: conn?.connectivity,
    }
  })

  const rows = [...auditRows, ...alertRows, ...logRows]

  return (
    <DeviceHistoryTable
      rows={rows}
      loading={loadingAudit}
      emptyText="No hay eventos registrados para este router."
    />
  )
}
