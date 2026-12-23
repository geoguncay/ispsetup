/**
 * Listado de planes (tarjetas o estado vacío).
 */
import { Dispatch, SetStateAction } from 'react'
import { Trash2, Edit2, Zap, ArrowDown, ArrowUp, PlusCircle, Gauge, Star, CalendarClock, Wrench } from 'lucide-react'
import { computePriceBreakdown } from '@/lib/pricing'
import { effectiveTaxRate, MEDIUM_LABELS, PLAN_CATEGORY_LABELS, PLAN_STATUS_LABELS } from '@/lib/plans'
import { Badge } from '../../shared'
import { OpenChangeNote } from '../../changes/OpenChangeNote'
import { useCancelChange, useOpenChanges } from '../../changes/changes'
import { Plan, STATUS_TONES, STATUS_HINTS, hasAdvancedConfig, formatFupSummary } from '../planModel'
interface PlansListSectionProps {
  cancelChange: ReturnType<typeof useCancelChange>
  globalTaxRate: number
  isAdmin: boolean
  openChanges: NonNullable<ReturnType<typeof useOpenChanges>['data']>
  openDialog: (plan: Plan | null) => void
  plans: Plan[]
  setConfirmDelete: Dispatch<SetStateAction<string | null>>
  setDeleteErrorMessage: Dispatch<SetStateAction<string | null>>
  taxName: string
  visiblePlans: Plan[]
}

