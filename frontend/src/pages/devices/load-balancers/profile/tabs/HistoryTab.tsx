import { DeviceHistoryTable } from '@/pages/devices/shared/DeviceHistoryTable'
import { useAlertHistoryRows, useDeviceLogRows, type HistoryRow } from '@/pages/devices/shared/deviceHistory'
import type { ScriptRun } from '../types'
import { useHistoryRows, type HistoryRow as LbHistoryRow } from '../historyRows'

interface HistoryTabProps {
  loadBalancerId: string | undefined
  pollingPaused: boolean
  showLogs: boolean
  onSelectRun: (run: ScriptRun) => void
}

/** Historial del balanceador: conexión, puertos, scripts, alertas y (con Debug activo) logs del sistema RouterOS. */
export function HistoryTab({ loadBalancerId: id, pollingPaused, showLogs, onSelectRun }: HistoryTabProps) {
  const deviceRows = useHistoryRows(id, pollingPaused)
  const alertRows = useAlertHistoryRows('LoadBalancer', id, true, pollingPaused)
  const logRows = useDeviceLogRows(`/load-balancers/${id}`, showLogs, pollingPaused)

  const rows: HistoryRow[] = [
    ...deviceRows.map((row: LbHistoryRow): HistoryRow => ({
      ...row,
      onClick: row.run ? () => onSelectRun(row.run as ScriptRun) : undefined,
    })),
    ...alertRows,
    ...logRows,
  ]

  return (
    <DeviceHistoryTable
      rows={rows}
      emptyText="Aún no hay eventos registrados para este balanceador."
    />
  )
}
