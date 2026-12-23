/**
 * Pestañas de estadísticas e historial del AP.
 */
import { ClipboardList } from 'lucide-react'
import { type AccessPointDeviceDetail } from '@/services/accessPoints'
import { type AuditLogRecord } from '@/components/auditLogMeta'
import { ApStatsTab } from '../ApStatsTab'
import { DeviceHistoryTable } from '@/pages/devices/shared/DeviceHistoryTable'
import { useAlertHistoryRows } from '@/pages/devices/shared/deviceHistory'
import type { ApTab } from '../apProfileTypes'
import { auditToRows } from '../apAuditRows'
interface ApStatsHistorySectionProps {
  ap: AccessPointDeviceDetail
  effectiveTab: ApTab
  anyModalOpen: boolean
  alertHistory: ReturnType<typeof useAlertHistoryRows>
  history: AuditLogRecord[]
  loadingHistory: boolean
}

export function ApStatsHistorySection({ ap, effectiveTab, anyModalOpen, alertHistory, history, loadingHistory }: ApStatsHistorySectionProps) {
  return (
    <>
      {/* ── TAB: ESTADÍSTICAS ── */}
      {effectiveTab === 'stats' && <ApStatsTab apId={ap.id} pollingPaused={anyModalOpen} />}

      {/* ── TAB: HISTORIAL ── */}
      {effectiveTab === 'history' && (
        <div className="glass-card p-5 space-y-4">
          <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
            <ClipboardList className="w-4 h-4 text-brand-400" />
            Historial de eventos y cambios
          </h3>
          <DeviceHistoryTable
            rows={[...auditToRows(history), ...alertHistory]}
            loading={loadingHistory}
            emptyText="Sin eventos registrados."
          />
        </div>
      )}
    </>
  )
}
