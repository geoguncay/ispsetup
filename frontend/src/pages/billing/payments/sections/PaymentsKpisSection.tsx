/**
 * Indicadores de cobros del periodo y desglose por método.
 */
import { ComponentType, Dispatch, SetStateAction } from 'react'
import { DollarSign } from 'lucide-react'
import { KpiCard } from '@/pages/reports/shared'
interface PaymentsKpisSectionProps {
  breakdownCards: Array<{ key: string; label: string; total: number; style: { accent: string; icon: ComponentType<{ className?: string }> } }>
  count: number
  method: string
  money: (value: number) => string
  setMethod: Dispatch<SetStateAction<string>>
  setPage: Dispatch<SetStateAction<number>>
  total_collected: number
  voided_count: number
  voided_total: number
}

export function PaymentsKpisSection({ breakdownCards, count, method, money, setMethod, setPage, total_collected, voided_count, voided_total }: PaymentsKpisSectionProps) {
  return (
    <>
      {/* ── KPIs (estilo KpiCard de Reportes) ── */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <KpiCard
          label="Total Recaudado"
          value={money(Number(total_collected))}
          icon={DollarSign}
          accent="text-emerald-400"
          sublabel={
            voided_count > 0
              ? `${count} pago${count === 1 ? '' : 's'} · ${voided_count} anulado${voided_count === 1 ? '' : 's'} (${money(voided_total)})`
              : `${count} ${count === 1 ? 'pago vigente' : 'pagos vigentes'}`
          }
        />

        {breakdownCards.map((card) => {
          const Icon = card.style.icon
          const isActive = method === card.key
          return (
            <button
              key={card.key}
              type="button"
              onClick={() => { setMethod(isActive ? '' : card.key); setPage(1) }}
              className={`glass-card p-4 flex flex-col justify-between text-left transition-all cursor-pointer hover:border-brand-500/40 ${
                isActive ? 'ring-1 ring-brand-400/60 border-brand-500/50 bg-brand-500/5' : ''
              }`}
            >
              <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-muted-foreground min-w-0">
                <Icon className="w-3.5 h-3.5 flex-shrink-0" />
                <span className="truncate">{card.label}</span>
              </div>
              <div className={`text-lg sm:text-xl font-bold mt-1.5 font-mono ${card.style.accent}`}>
                {money(card.total)}
              </div>
              <p className="text-[11px] text-muted-foreground mt-1 truncate">
                {total_collected > 0
                  ? `${((card.total / total_collected) * 100).toFixed(1)}% del total`
                  : '0.0% del total'}
              </p>
            </button>
          )
        })}
      </div>
    </>
  )
}
