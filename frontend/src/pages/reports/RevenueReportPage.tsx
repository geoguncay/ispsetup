import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  Receipt, Loader2, DollarSign, Percent, CreditCard, Users, FileText, Filter, RotateCcw,
} from 'lucide-react'
import {
  BarChart, Bar, Cell, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend,
} from 'recharts'
import api from '@/services/api'
import { RevenuePeriodModal } from './RevenuePeriodModal'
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
import type { RevenuePeriodPoint, RevenueReport } from '@/pages/reports/shared'

const METHOD_OPTIONS = [
  { value: 'cash', label: 'Efectivo' },
  { value: 'transfer', label: 'Transferencia' },
  { value: 'card', label: 'Tarjeta' },
  { value: 'deposit', label: 'Depósito' },
]

export function RevenueReportPage() {
  const [groupBy, setGroupBy] = useState<'day' | 'month' | 'quarter' | 'year'>('month')
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [siteId, setSiteId] = useState('')
  const [routerId, setRouterId] = useState('')
  const [planId, setPlanId] = useState('')
  const [method, setMethod] = useState('')
  const [selectedPeriod, setSelectedPeriod] = useState<string | null>(null)

  const { sites, routers, plans } = useReportCatalogs()
  const filteredRouters = useMemo(
    () => (siteId ? routers.filter((r) => r.site_id === siteId) : routers),
    [routers, siteId],
  )

  const invalidRange = Boolean(dateFrom && dateTo && dateFrom > dateTo)

  const params = useMemo(() => {
    const p: Record<string, string> = { group_by: groupBy }
    if (dateFrom) p.date_from = dateFrom
    if (dateTo) p.date_to = dateTo
    if (siteId) p.site_id = siteId
    if (routerId) p.router_id = routerId
    if (planId) p.plan_id = planId
    if (method) p.method = method
    return p
  }, [groupBy, dateFrom, dateTo, siteId, routerId, planId, method])

  const extraFilters = useMemo(() => {
    const p: Record<string, string> = {}
    if (siteId) p.site_id = siteId
    if (routerId) p.router_id = routerId
    if (planId) p.plan_id = planId
    if (method) p.method = method
    return p
  }, [siteId, routerId, planId, method])

  const hasExtraFilters = Boolean(siteId || routerId || planId || method)

  const { data, isLoading } = useQuery<RevenueReport>({
    queryKey: ['reports-revenue', params],
    queryFn: async () => (await api.get('/reports/revenue', { params })).data,
    enabled: !invalidRange,
  })

  const clearExtraFilters = () => {
    setSiteId('')
    setRouterId('')
    setPlanId('')
    setMethod('')
  }

  const periodLabel = data
    ? `${formatShortDate(data.date_from)} — ${formatShortDate(data.date_to)}`
    : undefined

  const rateAccent =
    data?.collection_rate_pct == null
      ? 'text-muted-foreground'
      : data.collection_rate_pct >= 85
        ? 'text-emerald-400'
        : data.collection_rate_pct >= 60
          ? 'text-amber-400'
          : 'text-red-400'

  return (
    <div className="space-y-4">
      <ReportHeader
        title="Reporte de Ingresos"
        description="Análisis de recaudación, comparación contra facturación, métodos de pago y cobradores."
        icon={DollarSign}
        periodLabel={periodLabel}
        actions={<ExportButtons reportType="revenue" params={params} disabled={invalidRange} />}
      />

      {/* Filtros */}
      <div className="glass-card p-4 space-y-3">
        <div className="flex flex-col xl:flex-row xl:items-end justify-between gap-3">
          <DateRangeFilters
            dateFrom={dateFrom}
            dateTo={dateTo}
            onFrom={setDateFrom}
            onTo={setDateTo}
            presets={['today', '7d', '30d', 'this_month', 'last_month', '3m', 'this_year']}
          />

          <div className="flex flex-wrap items-end gap-2">
            <div className="flex flex-col gap-1">
              <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Agrupar por</label>
              <select
                value={groupBy}
                onChange={(e) => setGroupBy(e.target.value as typeof groupBy)}
                className="input-field !py-1.5 text-xs"
              >
                <option value="day">Día</option>
                <option value="month">Mes</option>
                <option value="quarter">Trimestre</option>
                <option value="year">Año</option>
              </select>
            </div>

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
              <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Método</label>
              <select
                value={method}
                onChange={(e) => setMethod(e.target.value)}
                className="input-field !py-1.5 text-xs"
              >
                <option value="">Todos</option>
                {METHOD_OPTIONS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
              </select>
            </div>

            {hasExtraFilters && (
              <button
                type="button"
                onClick={clearExtraFilters}
                className="btn-secondary !py-1.5 !px-2.5 text-xs"
                title="Limpiar filtros"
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
              label="Recaudado"
              value={formatMoney(data.total_amount)}
              icon={DollarSign}
              accent="text-emerald-400"
              trend={{ value: data.growth_pct }}
              sublabel={`Anterior: ${formatMoney(data.previous_period_amount)}`}
            />
            <KpiCard
              label="Facturado"
              value={formatMoney(data.total_invoiced)}
              icon={FileText}
              accent="text-sky-400"
              sublabel={data.total_invoiced > 0 ? 'Facturas emitidas' : 'Sin facturas en rango'}
            />
            <KpiCard
              label="Cobranza"
              value={data.collection_rate_pct !== null ? `${data.collection_rate_pct.toFixed(1)}%` : '—'}
              icon={Percent}
              accent={rateAccent}
              sublabel="Recaudado / Facturado"
            />
            <KpiCard
              label="Pagos"
              value={data.total_payments.toLocaleString('es-EC')}
              icon={Receipt}
              sublabel="Completados"
            />
            <KpiCard
              label="Ticket prom."
              value={formatMoney(data.avg_ticket)}
              icon={CreditCard}
              sublabel="Promedio por pago"
            />
            <KpiCard
              label="ARPU"
              value={formatMoney(data.arpu)}
              icon={Users}
              sublabel={`${data.active_clients_count} clientes activos`}
            />
          </div>

          {/* Gráfica Facturado vs Recaudado */}
          <div className="glass-card relative z-10 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <div>
                <h3 className="text-sm font-semibold text-foreground">Facturado vs. Recaudado por período</h3>
                <p className="text-[11px] text-muted-foreground">
                  Haz clic sobre una barra verde para ver el detalle diario y acumulado de ese período.
                </p>
              </div>
              {Object.keys(data.filters_applied).length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                  <Filter className="w-3 h-3 text-brand-400" />
                  {Object.entries(data.filters_applied).map(([k, v]) => (
                    <span key={k} className="px-2 py-0.5 rounded bg-secondary/40 border border-border/50">
                      {k}: <strong className="text-foreground">{v}</strong>
                    </span>
                  ))}
                </div>
              )}
            </div>
            {data.by_period.length === 0 ? (
              <div className="h-[240px] flex items-center justify-center text-xs text-muted-foreground">
                Sin movimientos registrados en el rango seleccionado.
              </div>
            ) : (
              <ResponsiveContainer width="100%" height={280}>
                <BarChart accessibilityLayer={false} data={data.by_period} barCategoryGap="22%">
                  <CartesianGrid strokeDasharray="3 3" opacity={0.15} />
                  <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} tickFormatter={(v) => `$${v}`} />
                  <Tooltip
                    {...TOOLTIP_STYLE}
                    formatter={(v: number, name: string) => [formatMoney(Number(v)), name]}
                  />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  <Bar
                    dataKey="invoiced_amount"
                    name="Facturado"
                    fill="#38bdf8"
                    fillOpacity={0.55}
                    radius={[4, 4, 0, 0]}
                    maxBarSize={44}
                  />
                  <Bar
                    dataKey="amount"
                    name="Recaudado"
                    fill="#10b981"
                    radius={[4, 4, 0, 0]}
                    maxBarSize={44}
                    cursor="pointer"
                    onClick={(p) => setSelectedPeriod((p as unknown as RevenuePeriodPoint).label)}
                  >
                    {data.by_period.map((p) => (
                      <Cell
                        key={p.label}
                        fill="#10b981"
                        fillOpacity={selectedPeriod && selectedPeriod !== p.label ? 0.45 : 1}
                      />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>

          {/* Desgloses */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Por plan */}
            <div className="glass-card overflow-hidden">
              <h3 className="text-sm font-semibold text-foreground p-4 pb-0">Por plan</h3>
              <div className="overflow-x-auto">
                <table className="w-full text-sm mt-2">
                  <thead>
                    <tr className="text-left text-[11px] uppercase text-muted-foreground border-b border-border/50">
                      <th className="px-4 py-2">Plan</th>
                      <th className="px-4 py-2 text-right">Monto</th>
                      <th className="px-4 py-2 text-right">%</th>
                      <th className="px-4 py-2 text-right">Pagos</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.by_plan.length === 0 ? (
                      <tr><td colSpan={4} className="px-4 py-6 text-center text-xs text-muted-foreground">Sin pagos</td></tr>
                    ) : data.by_plan.map((p) => (
                      <tr key={p.plan_name} className="border-b border-border/30 last:border-0">
                        <td className="px-4 py-2 font-medium">{p.plan_name}</td>
                        <td className="px-4 py-2 text-right font-mono">{formatMoney(p.amount)}</td>
                        <td className="px-4 py-2"><ShareBar pct={p.share_pct} color="bg-emerald-500" /></td>
                        <td className="px-4 py-2 text-right text-muted-foreground">{p.payments_count}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Por sitio */}
            <div className="glass-card overflow-hidden">
              <h3 className="text-sm font-semibold text-foreground p-4 pb-0">Por sitio</h3>
              <div className="overflow-x-auto">
                <table className="w-full text-sm mt-2">
                  <thead>
                    <tr className="text-left text-[11px] uppercase text-muted-foreground border-b border-border/50">
                      <th className="px-4 py-2">Sitio</th>
                      <th className="px-4 py-2 text-right">Monto</th>
                      <th className="px-4 py-2 text-right">%</th>
                      <th className="px-4 py-2 text-right">Pagos</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.by_site.length === 0 ? (
                      <tr><td colSpan={4} className="px-4 py-6 text-center text-xs text-muted-foreground">Sin pagos</td></tr>
                    ) : data.by_site.map((s) => (
                      <tr key={s.site_name} className="border-b border-border/30 last:border-0">
                        <td className="px-4 py-2 font-medium">{s.site_name}</td>
                        <td className="px-4 py-2 text-right font-mono">{formatMoney(s.amount)}</td>
                        <td className="px-4 py-2"><ShareBar pct={s.share_pct} color="bg-sky-500" /></td>
                        <td className="px-4 py-2 text-right text-muted-foreground">{s.payments_count}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Por método de pago */}
            <div className="glass-card overflow-hidden">
              <h3 className="text-sm font-semibold text-foreground p-4 pb-0">Por método de pago</h3>
              <div className="overflow-x-auto">
                <table className="w-full text-sm mt-2">
                  <thead>
                    <tr className="text-left text-[11px] uppercase text-muted-foreground border-b border-border/50">
                      <th className="px-4 py-2">Método</th>
                      <th className="px-4 py-2 text-right">Monto</th>
                      <th className="px-4 py-2 text-right">%</th>
                      <th className="px-4 py-2 text-right">Pagos</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.by_method.length === 0 ? (
                      <tr><td colSpan={4} className="px-4 py-6 text-center text-xs text-muted-foreground">Sin pagos</td></tr>
                    ) : data.by_method.map((m) => (
                      <tr key={m.method} className="border-b border-border/30 last:border-0">
                        <td className="px-4 py-2 font-medium">{m.label}</td>
                        <td className="px-4 py-2 text-right font-mono">{formatMoney(m.amount)}</td>
                        <td className="px-4 py-2"><ShareBar pct={m.share_pct} color="bg-violet-500" /></td>
                        <td className="px-4 py-2 text-right text-muted-foreground">{m.payments_count}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Por cobrador */}
            <div className="glass-card overflow-hidden">
              <h3 className="text-sm font-semibold text-foreground p-4 pb-0">Por cobrador / usuario</h3>
              <div className="overflow-x-auto">
                <table className="w-full text-sm mt-2">
                  <thead>
                    <tr className="text-left text-[11px] uppercase text-muted-foreground border-b border-border/50">
                      <th className="px-4 py-2">Usuario</th>
                      <th className="px-4 py-2 text-right">Monto</th>
                      <th className="px-4 py-2 text-right">%</th>
                      <th className="px-4 py-2 text-right">Pagos</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.by_collector.length === 0 ? (
                      <tr><td colSpan={4} className="px-4 py-6 text-center text-xs text-muted-foreground">Sin pagos</td></tr>
                    ) : data.by_collector.map((c) => (
                      <tr key={c.user_name} className="border-b border-border/30 last:border-0">
                        <td className="px-4 py-2 font-medium">{c.user_name}</td>
                        <td className="px-4 py-2 text-right font-mono">{formatMoney(c.amount)}</td>
                        <td className="px-4 py-2"><ShareBar pct={c.share_pct} color="bg-amber-500" /></td>
                        <td className="px-4 py-2 text-right text-muted-foreground">{c.payments_count}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </>
      )}

      {selectedPeriod && (
        <RevenuePeriodModal
          label={selectedPeriod}
          groupBy={groupBy}
          dateFrom={dateFrom}
          extraFilters={extraFilters}
          onClose={() => setSelectedPeriod(null)}
        />
      )}
    </div>
  )
}
