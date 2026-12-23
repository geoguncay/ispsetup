import { DeviceHistoryTable } from '@/pages/devices/shared/DeviceHistoryTable'
import { useRouterHistoryRows } from '../useRouterHistoryRows'

interface HistoryTabProps {
  routerId: string | undefined
  pollingPaused: boolean
  showLogs: boolean
}

/** Historial del router: conexión, cambios de auditoría, alertas y (con Debug activo) logs del sistema RouterOS. */
export function HistoryTab({ routerId, pollingPaused, showLogs }: HistoryTabProps) {
  const { rows, loading } = useRouterHistoryRows(routerId, pollingPaused, showLogs)
  return (
    <DeviceHistoryTable
      rows={rows}
      loading={loading}
      emptyText="No hay eventos registrados para este router."
    />
  )
}
