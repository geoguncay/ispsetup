/**
 * Filtros del reporte de salud de red: rango de fechas, sitio, router, plan y nivel.
 */
import { Dispatch, SetStateAction } from 'react'
import { RotateCcw } from 'lucide-react'
import { DateRangeFilters, useReportCatalogs } from '@/pages/reports/shared'
interface NhrFiltersSectionProps {
  dateFrom: string
  dateTo: string
  filteredRouters: ReturnType<typeof useReportCatalogs>['routers']
  hasExtraFilters: boolean
  healthLevel: string
  planId: string
  plans: ReturnType<typeof useReportCatalogs>['plans']
  resetPages: () => void
  routerId: string
  setHealthLevel: Dispatch<SetStateAction<string>>
  setPlanId: Dispatch<SetStateAction<string>>
  setRouterId: Dispatch<SetStateAction<string>>
  setSiteId: Dispatch<SetStateAction<string>>
  siteId: string
  sites: ReturnType<typeof useReportCatalogs>['sites']
  updateDateFrom: (v: string) => void
  updateDateTo: (v: string) => void
  updateHealthLevel: (v: string) => void
  updatePlanId: (v: string) => void
  updateRouterId: (v: string) => void
  updateSiteId: (v: string) => void
}

export function NhrFiltersSection({ dateFrom, dateTo, filteredRouters, hasExtraFilters, healthLevel, planId, plans, resetPages, routerId, setHealthLevel, setPlanId, setRouterId, setSiteId, siteId, sites, updateDateFrom, updateDateTo, updateHealthLevel, updatePlanId, updateRouterId, updateSiteId }: NhrFiltersSectionProps) {
  return (
    <>
      {/* Filtros */}
      <div className="glass-card p-4">
        <div className="flex flex-col xl:flex-row xl:items-end justify-between gap-3">
          <DateRangeFilters
            dateFrom={dateFrom}
            dateTo={dateTo}
            onFrom={updateDateFrom}
            onTo={updateDateTo}
            presets={['today', '7d', '30d', 'this_month', 'last_month', '3m']}
          />

          <div className="flex flex-wrap items-end gap-2">
            <div className="flex flex-col gap-1">
              <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Sitio</label>
              <select
                value={siteId}
                onChange={(e) => updateSiteId(e.target.value)}
                className="input-field !py-1.5 text-xs max-w-[155px]"
              >
                <option value="">Todos</option>
                {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Router</label>
              <select
                value={routerId}
                onChange={(e) => updateRouterId(e.target.value)}
                className="input-field !py-1.5 text-xs max-w-[155px]"
              >
                <option value="">Todos</option>
                {filteredRouters.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
              </select>
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Plan</label>
              <select
                value={planId}
                onChange={(e) => updatePlanId(e.target.value)}
                className="input-field !py-1.5 text-xs max-w-[155px]"
              >
                <option value="">Todos</option>
                {plans.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Salud</label>
              <select
                value={healthLevel}
                onChange={(e) => updateHealthLevel(e.target.value)}
                className="input-field !py-1.5 text-xs"
              >
                <option value="">Todos</option>
                <option value="offline">Fuera de línea</option>
                <option value="poor">Crítica</option>
                <option value="fair">Regular</option>
                <option value="good">Buena</option>
              </select>
            </div>

            {hasExtraFilters && (
              <button
                type="button"
                onClick={() => { setSiteId(''); setRouterId(''); setPlanId(''); setHealthLevel(''); resetPages() }}
                className="btn-secondary !py-1.5 !px-2.5 text-xs"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Limpiar</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </>
  )
}
