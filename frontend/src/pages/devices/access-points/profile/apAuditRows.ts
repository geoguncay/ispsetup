/**
 * Convierte el historial de auditoría de un AP en filas de la tabla de historial.
 */
import { ACTION_LABELS, type AuditLogRecord } from '@/components/auditLogMeta'
import { HIDDEN_AUDIT_ACTIONS, connectionEvent, type HistoryRow } from '@/pages/devices/shared/deviceHistory'
export function auditToRows(items: AuditLogRecord[]): HistoryRow[] {
  return items.filter((item) => !HIDDEN_AUDIT_ACTIONS.has(item.action)).map((item): HistoryRow => {
    const conn = connectionEvent(item.action)
    return {
      key: `e-${item.id}`,
      kind: conn ? 'conexion' : 'configuracion',
      at: item.created_at,
      event: conn?.event ?? { label: ACTION_LABELS[item.action] ?? item.action, className: 'bg-brand-500/10 text-brand-400 border border-brand-500/20' },
      details: typeof item.detail?.summary === 'string' ? [item.detail.summary] : [],
      by: item.user_name ?? 'Sistema',
      connectivity: conn?.connectivity,
    }
  })
}

