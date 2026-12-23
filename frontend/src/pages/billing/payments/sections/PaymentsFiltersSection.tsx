/**
 * Filtros de pagos: periodo, método, cobrador y búsqueda.
 */
import { Dispatch, SetStateAction } from 'react'
import { Ban, ChevronLeft, ChevronRight, RotateCcw, Search } from 'lucide-react'
import { usePaymentMethods } from '@/hooks/usePaymentMethods'
import type { CollectorSummary, Period } from '../paymentsTypes'
import { PERIODS } from '../paymentsUtils'
interface PaymentsFiltersSectionProps {
  atPresent: boolean
  changePeriod: (next: Period) => void
  collectorId: string
  collectors: CollectorSummary[]
  customFrom: string
  customInvalid: boolean
  customTo: string
  goTo: (dir: -1 | 1) => void
  hasExtraFilters: boolean
  includeVoided: boolean
  isCustom: boolean
  method: string
  methods: ReturnType<typeof usePaymentMethods>['methods']
  money: (value: number) => string
  period: Period
  rangeLabel: string
  resetExtraFilters: () => void
  searchInput: string
  setCollectorId: Dispatch<SetStateAction<string>>
  setCustomFrom: Dispatch<SetStateAction<string>>
  setCustomTo: Dispatch<SetStateAction<string>>
  setIncludeVoided: Dispatch<SetStateAction<boolean>>
  setMethod: Dispatch<SetStateAction<string>>
  setPage: Dispatch<SetStateAction<number>>
  setSearchInput: Dispatch<SetStateAction<string>>
  todayISO: string
  voided_count: number
}

export function PaymentsFiltersSection({ atPresent, changePeriod, collectorId, collectors, customFrom, customInvalid, customTo, goTo, hasExtraFilters, includeVoided, isCustom, method, methods, money, period, rangeLabel, resetExtraFilters, searchInput, setCollectorId, setCustomFrom, setCustomTo, setIncludeVoided, setMethod, setPage, setSearchInput, todayISO, voided_count }: PaymentsFiltersSectionProps) {
  return (
    <>
      {/* ── Filtros (estilo Reportes) ── */}
      <div className="glass-card p-4 space-y-3">
        {/* Fila 1: Periodo + navegación */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {PERIODS.map((p) => {
              const active = period === p.id
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => changePeriod(p.id)}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium border transition-colors cursor-pointer ${
                    active
                      ? 'bg-brand-500/20 text-brand-300 border-brand-500/40'
                      : 'bg-secondary/20 text-muted-foreground border-border/50 hover:text-foreground hover:bg-secondary/40'
                  }`}
                >
                  {p.label}
                </button>
              )
            })}
          </div>

          {!isCustom && (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => goTo(-1)}
                aria-label="Periodo anterior"
                className="p-1.5 rounded-md border border-border/60 bg-secondary/20 hover:bg-secondary/50 text-foreground cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <span className="text-xs font-medium text-foreground min-w-[9.5rem] text-center font-mono">
                {rangeLabel || '…'}
              </span>
              <button
                type="button"
                onClick={() => goTo(1)}
                disabled={atPresent}
                aria-label="Periodo siguiente"
                className="p-1.5 rounded-md border border-border/60 bg-secondary/20 hover:bg-secondary/50 text-foreground cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>

        {/* Fila 2: Campos etiquetados compactos */}
        <div className="flex flex-wrap items-end gap-2 pt-1 border-t border-border/40">
          {isCustom && (
            <>
              <div className="flex flex-col gap-1">
                <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Desde</label>
                <input
                  type="date"
                  value={customFrom}
                  max={todayISO}
                  onChange={(e) => { setCustomFrom(e.target.value); setPage(1) }}
                  className="input-field !py-1.5 text-xs"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Hasta</label>
                <input
                  type="date"
                  value={customTo}
                  max={todayISO}
                  onChange={(e) => { setCustomTo(e.target.value); setPage(1) }}
                  className="input-field !py-1.5 text-xs"
                />
              </div>
            </>
          )}

          <div className="flex flex-col gap-1 flex-1 min-w-[200px]">
            <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Buscar</label>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Cliente, cédula o referencia..."
                className="input-field !py-1.5 !pl-8 text-xs w-full"
              />
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Método</label>
            <select
              value={method}
              onChange={(e) => { setMethod(e.target.value); setPage(1) }}
              className="input-field !py-1.5 text-xs max-w-[160px]"
            >
              <option value="">Todos</option>
              {methods.map((m) => (
                <option key={m.value} value={m.value}>{m.label}</option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Cobrador</label>
            <select
              value={collectorId}
              onChange={(e) => { setCollectorId(e.target.value); setPage(1) }}
              className="input-field !py-1.5 text-xs max-w-[180px]"
            >
              <option value="">Todos</option>
              {collectors
                .filter((c) => Boolean(c.user_id))
                .map((c) => (
                  <option key={c.user_id!} value={c.user_id!}>
                    {c.user_name} ({money(c.total)})
                  </option>
                ))}
            </select>
          </div>

          <button
            type="button"
            onClick={() => { setIncludeVoided((v) => !v); setPage(1) }}
            className={`px-2.5 py-1.5 rounded-md text-xs font-medium border transition-colors inline-flex items-center gap-1.5 cursor-pointer ${
              includeVoided
                ? 'bg-rose-500/20 text-rose-300 border-rose-500/40'
                : 'bg-secondary/20 text-muted-foreground border-border/50 hover:text-foreground hover:bg-secondary/40'
            }`}
          >
            <Ban className="w-3.5 h-3.5" />
            <span>Anulados{voided_count > 0 ? ` (${voided_count})` : ''}</span>
          </button>

          {hasExtraFilters && (
            <button
              type="button"
              onClick={resetExtraFilters}
              className="btn-secondary !py-1.5 !px-2.5 text-xs"
              title="Limpiar filtros"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {customInvalid && (
          <p className="text-xs text-red-400">La fecha «Desde» no puede ser posterior a «Hasta».</p>
        )}
      </div>
    </>
  )
}
