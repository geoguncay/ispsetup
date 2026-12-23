/**
 * Planes del archivo sin coincidencia en el sistema.
 */
import { Dispatch, SetStateAction } from 'react'
import { Loader2 } from 'lucide-react'
import type { PlanOption, PlanDraft } from './types'
interface ImportPlansSectionProps {
  createPlan: (draft: PlanDraft) => Promise<void>
  creatingPlan: PlanDraft | null
  dbPlans: PlanOption[]
  planBusy: boolean
  planMappings: Record<string, string>
  setCreatingPlan: Dispatch<SetStateAction<PlanDraft | null>>
  setPlanMappings: Dispatch<SetStateAction<Record<string, string>>>
  unresolvedPlans: string[]
}

export function ImportPlansSection({ createPlan, creatingPlan, dbPlans, planBusy, planMappings, setCreatingPlan, setPlanMappings, unresolvedPlans }: ImportPlansSectionProps) {
  return (
    <>
      {/* Planes sin coincidencia */}
      {unresolvedPlans.length > 0 && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 space-y-2">
          <p className="text-xs font-semibold text-amber-300">
            {unresolvedPlans.length} plan{unresolvedPlans.length > 1 ? 'es' : ''} del archivo no coincide{unresolvedPlans.length > 1 ? 'n' : ''} con los registrados. Elige a cuál corresponde{unresolvedPlans.length > 1 ? 'n' : ''}:
          </p>
          <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
            {unresolvedPlans.map(name => (
              <div key={name} className="space-y-1.5">
                <div className="flex items-center justify-between gap-3 text-xs">
                  <span className="font-mono text-foreground truncate">{name}</span>
                  <div className="flex items-center gap-2 shrink-0">
                    <select
                      value={planMappings[name] ?? ''}
                      onChange={e => setPlanMappings(m => ({ ...m, [name]: e.target.value }))}
                      className="input-field w-56 text-xs cursor-pointer"
                    >
                      <option value="">-- Elegir plan --</option>
                      {dbPlans.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                    <button
                      type="button"
                      onClick={() => {
                        const mb = name.match(/(\d+)\s*m(?:b|bps)?\b/i)?.[1] ?? ''
                        setCreatingPlan(creatingPlan?.name === name ? null : { name, down: mb, up: mb, price: '' })
                      }}
                      className="text-brand-400 hover:underline cursor-pointer whitespace-nowrap"
                    >
                      Crear plan
                    </button>
                  </div>
                </div>
                {creatingPlan?.name === name && (
                  <div className="flex flex-wrap items-end gap-2 p-2 rounded-lg bg-secondary/30 border border-border/40 text-[11px]">
                    {([['down', 'Bajada (Mbps)'], ['up', 'Subida (Mbps)'], ['price', 'Precio mensual']] as const).map(([k, label]) => (
                      <label key={k} className="flex flex-col gap-1 w-28">
                        <span className="font-semibold text-foreground">{label}</span>
                        <input
                          type="number" min="0" step={k === 'price' ? '0.01' : '1'}
                          value={creatingPlan[k]}
                          onChange={e => setCreatingPlan({ ...creatingPlan, [k]: e.target.value })}
                          className="input-field text-xs"
                        />
                      </label>
                    ))}
                    <button
                      type="button"
                      disabled={planBusy || !(+creatingPlan.down > 0 && +creatingPlan.up > 0 && +creatingPlan.price > 0)}
                      onClick={() => void createPlan(creatingPlan)}
                      className="btn-primary px-3 py-1.5 text-xs disabled:opacity-50 flex items-center gap-1"
                    >
                      {planBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : null} Crear «{name}»
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setPlanMappings(m => ({ ...m, ...Object.fromEntries(unresolvedPlans.map(n => [n, ''])) }))}
            className="text-[11px] text-muted-foreground hover:text-foreground underline cursor-pointer"
          >
            Importar sin plan (los clientes PPPoE sin plan quedarán con error)
          </button>
        </div>
      )}
    </>
  )
}
