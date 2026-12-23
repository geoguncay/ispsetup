/**
 * Tarjeta de filtros, pestañas por estado y filtro de facturas vencidas.
 */
import { Dispatch, SetStateAction } from 'react'
import { AlertTriangle, RotateCcw, Search } from 'lucide-react'
import { useReportCatalogs } from '@/pages/reports/shared'
import { type InvoiceListResponse, type InvoiceStatusFilter, type InvoiceSummaryStats } from '../types'
const STATUS_TABS: {
  id: InvoiceStatusFilter
  label: string
  countKey: keyof InvoiceSummaryStats
}[] = [
  { id: 'all', label: 'Todas', countKey: 'count_all' },
  { id: 'pending', label: 'Pendientes', countKey: 'count_pending' },
  { id: 'partial', label: 'Parciales', countKey: 'count_partial' },
  { id: 'overdue', label: 'Vencidas', countKey: 'count_overdue' },
  { id: 'paid', label: 'Pagadas', countKey: 'count_paid' },
  { id: 'cancelled', label: 'Anuladas', countKey: 'count_cancelled' },
]

interface InvoicesFiltersSectionProps {
  setPeriod: Dispatch<SetStateAction<string>>
  searchInput: string
  setSearchInput: Dispatch<SetStateAction<string>>
  statusFilter: InvoiceStatusFilter
  setStatusFilter: Dispatch<SetStateAction<InvoiceStatusFilter>>
  onlyOverdue: boolean
  setOnlyOverdue: Dispatch<SetStateAction<boolean>>
  period: string
  periods: InvoiceListResponse['periods']
  siteId: string
  setSiteId: Dispatch<SetStateAction<string>>
  routerId: string
  setRouterId: Dispatch<SetStateAction<string>>
  dateFrom: string
  setDateFrom: Dispatch<SetStateAction<string>>
  dateTo: string
  setDateTo: Dispatch<SetStateAction<string>>
  sites: ReturnType<typeof useReportCatalogs>['sites']
  filteredRouters: ReturnType<typeof useReportCatalogs>['routers']
  hasActiveFilters: boolean
  invalidRange: boolean
  resetFilters: () => void
  setPage: Dispatch<SetStateAction<number>>
  summary: InvoiceSummaryStats
}

export function InvoicesFiltersSection({ setPeriod, searchInput, setSearchInput, statusFilter, setStatusFilter, onlyOverdue, setOnlyOverdue, period, periods, siteId, setSiteId, routerId, setRouterId, dateFrom, setDateFrom, dateTo, setDateTo, sites, filteredRouters, hasActiveFilters, invalidRange, resetFilters, setPage, summary }: InvoicesFiltersSectionProps) {
  return (
    <>
    {/* ── Filtros (estilo Reportes) ── */}
    <div className="glass-card p-4 space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <div className="flex flex-col gap-1 flex-1 min-w-[200px]">
          <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Buscar</label>
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Cliente, cédula o concepto..."
              className="input-field !py-1.5 !pl-8 text-xs w-full"
            />
          </div>
        </div>

        <div className="flex flex-col gap-1">
          <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Periodo</label>
          <select
            value={period}
            onChange={(e) => { setPeriod(e.target.value); setPage(1) }}
            className="input-field !py-1.5 text-xs max-w-[140px]"
          >
            <option value="">Todos</option>
            {periods.map((p) => (
              <option key={p} value={p}>{p}</option>
            ))}
          </select>
        </div>

        <div className="flex flex-col gap-1">
          <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Sitio</label>
          <select
            value={siteId}
            onChange={(e) => { setSiteId(e.target.value); setRouterId(''); setPage(1) }}
            className="input-field !py-1.5 text-xs max-w-[150px]"
          >
            <option value="">Todos</option>
            {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </div>

        <div className="flex flex-col gap-1">
          <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Router</label>
          <select
            value={routerId}
            onChange={(e) => { setRouterId(e.target.value); setPage(1) }}
            className="input-field !py-1.5 text-xs max-w-[150px]"
          >
            <option value="">Todos</option>
            {filteredRouters.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
        </div>

        <div className="flex flex-col gap-1">
          <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Desde</label>
          <input
            type="date"
            value={dateFrom}
            max={dateTo || undefined}
            onChange={(e) => { setDateFrom(e.target.value); setPage(1) }}
            className="input-field !py-1.5 text-xs"
          />
        </div>

        <div className="flex flex-col gap-1">
          <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Hasta</label>
          <input
            type="date"
            value={dateTo}
            min={dateFrom || undefined}
            onChange={(e) => { setDateTo(e.target.value); setPage(1) }}
            className="input-field !py-1.5 text-xs"
          />
        </div>

        {hasActiveFilters && (
          <button
            type="button"
            onClick={resetFilters}
            className="btn-secondary !py-1.5 !px-2.5 text-xs"
            title="Limpiar filtros"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {invalidRange && (
        <p className="text-xs text-red-400">La fecha «Desde» no puede ser posterior a «Hasta».</p>
      )}

      {/* Pestañas de estado + Solo vencidas */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-border/40">
        <div className="flex flex-wrap items-center gap-1.5">
          {STATUS_TABS.map((tab) => {
            const count = summary[tab.countKey]
            const active = statusFilter === tab.id
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => { setStatusFilter(tab.id); setPage(1) }}
                className={`px-2.5 py-1 rounded-md text-xs font-medium border transition-colors inline-flex items-center gap-1.5 cursor-pointer ${
                  active
                    ? 'bg-brand-500/20 text-brand-300 border-brand-500/40'
                    : 'bg-secondary/20 text-muted-foreground border-border/50 hover:text-foreground hover:bg-secondary/40'
                }`}
              >
                <span>{tab.label}</span>
                <span className="font-mono text-[10px] opacity-80">{count}</span>
              </button>
            )
          })}
        </div>

        <button
          type="button"
          onClick={() => { setOnlyOverdue((v) => !v); setPage(1) }}
          className={`px-2.5 py-1 rounded-md text-xs font-medium border transition-colors inline-flex items-center gap-1.5 cursor-pointer ${
            onlyOverdue
              ? 'bg-rose-500/20 text-rose-300 border-rose-500/40'
              : 'bg-secondary/20 text-muted-foreground border-border/50 hover:text-foreground hover:bg-secondary/40'
          }`}
        >
          <AlertTriangle className="w-3.5 h-3.5" />
          <span>Solo vencidas</span>
        </button>
      </div>
    </div>
    </>
  )
}
