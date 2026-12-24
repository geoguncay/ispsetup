import { useMemo, useState } from 'react'
import { useChartXAxisLayout } from '@/components/charts/chartXAxis'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import {
  BarChart2, Loader2, Clock, ArrowDown, ArrowUp, Users, HardDrive, RotateCcw, ExternalLink,
} from 'lucide-react'
import {
  BarChart, Bar, AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend,
} from 'recharts'
import api from '@/services/api'
import { formatVolume } from '@/lib/traffic'
import {
  ExportButtons,
  DateRangeFilters,
  KpiCard,
  ReportHeader,
  ShareBar,
  TOOLTIP_STYLE,
  formatRateBps,
  formatShortDate,
  useReportCatalogs,
} from '@/pages/reports/shared'
import type { ConsumptionReport } from '@/pages/reports/shared'

export function ConsumptionReportPage() {
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [siteId, setSiteId] = useState('')
  const [routerId, setRouterId] = useState('')
  const [planId, setPlanId] = useState('')
  const [limit, setLimit] = useState('10')

  const { sites, routers, plans } = useReportCatalogs()
  const filteredRouters = useMemo(
    () => (siteId ? routers.filter((r) => r.site_id === siteId) : routers),
    [routers, siteId],
  )

  // Offset local del navegador en minutos (ej. Ecuador UTC-5 -> -300)
  const tzOffsetMinutes = useMemo(() => -new Date().getTimezoneOffset(), [])
  const invalidRange = Boolean(dateFrom && dateTo && dateFrom > dateTo)

  const params = useMemo(() => {
    const p: Record<string, string> = {
      limit,
      tz_offset_minutes: String(tzOffsetMinutes),
    }
    if (dateFrom) p.date_from = dateFrom
    if (dateTo) p.date_to = dateTo
    if (siteId) p.site_id = siteId
    if (routerId) p.router_id = routerId
    if (planId) p.plan_id = planId
    return p
  }, [dateFrom, dateTo, siteId, routerId, planId, limit, tzOffsetMinutes])

  const hasExtraFilters = Boolean(siteId || routerId || planId)

  const { data, isLoading } = useQuery<ConsumptionReport>({
    queryKey: ['reports-consumption', params],
    queryFn: async () => (await api.get('/reports/consumption', { params })).data,
    enabled: !invalidRange,
  })

  const periodLabel = data
    ? `${formatShortDate(data.date_from)} — ${formatShortDate(data.date_to)}`
    : undefined

  const sortedHours = useMemo(
    () => (data ? [...data.peak_hours].sort((a, b) => a.hour - b.hour) : []),
    [data],
  )

  const rxPct = data && data.total_bytes > 0 ? ((data.total_rx_bytes / data.total_bytes) * 100).toFixed(1) : '0.0'
  const txPct = data && data.total_bytes > 0 ? ((data.total_tx_bytes / data.total_bytes) * 100).toFixed(1) : '0.0'
  const peakHourObj = data?.peak_hours?.[0]

  const xAxis = useChartXAxisLayout()
  return (
    <div className="space-y-4">
      <ReportHeader
        title="Reporte de Consumo"
        description="Volumen de descarga/subida, tendencia diaria, horas pico en hora local y consumo por cliente, plan y router."
        icon={BarChart2}
        periodLabel={periodLabel}
        actions={<ExportButtons reportType="consumption" params={params} disabled={invalidRange} />}
      />

      {/* Filtros */}
      <div className="glass-card p-4">
        <div className="flex flex-col xl:flex-row xl:items-end justify-between gap-3">
          <DateRangeFilters
            dateFrom={dateFrom}
            dateTo={dateTo}
            onFrom={setDateFrom}
            onTo={setDateTo}
            presets={['today', '7d', '30d', 'this_month', 'last_month', '3m']}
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
              <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Top</label>
              <select
                value={limit}
                onChange={(e) => setLimit(e.target.value)}
                className="input-field !py-1.5 text-xs"
              >
                <option value="10">Top 10</option>
                <option value="20">Top 20</option>
                <option value="50">Top 50</option>
                <option value="100">Top 100</option>
              </select>
            </div>

            {hasExtraFilters && (
              <button
                type="button"
                onClick={() => { setSiteId(''); setRouterId(''); setPlanId('') }}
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
          <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3">
            <KpiCard
              label="Consumo total"
              value={formatVolume(data.total_bytes)}
              icon={HardDrive}
              sublabel={`${data.daily_trend.length} días con registro`}
            />
            <KpiCard
              label="Descarga (RX)"
              value={formatVolume(data.total_rx_bytes)}
              icon={ArrowDown}
              accent="text-cyan-400"
              sublabel={`${rxPct}% del total`}
            />
            <KpiCard
              label="Subida (TX)"
              value={formatVolume(data.total_tx_bytes)}
              icon={ArrowUp}
              accent="text-violet-400"
              sublabel={`${txPct}% del total`}
            />
            <KpiCard
              label="Prom. / cliente"
              value={formatVolume(data.avg_bytes_per_client)}
              icon={Users}
              sublabel={`${data.active_consumers} clientes con tráfico`}
            />
            <KpiCard
              label="Hora pico"
              value={data.peak_hour !== null ? `${String(data.peak_hour).padStart(2, '0')}:00` : '—'}
              icon={Clock}
              accent="text-amber-400"
              sublabel={peakHourObj ? `Volumen: ${formatVolume(peakHourObj.total_bytes)}` : 'Sin muestras'}
            />
          </div>

          {/* Gráficas: Tendencia diaria + Horas pico */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="glass-card p-4">
              <h3 className="text-sm font-semibold text-foreground mb-1">Tendencia diaria de consumo</h3>
              <p className="text-[11px] text-muted-foreground mb-3">Volumen diario agregado (Descarga vs. Subida).</p>
              {data.daily_trend.length === 0 ? (
                <div className="h-[230px] flex items-center justify-center text-xs text-muted-foreground">
                  Sin muestras de tráfico en el período.
                </div>
              ) : (
                <ResponsiveContainer width="100%" height={230}>
                  <AreaChart accessibilityLayer={false} data={data.daily_trend}>
                    <CartesianGrid strokeDasharray="3 3" opacity={0.15} />
                    <XAxis dataKey="date" tickFormatter={(d: string) => d.slice(5)} {...xAxis} />
                    <YAxis tick={{ fontSize: 10 }} tickFormatter={(v) => formatVolume(Number(v))} width={68} />
                    <Tooltip
                      {...TOOLTIP_STYLE}
                      formatter={(v: number, name: string) => [formatVolume(Number(v)), name]}
                    />
                    <Legend wrapperStyle={{ fontSize: 12 }} />
                    <Area type="monotone" dataKey="rx_bytes" name="Descarga (RX)" stackId="1" stroke="#06b6d4" fill="#06b6d433" />
                    <Area type="monotone" dataKey="tx_bytes" name="Subida (TX)" stackId="1" stroke="#8b5cf6" fill="#8b5cf633" />
                  </AreaChart>
                </ResponsiveContainer>
              )}
            </div>

            <div className="glass-card p-4">
              <h3 className="text-sm font-semibold text-foreground mb-1 flex items-center gap-2">
                <Clock className="w-4 h-4 text-amber-400" /> Horas pico (hora local)
              </h3>
              <p className="text-[11px] text-muted-foreground mb-3">Distribución horaria acumulada del tráfico.</p>
              {sortedHours.length === 0 ? (
                <div className="h-[230px] flex items-center justify-center text-xs text-muted-foreground">
                  Sin datos horarios en el período.
                </div>
              ) : (
                <ResponsiveContainer width="100%" height={230}>
                  <BarChart accessibilityLayer={false} data={sortedHours}>
                    <CartesianGrid strokeDasharray="3 3" opacity={0.15} />
                    <XAxis dataKey="hour" tickFormatter={(h) => `${h}h`} tick={{ fontSize: 10 }} />
                    <YAxis tick={{ fontSize: 10 }} tickFormatter={(v) => formatVolume(Number(v))} width={68} />
                    <Tooltip
                      {...TOOLTIP_STYLE}
                      formatter={(v: number, name: string) => [formatVolume(Number(v)), name]}
                      labelFormatter={(h) => `${String(h).padStart(2, '0')}:00`}
                    />
                    <Legend wrapperStyle={{ fontSize: 12 }} />
                    <Bar dataKey="rx_bytes" name="Descarga (RX)" stackId="a" fill="#06b6d4" />
                    <Bar dataKey="tx_bytes" name="Subida (TX)" stackId="a" fill="#8b5cf6" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              )}
            </div>
          </div>

          {/* Top consumidores */}
          <div className="glass-card overflow-hidden">
            <div className="flex items-center justify-between p-4 pb-0">
              <h3 className="text-sm font-semibold text-foreground">Top {limit} consumidores</h3>
              <span className="text-xs text-muted-foreground">{data.top_consumers.length} mostrados</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm mt-2">
                <thead>
                  <tr className="text-left text-[11px] uppercase text-muted-foreground border-b border-border/50">
                    <th className="px-4 py-2 w-8">#</th>
                    <th className="px-4 py-2">Cliente</th>
                    <th className="px-4 py-2">Plan</th>
                    <th className="px-4 py-2 hidden md:table-cell">Router</th>
                    <th className="px-4 py-2 text-right">RX</th>
                    <th className="px-4 py-2 text-right">TX</th>
                    <th className="px-4 py-2 text-right">Total</th>
                    <th className="px-4 py-2 text-right hidden sm:table-cell">% red</th>
                    <th className="px-4 py-2 text-right hidden lg:table-cell">Pico</th>
                  </tr>
                </thead>
                <tbody>
                  {data.top_consumers.map((c, idx) => (
                    <tr key={c.client_id} className="border-b border-border/30 last:border-0 hover:bg-secondary/20 transition-colors">
                      <td className="px-4 py-2 text-xs text-muted-foreground font-mono">{idx + 1}</td>
                      <td className="px-4 py-2">
                        <Link
                          to={`/clients/${c.client_id}`}
                          className="font-medium text-foreground hover:text-brand-400 inline-flex items-center gap-1 group"
                        >
                          <span>{c.client_name}</span>
                          <ExternalLink className="w-3 h-3 opacity-0 group-hover:opacity-100 transition-opacity" />
                        </Link>
                      </td>
                      <td className="px-4 py-2 text-muted-foreground">{c.plan_name ?? '—'}</td>
                      <td className="px-4 py-2 text-muted-foreground hidden md:table-cell">{c.router_name ?? '—'}</td>
                      <td className="px-4 py-2 text-right font-mono text-cyan-400 text-xs">{formatVolume(c.rx_bytes)}</td>
                      <td className="px-4 py-2 text-right font-mono text-violet-400 text-xs">{formatVolume(c.tx_bytes)}</td>
                      <td className="px-4 py-2 text-right font-mono font-semibold">{formatVolume(c.total_bytes)}</td>
                      <td className="px-4 py-2 hidden sm:table-cell"><ShareBar pct={c.share_pct} color="bg-cyan-500" /></td>
                      <td className="px-4 py-2 text-right font-mono text-xs text-muted-foreground hidden lg:table-cell">
                        {formatRateBps(c.peak_rate_bps)}
                      </td>
                    </tr>
                  ))}
                  {data.top_consumers.length === 0 && (
                    <tr>
                      <td colSpan={9} className="px-4 py-8 text-center text-muted-foreground text-xs">
                        Sin datos de tráfico en el período seleccionado.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Promedio por plan + Consumo por router */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="glass-card overflow-hidden">
              <h3 className="text-sm font-semibold text-foreground p-4 pb-0">Consumo por plan</h3>
              <div className="overflow-x-auto">
                <table className="w-full text-sm mt-2">
                  <thead>
                    <tr className="text-left text-[11px] uppercase text-muted-foreground border-b border-border/50">
                      <th className="px-4 py-2">Plan</th>
                      <th className="px-4 py-2 text-right">Clientes</th>
                      <th className="px-4 py-2 text-right">Prom./cli</th>
                      <th className="px-4 py-2 text-right">Total</th>
                      <th className="px-4 py-2 text-right">%</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.by_plan.length === 0 ? (
                      <tr><td colSpan={5} className="px-4 py-6 text-center text-xs text-muted-foreground">Sin datos</td></tr>
                    ) : data.by_plan.map((p) => (
                      <tr key={p.plan_name} className="border-b border-border/30 last:border-0">
                        <td className="px-4 py-2 font-medium">{p.plan_name}</td>
                        <td className="px-4 py-2 text-right text-muted-foreground">{p.clients_count}</td>
                        <td className="px-4 py-2 text-right font-mono text-xs">{formatVolume(p.avg_bytes_per_client)}</td>
                        <td className="px-4 py-2 text-right font-mono">{formatVolume(p.total_bytes)}</td>
                        <td className="px-4 py-2"><ShareBar pct={p.share_pct} color="bg-violet-500" /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="glass-card overflow-hidden">
              <h3 className="text-sm font-semibold text-foreground p-4 pb-0">Consumo por router</h3>
              <div className="overflow-x-auto">
                <table className="w-full text-sm mt-2">
                  <thead>
                    <tr className="text-left text-[11px] uppercase text-muted-foreground border-b border-border/50">
                      <th className="px-4 py-2">Router</th>
                      <th className="px-4 py-2">Sitio</th>
                      <th className="px-4 py-2 text-right">Clientes</th>
                      <th className="px-4 py-2 text-right">Total</th>
                      <th className="px-4 py-2 text-right">%</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.by_router.length === 0 ? (
                      <tr><td colSpan={5} className="px-4 py-6 text-center text-xs text-muted-foreground">Sin datos</td></tr>
                    ) : data.by_router.map((r) => (
                      <tr key={r.router_name} className="border-b border-border/30 last:border-0">
                        <td className="px-4 py-2 font-medium">{r.router_name}</td>
                        <td className="px-4 py-2 text-muted-foreground text-xs">{r.site_name ?? '—'}</td>
                        <td className="px-4 py-2 text-right text-muted-foreground">{r.clients_count}</td>
                        <td className="px-4 py-2 text-right font-mono">{formatVolume(r.total_bytes)}</td>
                        <td className="px-4 py-2"><ShareBar pct={r.share_pct} color="bg-cyan-500" /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
