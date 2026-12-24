import { useMemo, useState } from 'react'
import { useChartXAxisLayout } from '@/components/charts/chartXAxis'
import { useQuery } from '@tanstack/react-query'
import {
  Users, Loader2, UserCheck, UserX, TrendingUp, TrendingDown, DollarSign, Wifi, RotateCcw,
} from 'lucide-react'
import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend } from 'recharts'
import api from '@/services/api'
import {
  ExportButtons,
  DateRangeFilters,
  KpiCard,
  ReportHeader,
  ShareBar,
  TOOLTIP_STYLE,
  formatMoney,
  formatShortDate,
  useReportCatalogs,
} from '@/pages/reports/shared'
import type { ClientsReport } from '@/pages/reports/shared'

const MEDIUM_OPTIONS = [
  { value: 'fiber', label: 'Fibra óptica' },
  { value: 'radio', label: 'Radioenlace' },
  { value: 'unspecified', label: 'Sin especificar' },
]

export function ClientsReportPage() {
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [siteId, setSiteId] = useState('')
  const [routerId, setRouterId] = useState('')
  const [planId, setPlanId] = useState('')
  const [medium, setMedium] = useState('')
  const [locationTab, setLocationTab] = useState<'site' | 'router'>('site')

  const { sites, routers, plans } = useReportCatalogs()
  const filteredRouters = useMemo(
    () => (siteId ? routers.filter((r) => r.site_id === siteId) : routers),
    [routers, siteId],
  )

  const invalidRange = Boolean(dateFrom && dateTo && dateFrom > dateTo)

  const params = useMemo(() => {
    const p: Record<string, string> = {}
    if (dateFrom) p.date_from = dateFrom
    if (dateTo) p.date_to = dateTo
    if (siteId) p.site_id = siteId
    if (routerId) p.router_id = routerId
    if (planId) p.plan_id = planId
    if (medium) p.medium = medium
    return p
  }, [dateFrom, dateTo, siteId, routerId, planId, medium])

  const hasExtraFilters = Boolean(siteId || routerId || planId || medium)

  const { data, isLoading } = useQuery<ClientsReport>({
    queryKey: ['reports-clients', params],
    queryFn: async () => (await api.get('/reports/clients', { params })).data,
    enabled: !invalidRange,
  })

  const periodLabel = data
    ? `${formatShortDate(data.date_from)} — ${formatShortDate(data.date_to)}`
    : undefined

  const locations = data ? (locationTab === 'site' ? data.by_site : data.by_router) : []

  const xAxis = useChartXAxisLayout()
  return (
    <div className="space-y-4">
      <ReportHeader
        title="Reporte de Clientes"
        description="Crecimiento, retención, bajas, reactivaciones y distribución actual de la base de suscriptores."
        icon={Users}
        periodLabel={periodLabel}
        actions={<ExportButtons reportType="clients" params={params} disabled={invalidRange} />}
      />

      {/* Filtros */}
      <div className="glass-card p-4">
        <div className="flex flex-col xl:flex-row xl:items-end justify-between gap-3">
          <DateRangeFilters
            dateFrom={dateFrom}
            dateTo={dateTo}
            onFrom={setDateFrom}
            onTo={setDateTo}
            presets={['30d', 'this_month', 'last_month', '3m', 'this_year']}
          />

          <div className="flex flex-wrap items-end gap-2">
            <div className="flex flex-col gap-1">
              <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Sitio</label>
              <select
                value={siteId}
                onChange={(e) => { setSiteId(e.target.value); setRouterId('') }}
                className="input-field !py-1.5 text-xs max-w-[160px]"
              >
                <option value="">Todos</option>
                {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Router</label>
              <select
                value={routerId}
                onChange={(e) => setRouterId(e.target.value)}
                className="input-field !py-1.5 text-xs max-w-[160px]"
              >
                <option value="">Todos</option>
                {filteredRouters.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
              </select>
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Plan</label>
              <select
                value={planId}
                onChange={(e) => setPlanId(e.target.value)}
                className="input-field !py-1.5 text-xs max-w-[160px]"
              >
                <option value="">Todos</option>
                {plans.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Medio</label>
              <select
                value={medium}
                onChange={(e) => setMedium(e.target.value)}
                className="input-field !py-1.5 text-xs"
              >
                <option value="">Todos</option>
                {MEDIUM_OPTIONS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
              </select>
            </div>

            {hasExtraFilters && (
              <button
                type="button"
                onClick={() => { setSiteId(''); setRouterId(''); setPlanId(''); setMedium('') }}
                className="btn-secondary !py-1.5 !px-2.5 text-xs"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Limpiar</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {isLoading || !data ? (
        <div className="glass-card p-12 flex justify-center">
          <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
        </div>
      ) : (
        <>
          {/* KPIs */}
          <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
            <KpiCard
              label="Total clientes"
              value={data.total_clients.toLocaleString('es-EC')}
              icon={Users}
              sublabel={`Retención: ${data.retention_rate_pct.toFixed(1)}%`}
            />
            <KpiCard
              label="Activos"
              value={data.active_clients.toLocaleString('es-EC')}
              icon={UserCheck}
              accent="text-emerald-400"
              sublabel={`${data.online_clients} en línea · ${data.offline_clients} offline`}
            />
            <KpiCard
              label="Suspendidos"
              value={data.suspended_clients.toLocaleString('es-EC')}
              icon={UserX}
              accent="text-amber-400"
              sublabel={`${data.reactivated_in_period} reactivaciones en rango`}
            />
            <KpiCard
              label="Crecimiento neto"
              value={`${data.net_growth >= 0 ? '+' : ''}${data.net_growth}`}
              icon={data.net_growth >= 0 ? TrendingUp : TrendingDown}
              accent={data.net_growth >= 0 ? 'text-emerald-400' : 'text-red-400'}
              sublabel={`${data.new_in_period} altas · ${data.churned_in_period} bajas`}
            />
            <KpiCard
              label="Tasa de bajas"
              value={`${data.churn_rate_pct.toFixed(1)}%`}
              icon={TrendingDown}
              accent={data.churn_rate_pct > 5 ? 'text-red-400' : 'text-foreground'}
              sublabel={`${data.churned_in_period} planes cancelados`}
            />
            <KpiCard
              label="MRR estimado"
              value={formatMoney(data.estimated_mrr)}
              icon={DollarSign}
              accent="text-sky-400"
              sublabel="Planes activos vigentes"
            />
          </div>

          {/* Evolución mensual (Gráfica + tabla) */}
          <div className="glass-card p-4 space-y-4">
            <div>
              <h3 className="text-sm font-semibold text-foreground">Evolución mensual</h3>
              <p className="text-[11px] text-muted-foreground">
                Altas de suscriptores, suspensiones, reactivaciones y cancelaciones de plan mes a mes.
              </p>
            </div>
            <ResponsiveContainer width="100%" height={280}>
              <AreaChart accessibilityLayer={false} data={data.evolution}>
                <CartesianGrid strokeDasharray="3 3" opacity={0.15} />
                <XAxis dataKey="label" {...xAxis} />
                <YAxis tick={{ fontSize: 11 }} allowDecimals={false} />
                <Tooltip {...TOOLTIP_STYLE} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Area type="monotone" dataKey="new_clients" name="Nuevos" stroke="#10b981" fill="#10b98133" />
                <Area type="monotone" dataKey="reactivated_events" name="Reactivaciones" stroke="#38bdf8" fill="#38bdf822" />
                <Area type="monotone" dataKey="suspended_events" name="Suspensiones" stroke="#f59e0b" fill="#f59e0b33" />
                <Area type="monotone" dataKey="churned_clients" name="Bajas" stroke="#ef4444" fill="#ef444433" />
              </AreaChart>
            </ResponsiveContainer>

            {data.evolution.length > 0 && (
              <div className="overflow-x-auto border-t border-border/50 pt-3">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-left text-[11px] uppercase text-muted-foreground border-b border-border/50">
                      <th className="px-3 py-1.5">Mes</th>
                      <th className="px-3 py-1.5 text-right">Nuevos</th>
                      <th className="px-3 py-1.5 text-right">Susp. Auto</th>
                      <th className="px-3 py-1.5 text-right">Susp. Manual</th>
                      <th className="px-3 py-1.5 text-right">Reactiv.</th>
                      <th className="px-3 py-1.5 text-right">Bajas</th>
                      <th className="px-3 py-1.5 text-right">Neto</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.evolution.map((e) => (
                      <tr key={e.label} className="border-b border-border/20 last:border-0">
                        <td className="px-3 py-1.5 font-mono">{e.label}</td>
                        <td className="px-3 py-1.5 text-right text-emerald-400 font-medium">{e.new_clients}</td>
                        <td className="px-3 py-1.5 text-right text-amber-400">{e.auto_suspended_events}</td>
                        <td className="px-3 py-1.5 text-right text-muted-foreground">{e.manual_suspended_events}</td>
                        <td className="px-3 py-1.5 text-right text-sky-400">{e.reactivated_events}</td>
                        <td className="px-3 py-1.5 text-right text-red-400">{e.churned_clients}</td>
                        <td className={`px-3 py-1.5 text-right font-mono font-semibold ${e.net_growth >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                          {e.net_growth >= 0 ? '+' : ''}{e.net_growth}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Distribución por Plan y Ubicación */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="glass-card overflow-hidden">
              <h3 className="text-sm font-semibold text-foreground p-4 pb-0">Distribución por plan</h3>
              <div className="overflow-x-auto">
                <table className="w-full text-sm mt-2">
                  <thead>
                    <tr className="text-left text-[11px] uppercase text-muted-foreground border-b border-border/50">
                      <th className="px-4 py-2">Plan</th>
                      <th className="px-4 py-2 text-right">Activos</th>
                      <th className="px-4 py-2 text-right">Susp.</th>
                      <th className="px-4 py-2 text-right">%</th>
                      <th className="px-4 py-2 text-right">MRR</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.by_plan.length === 0 ? (
                      <tr><td colSpan={5} className="px-4 py-6 text-center text-xs text-muted-foreground">Sin clientes</td></tr>
                    ) : data.by_plan.map((p) => (
                      <tr key={p.plan_name} className="border-b border-border/30 last:border-0">
                        <td className="px-4 py-2 font-medium">{p.plan_name}</td>
                        <td className="px-4 py-2 text-right text-emerald-400">{p.active_clients}</td>
                        <td className="px-4 py-2 text-right text-amber-400">{p.suspended_clients}</td>
                        <td className="px-4 py-2"><ShareBar pct={p.share_pct} color="bg-brand-500" /></td>
                        <td className="px-4 py-2 text-right font-mono">{formatMoney(p.mrr)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="glass-card overflow-hidden">
              <div className="flex items-center justify-between px-4 pt-4">
                <h3 className="text-sm font-semibold text-foreground">
                  {locationTab === 'site' ? 'Clientes por sitio' : 'Clientes por router'}
                </h3>
                <div className="flex gap-1 bg-secondary/30 p-0.5 rounded-lg border border-border/50">
                  {(['site', 'router'] as const).map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setLocationTab(t)}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors ${
                        locationTab === t
                          ? 'bg-brand-500/20 text-brand-300'
                          : 'text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      {t === 'site' ? 'Sitios' : 'Routers'}
                    </button>
                  ))}
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm mt-2">
                  <thead>
                    <tr className="text-left text-[11px] uppercase text-muted-foreground border-b border-border/50">
                      <th className="px-4 py-2">{locationTab === 'site' ? 'Sitio' : 'Router'}</th>
                      <th className="px-4 py-2 text-right">Activos</th>
                      <th className="px-4 py-2 text-right">Susp.</th>
                      <th className="px-4 py-2 text-right">Total</th>
                      <th className="px-4 py-2 text-right">%</th>
                    </tr>
                  </thead>
                  <tbody>
                    {locations.length === 0 ? (
                      <tr><td colSpan={5} className="px-4 py-6 text-center text-xs text-muted-foreground">Sin registros</td></tr>
                    ) : locations.map((loc) => (
                      <tr key={loc.name} className="border-b border-border/30 last:border-0">
                        <td className="px-4 py-2 font-medium">{loc.name}</td>
                        <td className="px-4 py-2 text-right text-emerald-400">{loc.active_clients}</td>
                        <td className="px-4 py-2 text-right text-amber-400">{loc.suspended_clients}</td>
                        <td className="px-4 py-2 text-right font-semibold">{loc.total_clients}</td>
                        <td className="px-4 py-2"><ShareBar pct={loc.share_pct} color="bg-sky-500" /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* Medio físico y Método de acceso */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="glass-card p-4 space-y-3">
              <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
                <Wifi className="w-4 h-4 text-brand-400" /> Medio de última milla
              </h3>
              <div className="space-y-2.5">
                {data.by_medium.map((m) => (
                  <div key={m.key} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-foreground">{m.label}</span>
                      <span className="font-mono text-muted-foreground">
                        {m.count} ({m.share_pct.toFixed(1)}%)
                      </span>
                    </div>
                    <div className="w-full h-2 bg-secondary/40 rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full ${m.key === 'fiber' ? 'bg-cyan-500' : m.key === 'radio' ? 'bg-violet-500' : 'bg-slate-500'}`}
                        style={{ width: `${Math.min(100, m.share_pct)}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="glass-card p-4 space-y-3">
              <h3 className="text-sm font-semibold text-foreground">Método de aprovisionamiento</h3>
              <div className="space-y-2.5">
                {data.by_access_method.map((a) => (
                  <div key={a.key} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-foreground">{a.label}</span>
                      <span className="font-mono text-muted-foreground">
                        {a.count} ({a.share_pct.toFixed(1)}%)
                      </span>
                    </div>
                    <div className="w-full h-2 bg-secondary/40 rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full ${a.key === 'pppoe' ? 'bg-emerald-500' : 'bg-amber-500'}`}
                        style={{ width: `${Math.min(100, a.share_pct)}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