export function PlansListSection({ cancelChange, globalTaxRate, isAdmin, openChanges, openDialog, plans, setConfirmDelete, setDeleteErrorMessage, taxName, visiblePlans }: PlansListSectionProps) {
  return (
    <>
      {plans.length === 0 ? (
        <div className="glass-card p-12 text-center">
          <Zap className="w-12 h-12 text-muted-foreground mx-auto mb-4" />
          <h3 className="text-lg font-semibold text-foreground mb-2">Sin planes registrados</h3>
          <p className="text-muted-foreground text-sm mb-6">
            Agrega tu primer plan de internet para comenzar a registrar clientes.
          </p>
          {isAdmin && (
            <button onClick={() => openDialog(null)} className="btn-primary mx-auto">
              <PlusCircle className="w-4 h-4" />
              Agregar primer plan
            </button>
          )}
        </div>
      ) : visiblePlans.length === 0 ? (
        <div className="glass-card p-8 text-center text-sm text-muted-foreground">No hay planes con este estado.</div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {visiblePlans.map((plan) => {
            const status = plan.status ?? 'active'
            const rate = effectiveTaxRate(plan, globalTaxRate)
            const planMode = plan.price_includes_tax === false ? 'excluded' : 'included'
            const b = computePriceBreakdown(plan.price, rate, planMode)
            return (
              <div
                key={plan.id}
                className={`glass-card relative overflow-hidden flex flex-col justify-between group hover:border-brand-500/30 hover:-translate-y-0.5 transition-all duration-300 ${status === 'discontinued' ? 'opacity-70' : ''}`}
              >
                <div className="h-[3px] w-full bg-gradient-to-r from-brand-500 to-brand-400/40" />

                <div className="p-5 flex-1 flex flex-col">
                  <div className="flex items-start justify-between mb-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-9 h-9 shrink-0 bg-brand-900/30 rounded-lg flex items-center justify-center border border-brand-800/40">
                        {plan.highlight ? <Star className="w-4.5 h-4.5 text-amber-400" /> : <Zap className="w-4.5 h-4.5 text-brand-400" />}
                      </div>
                      <div className="min-w-0">
                        <h3 className="text-base font-semibold text-foreground truncate leading-tight">{plan.name}</h3>
                        <div className="flex flex-wrap items-center gap-1 mt-1">
                          <Badge tone={STATUS_TONES[status]} title={STATUS_HINTS[status]}>{PLAN_STATUS_LABELS[status]}</Badge>
                          <Badge tone="blue">{PLAN_CATEGORY_LABELS[plan.category ?? 'residential']}</Badge>
                          {plan.medium && <Badge tone="slate">{MEDIUM_LABELS[plan.medium]}</Badge>}
                          {hasAdvancedConfig(plan) && <Badge tone="brand" title="Ráfaga (burst) configurada">Ráfaga</Badge>}
                          {plan.fup_enabled && <Badge tone="amber" title="Reducción de ancho de banda por consumo">FUP</Badge>}
                        </div>
                      </div>
                    </div>
                    <div className="text-right shrink-0 pl-2">
                      <div className="text-xl font-bold text-brand-400 font-mono leading-none">${b.total.toFixed(2)}</div>
                      <div className="text-[10px] text-muted-foreground font-mono mt-1">
                        {planMode === 'excluded' ? `$${b.subtotal.toFixed(2)} + ${rate}% ${taxName}` : `${taxName} ${rate}% incluido`}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center rounded-lg border border-border/50 divide-x divide-border/50 mb-3 overflow-hidden">
                    <div className="flex-1 flex items-center gap-2 p-2.5">
                      <ArrowDown className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      <div>
                        <p className="text-[10px] text-muted-foreground leading-none mb-1">Bajada</p>
                        <p className="text-sm font-semibold text-foreground font-mono leading-none">{plan.speed_down_mbps} Mbps</p>
                      </div>
                    </div>
                    <div className="flex-1 flex items-center gap-2 p-2.5">
                      <ArrowUp className="w-3.5 h-3.5 text-brand-400 shrink-0" />
                      <div>
                        <p className="text-[10px] text-muted-foreground leading-none mb-1">Subida</p>
                        <p className="text-sm font-semibold text-foreground font-mono leading-none">{plan.speed_up_mbps} Mbps</p>
                      </div>
                    </div>
                  </div>

                  {(plan.commitment_months || plan.default_installation_type_name) && (
                    <div className="space-y-1 mb-3 text-[11px] text-muted-foreground">
                      {plan.commitment_months && (
                        <p className="flex items-center gap-1.5"><CalendarClock className="w-3.5 h-3.5" />Permanencia de {plan.commitment_months} meses</p>
                      )}
                      {plan.default_installation_type_name && (
                        <p className="flex items-center gap-1.5"><Wrench className="w-3.5 h-3.5" />{plan.default_installation_type_name}</p>
                      )}
                    </div>
                  )}

                  <div className="flex gap-3 text-[13px] mb-3 px-0.5">
                    <span className="flex items-center gap-1 font-medium text-emerald-400">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                      {plan.active_clients ?? 0} Activos
                    </span>
                    <span className="flex items-center gap-1 font-medium text-amber-400">
                      <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                      {plan.suspended_clients ?? 0} Suspendidos
                    </span>
                  </div>

                  {openChanges.filter((c) => c.plan_id === plan.id).map((c) => (
                    <div key={c.id} className="mb-3">
                      <OpenChangeNote
                        change={c}
                        canCancel={isAdmin}
                        cancelling={cancelChange.isPending && cancelChange.variables === c.id}
                        onCancel={() => cancelChange.mutate(c.id)}
                      />
                    </div>
                  ))}

                  {formatFupSummary(plan) && (
                    <div className="flex items-center gap-2 bg-amber-500/10 border border-amber-500/20 rounded-lg px-2.5 py-2 text-[11px] text-amber-400">
                      <Gauge className="w-3.5 h-3.5 shrink-0" />
                      <span>{formatFupSummary(plan)}</span>
                    </div>
                  )}
                </div>

                {isAdmin && (
                  <div className="flex items-center justify-end gap-2 border-t border-border/50 px-5 py-3">
                    <button onClick={() => openDialog(plan)} className="btn-secondary py-1.5 px-3 text-xs" title="Editar plan">
                      <Edit2 className="w-3.5 h-3.5" />
                      Editar
                    </button>
                    <button
                      onClick={() => { setConfirmDelete(plan.id); setDeleteErrorMessage(null) }}
                      className="btn-destructive py-1.5 px-3 text-xs"
                      title="Eliminar plan"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Eliminar
                    </button>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </>
  )
}
