import { useQuery } from '@tanstack/react-query'
import api from '@/services/api'
import { ACTION_LABELS } from '@/components/auditLogMeta'
import { DeviceHistoryTable } from '@/pages/devices/shared/DeviceHistoryTable'
import { FAIL_CLASS, NEUTRAL_CLASS, OK_CLASS, KIND_CLASSES, type HistoryRow } from '@/pages/devices/shared/deviceHistory'
import { useDateFormat } from '@/hooks/useDateFormat'
import { formatDate } from '@/lib/utils'
import type { ClientPlan } from '../types'

// Acciones de auditoría que ya se muestran desde su propia fuente (planes y suspensiones).
const COVERED_ACTIONS = new Set(['SUSPEND_CLIENT', 'ACTIVATE_CLIENT', 'ASSIGN_PLAN'])

interface HistoryTabProps {
  clientId: string | undefined
  suspensionHistory: any[]
  isLoadingSuspensions: boolean
}

/** Historial del cliente: planes, suspensiones y cambios de auditoría, en la misma tabla que los equipos. */
export function HistoryTab({ clientId: id, suspensionHistory, isLoadingSuspensions }: HistoryTabProps) {
  const dateFormat = useDateFormat()

  const { data: planHistory = [], isLoading: isLoadingPlans } = useQuery<ClientPlan[]>({
    queryKey: ['client-plans', id],
    queryFn: async () => (await api.get(`/clients/${id}/plans`)).data,
  })

  // La auditoría solo la ve un administrador: si falla (403), el historial sigue con las otras fuentes.
  const { data: auditLogs = [], isLoading: isLoadingAudit } = useQuery<any[]>({
    queryKey: ['client-audit', id],
    queryFn: async () => {
      try {
        const { data } = await api.get('/audit-logs', { params: { entity_type: 'Client', entity_id: id, limit: 200 } })
        return data.items
      } catch {
        return []
      }
    },
    retry: false,
  })

  const planRows: HistoryRow[] = planHistory.map((p): HistoryRow => ({
    key: `plan-${p.id}`,
    kind: 'cliente',
    at: p.fecha_inicio,
    event: { label: 'Plan asignado', className: KIND_CLASSES.cliente },
    details: p.plan
      ? [
        p.plan.name,
        `${p.plan.speed_down_mbps}/${p.plan.speed_up_mbps} Mbps · $${Number(p.plan.price).toFixed(2)}/mes`,
        p.fecha_fin ? `Hasta ${formatDate(p.fecha_fin, dateFormat)}` : 'Vigente',
      ]
      : ['Plan eliminado'],
    by: '—',
  }))

  const suspensionRows: HistoryRow[] = suspensionHistory.flatMap((s): HistoryRow[] => {
    const rows: HistoryRow[] = [{
      key: `susp-${s.id}`,
      kind: 'cliente',
      at: s.suspended_at,
      event: { label: 'Cliente suspendido', className: FAIL_CLASS },
      details: s.reason ? [s.reason] : [],
      by: s.user_name ? `${s.user_name} (manual)` : 'Sistema',
    }]
    if (s.reactivated_at) {
      rows.push({
        key: `react-${s.id}`,
        kind: 'cliente',
        at: s.reactivated_at,
        event: { label: 'Cliente reactivado', className: OK_CLASS },
        details: [],
        by: '—',
      })
    }
    return rows
  })

  const auditRows: HistoryRow[] = auditLogs
    .filter((a) => !COVERED_ACTIONS.has(a.action))
    .map((a): HistoryRow => ({
      key: `audit-${a.id}`,
      kind: 'cliente',
      at: a.created_at,
      event: {
        label: a.detail?.summary ?? ACTION_LABELS[a.action] ?? a.action,
        className: NEUTRAL_CLASS,
      },
      details: Array.isArray(a.detail?.fields_changed) ? [`Campos: ${a.detail.fields_changed.join(', ')}`] : [],
      by: a.user_name ?? 'Sistema',
    }))

  const loading = isLoadingPlans || isLoadingSuspensions || isLoadingAudit

  return (
    <DeviceHistoryTable
      rows={[...planRows, ...suspensionRows, ...auditRows]}
      loading={loading}
      emptyText="Sin eventos en el historial."
    />
  )
}
