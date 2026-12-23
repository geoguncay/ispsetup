/**
 * Indicadores (KPI) de facturación.
 */
import { AlertTriangle, CheckCircle2, Clock, Receipt } from 'lucide-react'
import { KpiCard } from '@/pages/reports/shared'
import { type InvoiceSummaryStats } from '../types'
interface InvoicesKpisSectionProps {
  summary: InvoiceSummaryStats
  money: (value: number) => string
}

export function InvoicesKpisSection({ summary, money }: InvoicesKpisSectionProps) {
  return (
    <>
    {/* ── KPIs (KpiCard de Reportes) ── */}
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
      <KpiCard
        label="Recaudado"
        value={money(summary.total_collected)}
        icon={CheckCircle2}
        accent="text-emerald-400"
        sublabel="Incluye abonos parciales"
      />
      <KpiCard
        label="Pendiente"
        value={money(summary.total_pending)}
        icon={Clock}
        accent="text-amber-400"
        sublabel={`${summary.count_pending + summary.count_partial} abierta${summary.count_pending + summary.count_partial === 1 ? '' : 's'} sin vencer`}
      />
      <KpiCard
        label="Vencido"
        value={money(summary.total_overdue)}
        icon={AlertTriangle}
        accent="text-rose-400"
        sublabel={`${summary.count_overdue} factura${summary.count_overdue === 1 ? '' : 's'} en mora`}
      />
      <KpiCard
        label="Total facturado"
        value={money(summary.total_billed)}
        icon={Receipt}
        sublabel={`${summary.billable_count} facturable${summary.billable_count === 1 ? '' : 's'} (sin anuladas)`}
      />
    </div>
    </>
  )
}
