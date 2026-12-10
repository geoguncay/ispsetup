import { useMemo, useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import {
  HeartPulse, Loader2, Server, Wifi, WifiOff, AlertTriangle, Activity, ShieldAlert,
  RotateCcw, ExternalLink, Clock, Cpu, ChevronLeft, ChevronRight,
} from 'lucide-react'
import {
  LineChart, Line, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend,
} from 'recharts'
import api from '@/services/api'
import {
  ExportButtons,
  DateRangeFilters,
  KpiCard,
  ReportHeader,
  TOOLTIP_STYLE,
  formatDuration,
  formatShortDate,
  useReportCatalogs,
} from '@/pages/reports/shared'
import type { NetworkHealthReport } from '@/pages/reports/shared'

const LEVEL_STYLES: Record<string, { border: string; bar: string; text: string; badge: string }> = {
  good: {
    border: 'border-emerald-500/30',
    bar: 'bg-emerald-500',
    text: 'text-emerald-400',
    badge: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30',
  },
  fair: {
    border: 'border-amber-500/30',
    bar: 'bg-amber-400',
    text: 'text-amber-400',
    badge: 'bg-amber-500/15 text-amber-400 border-amber-500/30',
  },
  poor: {
    border: 'border-red-500/35',
    bar: 'bg-red-500',
    text: 'text-red-400',
    badge: 'bg-red-500/15 text-red-400 border-red-500/30',
  },
  unknown: {
    border: 'border-slate-500/30',
    bar: 'bg-slate-500',
    text: 'text-muted-foreground',
    badge: 'bg-secondary/40 text-muted-foreground border-border/50',
  },
}

function uptimeAccent(val: number | null): string {
  if (val === null) return 'text-muted-foreground'
  if (val >= 99) return 'text-emerald-400'
  if (val >= 95) return 'text-amber-400'
  return 'text-red-400'
}

function scoreAccent(val: number | null): string {
  if (val === null) return 'text-muted-foreground'
  if (val >= 80) return 'text-emerald-400'
  if (val >= 60) return 'text-amber-400'
  return 'text-red-400'
}

export function NetworkHealthReportPage() {
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [siteId, setSiteId] = useState('')
  const [routerId, setRouterId] = useState('')
  const [planId, setPlanId] = useState('')
  const [healthLevel, setHealthLevel] = useState('')
  const [affectedPage, setAffectedPage] = useState(1)
  const [affectedPageSize, setAffectedPageSize] = useState(10)
  const [outagesPage, setOutagesPage] = useState(1)
  const [outagesPageSize, setOutagesPageSize] = useState(10)
  const [rightChart, setRightChart] = useState<'quality' | 'outages'>('quality')

  const { sites, routers, plans } = useReportCatalogs()
  const filteredRouters = useMemo(
    () => (siteId ? routers.filter((r) => r.site_id === siteId) : routers),
    [routers, siteId],
  )

  const tzOffsetMinutes = useMemo(() => -new Date().getTimezoneOffset(), [])
  const invalidRange = Boolean(dateFrom && dateTo && dateFrom > dateTo)

  const baseParams = useMemo(() => {
    const p: Record<string, string> = {
      tz_offset_minutes: String(tzOffsetMinutes),
    }
    if (dateFrom) p.date_from = dateFrom
    if (dateTo) p.date_to = dateTo
    if (siteId) p.site_id = siteId
    if (routerId) p.router_id = routerId
    if (planId) p.plan_id = planId
    if (healthLevel) p.health_level = healthLevel
    return p
  }, [dateFrom, dateTo, siteId, routerId, planId, healthLevel, tzOffsetMinutes])

  const queryParams = useMemo(() => ({
    ...baseParams,
    affected_page: String(affectedPage),
    affected_page_size: String(affectedPageSize),
    outages_page: String(outagesPage),
    outages_page_size: String(outagesPageSize),
  }), [baseParams, affectedPage, affectedPageSize, outagesPage, outagesPageSize])

  const exportParams = useMemo(() => ({
    ...baseParams,
    limit: '100',
  }), [baseParams])

  const hasExtraFilters = Boolean(siteId || routerId || planId || healthLevel)

  const { data, isLoading, isPlaceholderData } = useQuery<NetworkHealthReport>({
    queryKey: ['reports-network-health', queryParams],
    queryFn: async () => (await api.get('/reports/network-health', { params: queryParams })).data,
    enabled: !invalidRange,
    placeholderData: keepPreviousData,
  })

  const totalAffected = data?.affected_clients_total ?? 0
  const totalPages = Math.max(1, Math.ceil(totalAffected / affectedPageSize))
  const rangeStart = totalAffected === 0 ? 0 : (affectedPage - 1) * affectedPageSize + 1
  const rangeEnd = Math.min(affectedPage * affectedPageSize, totalAffected)

  const totalOutages = data?.recent_outages_total ?? 0
  const outagesTotalPages = Math.max(1, Math.ceil(totalOutages / outagesPageSize))
  const outagesRangeStart = totalOutages === 0 ? 0 : (outagesPage - 1) * outagesPageSize + 1
  const outagesRangeEnd = Math.min(outagesPage * outagesPageSize, totalOutages)

  const resetPages = () => { setAffectedPage(1); setOutagesPage(1) }
  const updateDateFrom = (v: string) => { setDateFrom(v); resetPages() }
  const updateDateTo = (v: string) => { setDateTo(v); resetPages() }
  const updateSiteId = (v: string) => { setSiteId(v); setRouterId(''); resetPages() }
  const updateRouterId = (v: string) => { setRouterId(v); resetPages() }
  const updatePlanId = (v: string) => { setPlanId(v); resetPages() }
  const updateHealthLevel = (v: string) => { setHealthLevel(v); resetPages() }

  const periodLabel = data
    ? `${formatShortDate(data.date_from)} — ${formatShortDate(data.date_to)}`
    : undefined

  return (
    <div className="space-y-4">
      <ReportHeader
        title="Salud de Red y Disponibilidad"
        description="Disponibilidad de routers y clientes, calidad de enlace (latencia/pérdida), cortes, recursos de CPU/RAM y alertas activas."
        icon={HeartPulse}
        periodLabel={periodLabel}
        actions={<ExportButtons reportType="network-health" params={exportParams} disabled={invalidRange} />}
      />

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

      {isLoading || !data ? (
        <div className="glass-card p-12 flex justify-center">
          <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
        </div>
      ) : (
        <>
          {/* KPIs */}
          <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
            <KpiCard
              label="Disp. clientes"
              value={data.client_availability_pct !== null ? `${data.client_availability_pct.toFixed(2)}%` : '—'}
              icon={Wifi}
              accent={uptimeAccent(data.client_availability_pct)}
              sublabel={`${data.online_clients} online · ${data.offline_clients} offline`}
            />
            <KpiCard
              label="Uptime routers"
              value={data.router_uptime_pct !== null ? `${data.router_uptime_pct.toFixed(2)}%` : '—'}
              icon={Server}
              accent={uptimeAccent(data.router_uptime_pct)}
              sublabel={data.avg_poll_ms !== null
                ? `${data.routers_monitored} routers · ${data.avg_poll_ms} ms API`
                : `${data.routers_monitored} routers activos`}
            />
            <KpiCard
              label="Cortes"
              value={data.total_outages.toLocaleString('es-EC')}
              icon={WifiOff}
              accent={data.ongoing_outages > 0 ? 'text-red-400' : 'text-foreground'}
              sublabel={`${data.ongoing_outages} en curso · prom. ${data.total_outages ? formatDuration(data.avg_outage_seconds) : '—'}`}
            />
            <KpiCard
              label="Latencia / Pérdida"
              value={data.avg_latency_ms !== null ? `${data.avg_latency_ms.toFixed(1)} ms` : '—'}
              icon={Activity}
              accent={data.avg_latency_ms !== null && data.avg_latency_ms > 80 ? 'text-amber-400' : 'text-cyan-400'}
              sublabel={`Pérdida: ${data.avg_packet_loss_pct !== null ? `${data.avg_packet_loss_pct.toFixed(2)}%` : '—'} · Jitter: ${data.avg_jitter_ms !== null ? `${data.avg_jitter_ms}ms` : '—'}`}
            />
            <KpiCard
              label="Salud promedio"
              value={data.avg_health_score !== null ? `${data.avg_health_score.toFixed(1)} / 100` : '—'}
              icon={HeartPulse}
              accent={scoreAccent(data.avg_health_score)}
              sublabel={`${data.total_active_clients} clientes activos`}
            />
            <KpiCard
              label="Incidencias"
              value={String(data.offline_clients + data.mac_mismatch_clients)}
              icon={ShieldAlert}
              accent={data.offline_clients + data.mac_mismatch_clients > 0 ? 'text-amber-400' : 'text-emerald-400'}
              sublabel={`${data.offline_clients} offline · ${data.mac_mismatch_clients} MAC distinta`}
            />
          </div>

          {/* Semáforo de salud (clicable para filtrar) */}
          <div className="glass-card p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-foreground">Distribución de salud de clientes</h3>
                <p className="text-[11px] text-muted-foreground">
                  Haz clic en un nivel para filtrar la tabla de clientes afectados.
                </p>
              </div>
              {healthLevel && (
                <button
                  type="button"
                  onClick={() => updateHealthLevel('')}
                  className="text-xs text-brand-400 hover:underline"
                >
                  Mostrar todos los niveles
                </button>
              )}
            </div>
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              {data.health_distribution.map((h) => {
                const st = LEVEL_STYLES[h.level] ?? LEVEL_STYLES.unknown
                const clickable = h.level !== 'unknown'
                const selected = healthLevel === h.level
                return (
                  <button
                    key={h.level}
                    type="button"
                    disabled={!clickable}
                    onClick={() => clickable && updateHealthLevel(selected ? '' : h.level)}
                    className={`text-left p-3 rounded-xl border transition-all ${selected
                        ? `${st.border} bg-secondary/50 ring-1 ring-brand-400/50`
                        : 'border-border/50 bg-secondary/15 hover:bg-secondary/30'
                      } ${!clickable ? 'cursor-default opacity-80' : ''}`}
                  >
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-foreground">{h.label}</span>
                      <span className={`font-mono font-semibold ${st.text}`}>{h.share_pct.toFixed(1)}%</span>
                    </div>
                    <div className={`text-lg font-bold font-mono mt-1 ${st.text}`}>
                      {h.count.toLocaleString('es-EC')}
                    </div>
                    <div className="w-full h-1.5 bg-secondary/50 rounded-full overflow-hidden mt-2">
                      <div className={`h-full rounded-full ${st.bar}`} style={{ width: `${Math.min(100, h.share_pct)}%` }} />
                    </div>
                  </button>
                )
              })}
            </div>
          </div>

          {/* Gráficas diarias */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="glass-card p-4">
              <h3 className="text-sm font-semibold text-foreground mb-1">Disponibilidad diaria (%)</h3>
              <p className="text-[11px] text-muted-foreground mb-3">
                Porcentaje de disponibilidad de suscriptores y uptime de sondeo API de routers.
              </p>
              {data.daily_trend.length === 0 ? (
                <div className="h-[240px] flex items-center justify-center text-xs text-muted-foreground">
                  Sin datos históricos de presencia en el período.
                </div>
              ) : (
                <ResponsiveContainer width="100%" height={240}>
                  <LineChart accessibilityLayer={false} data={data.daily_trend}>
                    <CartesianGrid strokeDasharray="3 3" opacity={0.15} />
                    <XAxis dataKey="date" tick={{ fontSize: 10 }} tickFormatter={(d: string) => d.slice(5)} />
                    <YAxis domain={[0, 100]} tick={{ fontSize: 10 }} tickFormatter={(v) => `${v}%`} width={42} />
                    <Tooltip
                      {...TOOLTIP_STYLE}
                      formatter={(v: number, name: string) => [`${Number(v).toFixed(2)}%`, name]}
                    />
                    <Legend wrapperStyle={{ fontSize: 12 }} />
                    <Line
                      type="monotone"
                      dataKey="client_availability_pct"
                      name="Clientes (%)"
                      stroke="#10b981"
                      strokeWidth={2}
                      dot={false}
                      connectNulls
                    />
                    <Line
                      type="monotone"
                      dataKey="router_uptime_pct"
                      name="Routers API (%)"
                      stroke="#38bdf8"
                      strokeWidth={2}
                      dot={false}
                      connectNulls
                    />
                  </LineChart>
                </ResponsiveContainer>
              )}
            </div>

            <div className="glass-card p-4">
              <div className="flex items-center justify-between gap-2 mb-3">
                <div>
                  <h3 className="text-sm font-semibold text-foreground">
                    {rightChart === 'quality' ? 'Calidad diaria (Latencia y Pérdida)' : 'Cortes registrados por día'}
                  </h3>
                  <p className="text-[11px] text-muted-foreground">
                    {rightChart === 'quality'
                      ? 'Latencia media en ms y porcentaje promedio de pérdida de paquetes.'
                      : 'Cantidad de eventos de corte detectados cada día.'}
                  </p>
                </div>
                <div className="flex gap-1 bg-secondary/30 p-0.5 rounded-lg border border-border/50">
                  {([
                    { id: 'quality', label: 'Latencia' },
                    { id: 'outages', label: 'Cortes' },
                  ] as const).map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setRightChart(t.id)}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors ${rightChart === t.id ? 'bg-brand-500/20 text-brand-300' : 'text-muted-foreground hover:text-foreground'
                        }`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
              </div>

              {data.daily_trend.length === 0 ? (
                <div className="h-[240px] flex items-center justify-center text-xs text-muted-foreground">
                  Sin muestras registradas en el período.
                </div>
              ) : rightChart === 'quality' ? (
                <ResponsiveContainer width="100%" height={240}>
                  <LineChart accessibilityLayer={false} data={data.daily_trend}>
                    <CartesianGrid strokeDasharray="3 3" opacity={0.15} />
                    <XAxis dataKey="date" tick={{ fontSize: 10 }} tickFormatter={(d: string) => d.slice(5)} />
                    <YAxis yAxisId="left" tick={{ fontSize: 10 }} tickFormatter={(v) => `${v}ms`} width={48} />
                    <YAxis yAxisId="right" orientation="right" tick={{ fontSize: 10 }} tickFormatter={(v) => `${v}%`} width={38} />
                    <Tooltip
                      {...TOOLTIP_STYLE}
                      formatter={(v: number, name: string) => [
                        name.includes('Latencia') ? `${Number(v).toFixed(1)} ms` : `${Number(v).toFixed(2)}%`,
                        name,
                      ]}
                    />
                    <Legend wrapperStyle={{ fontSize: 12 }} />
                    <Line
                      yAxisId="left"
                      type="monotone"
                      dataKey="avg_latency_ms"
                      name="Latencia (ms)"
                      stroke="#06b6d4"
                      strokeWidth={2}
                      dot={false}
                      connectNulls
                    />
                    <Line
                      yAxisId="right"
                      type="monotone"
                      dataKey="avg_packet_loss_pct"
                      name="Pérdida (%)"
                      stroke="#f59e0b"
                      strokeWidth={2}
                      dot={false}
                      connectNulls
                    />
                  </LineChart>
                </ResponsiveContainer>
              ) : (
                <ResponsiveContainer width="100%" height={240}>
                  <BarChart accessibilityLayer={false} data={data.daily_trend}>
                    <CartesianGrid strokeDasharray="3 3" opacity={0.15} />
                    <XAxis dataKey="date" tick={{ fontSize: 10 }} tickFormatter={(d: string) => d.slice(5)} />
                    <YAxis tick={{ fontSize: 10 }} allowDecimals={false} width={36} />
                    <Tooltip {...TOOLTIP_STYLE} formatter={(v: number) => [String(v), 'Cortes']} />
                    <Bar dataKey="outages_count" name="Cortes" fill="#ef4444" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              )}
            </div>
          </div>

          {/* Salud y recursos por router */}
          <div className="glass-card overflow-hidden">
            <div className="flex items-center justify-between p-4 pb-0">
              <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
                <Cpu className="w-4 h-4 text-brand-400" /> Salud y recursos por router
              </h3>
              <span className="text-xs text-muted-foreground">{data.by_router.length} routers</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm mt-2">
                <thead>
                  <tr className="text-left text-[11px] uppercase text-muted-foreground border-b border-border/50">
                    <th className="px-4 py-2">Router</th>
                    <th className="px-4 py-2 hidden md:table-cell">Sitio</th>
                    <th className="px-4 py-2 text-right">On / Act</th>
                    <th className="px-4 py-2 text-right">Uptime API</th>
                    <th className="px-4 py-2 text-right">Disp. Clientes</th>
                    <th className="px-4 py-2 text-right">Cortes</th>
                    <th className="px-4 py-2 text-right hidden sm:table-cell">Latencia</th>
                    <th className="px-4 py-2 text-right hidden lg:table-cell">CPU (Prom/Máx)</th>
                    <th className="px-4 py-2 text-right hidden lg:table-cell">RAM</th>
                    <th className="px-4 py-2 text-right hidden xl:table-cell">Temp máx</th>
                  </tr>
                </thead>
                <tbody>
                  {data.by_router.map((r) => (
                    <tr key={r.router_id} className="border-b border-border/30 last:border-0 hover:bg-secondary/20 transition-colors">
                      <td className="px-4 py-2">
                        <Link
                          to={`/routers/${r.router_id}`}
                          className="font-medium text-foreground hover:text-brand-400 inline-flex items-center gap-1 group"
                        >
                          <span>{r.router_name}</span>
                          <ExternalLink className="w-3 h-3 opacity-0 group-hover:opacity-100 transition-opacity" />
                        </Link>
                      </td>
                      <td className="px-4 py-2 text-muted-foreground text-xs hidden md:table-cell">{r.site_name ?? '—'}</td>
                      <td className="px-4 py-2 text-right font-mono text-xs">
                        <span className="text-emerald-400">{r.online_clients}</span>
                        <span className="text-muted-foreground"> / {r.active_clients}</span>
                      </td>
                      <td className={`px-4 py-2 text-right font-mono font-semibold text-xs ${uptimeAccent(r.router_uptime_pct)}`}>
                        {r.router_uptime_pct !== null ? `${r.router_uptime_pct.toFixed(2)}%` : '—'}
                      </td>
                      <td className={`px-4 py-2 text-right font-mono font-semibold text-xs ${uptimeAccent(r.client_availability_pct)}`}>
                        {r.client_availability_pct !== null ? `${r.client_availability_pct.toFixed(2)}%` : '—'}
                      </td>
                      <td className={`px-4 py-2 text-right font-mono text-xs ${r.outages_count > 0 ? 'text-red-400 font-semibold' : 'text-muted-foreground'}`}>
                        {r.outages_count}
                      </td>
                      <td className="px-4 py-2 text-right font-mono text-xs text-muted-foreground hidden sm:table-cell">
                        {r.avg_latency_ms !== null ? `${r.avg_latency_ms.toFixed(1)} ms` : '—'}
                      </td>
                      <td className={`px-4 py-2 text-right font-mono text-xs hidden lg:table-cell ${r.max_cpu_pct !== null && r.max_cpu_pct >= 85 ? 'text-red-400 font-semibold' : 'text-muted-foreground'
                        }`}>
                        {r.avg_cpu_pct !== null ? `${r.avg_cpu_pct.toFixed(0)}% / ${r.max_cpu_pct ?? '—'}%` : '—'}
                      </td>
                      <td className="px-4 py-2 text-right font-mono text-xs text-muted-foreground hidden lg:table-cell">
                        {r.avg_mem_pct !== null ? `${r.avg_mem_pct.toFixed(0)}%` : '—'}
                      </td>
                      <td className={`px-4 py-2 text-right font-mono text-xs hidden xl:table-cell ${r.max_temp_c !== null && r.max_temp_c >= 65 ? 'text-amber-400 font-semibold' : 'text-muted-foreground'
                        }`}>
                        {r.max_temp_c !== null ? `${r.max_temp_c.toFixed(0)}°C` : '—'}
                      </td>
                    </tr>
                  ))}
                  {data.by_router.length === 0 && (
                    <tr>
                      <td colSpan={10} className="px-4 py-6 text-center text-xs text-muted-foreground">
                        Sin routers activos para los filtros seleccionados.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
          {/* Cortes recientes y en curso */}
          <div className="glass-card overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 p-4 pb-0">
              <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
                <Clock className="w-4 h-4 text-red-400" /> Cortes en curso y recientes
              </h3>
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                {isPlaceholderData && <Loader2 className="w-3.5 h-3.5 animate-spin text-brand-400" />}
                <span>
                  {totalOutages <= 10
                    ? `${totalOutages} ${totalOutages === 1 ? 'evento' : 'eventos'}`
                    : `Mostrando ${outagesRangeStart}–${outagesRangeEnd} de ${totalOutages}`}
                </span>
              </div>
            </div>
            <div className={`overflow-x-auto transition-opacity ${isPlaceholderData ? 'opacity-60' : ''}`}>
              <table className="w-full text-sm mt-2">
                <thead>
                  <tr className="text-left text-[11px] uppercase text-muted-foreground border-b border-border/50">
                    <th className="px-4 py-2">Cliente</th>
                    <th className="px-4 py-2">Router</th>
                    <th className="px-4 py-2">Inicio</th>
                    <th className="px-4 py-2">Fin</th>
                    <th className="px-4 py-2 text-right">Duración</th>
                    <th className="px-4 py-2">Estado</th>
                  </tr>
                </thead>
                <tbody>
                  {data.recent_outages.map((o) => (
                    <tr key={o.outage_id} className="border-b border-border/30 last:border-0 hover:bg-secondary/20 transition-colors">
                      <td className="px-4 py-2">
                        <Link
                          to={`/clients/${o.client_id}`}
                          className="font-medium text-foreground hover:text-brand-400 inline-flex items-center gap-1 group"
                        >
                          <span>{o.client_name}</span>
                          <ExternalLink className="w-3 h-3 opacity-0 group-hover:opacity-100 transition-opacity" />
                        </Link>
                      </td>
                      <td className="px-4 py-2 text-muted-foreground text-xs">{o.router_name ?? '—'}</td>
                      <td className="px-4 py-2 font-mono text-xs">
                        {new Date(o.started_at).toLocaleString('es-EC', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}
                      </td>
                      <td className="px-4 py-2 font-mono text-xs text-muted-foreground">
                        {o.ended_at
                          ? new Date(o.ended_at).toLocaleString('es-EC', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
                          : '—'}
                      </td>
                      <td className="px-4 py-2 text-right font-mono text-xs font-semibold">
                        {formatDuration(o.duration_seconds)}
                      </td>
                      <td className="px-4 py-2">
                        {o.ongoing ? (
                          <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium bg-red-500/15 text-red-400 border border-red-500/30">
                            <span className="w-1.5 h-1.5 rounded-full bg-red-400 animate-pulse" />
                            En curso
                          </span>
                        ) : o.end_reason === 'suspended' ? (
                          <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-amber-500/15 text-amber-400">
                            Suspendido
                          </span>
                        ) : (
                          <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-500/15 text-emerald-400">
                            Restablecido
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                  {data.recent_outages.length === 0 && (
                    <tr>
                      <td colSpan={6} className="px-4 py-8 text-center text-xs text-muted-foreground">
                        Sin cortes registrados en el período seleccionado.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {totalOutages > 10 && (
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 border-t border-border/50 text-xs">
                <div className="flex items-center gap-2 text-muted-foreground">
                  <span>Por página:</span>
                  <select
                    value={outagesPageSize}
                    onChange={(e) => { setOutagesPageSize(Number(e.target.value)); setOutagesPage(1) }}
                    className="input-field !py-1 text-xs"
                  >
                    <option value={10}>10</option>
                    <option value={25}>25</option>
                    <option value={50}>50</option>
                  </select>
                </div>

                {outagesTotalPages > 1 && (
                  <div className="flex items-center gap-2 self-end sm:self-auto">
                    <button
                      type="button"
                      disabled={outagesPage <= 1}
                      onClick={() => setOutagesPage((p) => Math.max(1, p - 1))}
                      className="btn-secondary !py-1 !px-2.5 text-xs disabled:opacity-40"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                      <span>Anterior</span>
                    </button>
                    <span className="font-mono text-muted-foreground px-1">
                      Página {outagesPage} de {outagesTotalPages}
                    </span>
                    <button
                      type="button"
                      disabled={outagesPage >= outagesTotalPages}
                      onClick={() => setOutagesPage((p) => Math.min(outagesTotalPages, p + 1))}
                      className="btn-secondary !py-1 !px-2.5 text-xs disabled:opacity-40"
                    >
                      <span>Siguiente</span>
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>


          {/* Clientes con mayor afectación */}
          <div className="glass-card overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 p-4 pb-0">
              <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-400" /> Clientes con mayor afectación y alertas
              </h3>
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                {isPlaceholderData && <Loader2 className="w-3.5 h-3.5 animate-spin text-brand-400" />}
                <span>
                  {totalAffected <= 10
                    ? `${totalAffected} ${totalAffected === 1 ? 'cliente' : 'clientes'}`
                    : `Mostrando ${rangeStart}–${rangeEnd} de ${totalAffected}`}
                </span>
              </div>
            </div>
            <div className={`overflow-x-auto transition-opacity ${isPlaceholderData ? 'opacity-60' : ''}`}>
              <table className="w-full text-sm mt-2">
                <thead>
                  <tr className="text-left text-[11px] uppercase text-muted-foreground border-b border-border/50">
                    <th className="px-4 py-2">Cliente</th>
                    <th className="px-4 py-2 hidden md:table-cell">Router / Plan</th>
                    <th className="px-4 py-2">Estado</th>
                    <th className="px-4 py-2 text-right">Salud</th>
                    <th className="px-4 py-2 text-right">Disp.</th>
                    <th className="px-4 py-2 text-right">Cortes</th>
                    <th className="px-4 py-2 text-right hidden sm:table-cell">Lat. / Pérd.</th>
                    <th className="px-4 py-2 hidden xl:table-cell">Alerta principal</th>
                  </tr>
                </thead>
                <tbody>
                  {data.affected_clients.map((c) => {
                    const st = LEVEL_STYLES[c.health_level ?? 'unknown'] ?? LEVEL_STYLES.unknown
                    return (
                      <tr key={c.client_id} className="border-b border-border/30 last:border-0 hover:bg-secondary/20 transition-colors">
                        <td className="px-4 py-2">
                          <Link
                            to={`/clients/${c.client_id}`}
                            className="font-medium text-foreground hover:text-brand-400 inline-flex items-center gap-1 group"
                          >
                            <span>{c.client_name}</span>
                            <ExternalLink className="w-3 h-3 opacity-0 group-hover:opacity-100 transition-opacity" />
                          </Link>
                        </td>
                        <td className="px-4 py-2 hidden md:table-cell">
                          <div className="text-xs text-foreground">{c.router_name ?? '—'}</div>
                          <div className="text-[11px] text-muted-foreground">{c.plan_name ?? '—'}</div>
                        </td>
                        <td className="px-4 py-2">
                          <div className="flex flex-wrap items-center gap-1">
                            {c.online === true ? (
                              <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-500/15 text-emerald-400">
                                En línea
                              </span>
                            ) : c.online === false ? (
                              <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-red-500/15 text-red-400">
                                Offline{c.offline_seconds ? ` (${formatDuration(c.offline_seconds)})` : ''}
                              </span>
                            ) : (
                              <span className="text-xs text-muted-foreground">Sin dato</span>
                            )}
                            {c.mac_mismatch && (
                              <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-500/15 text-amber-400">
                                MAC
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-2 text-right">
                          {c.health_score !== null ? (
                            <span className={`inline-flex items-center px-2 py-0.5 rounded-md text-xs font-mono font-semibold border ${st.badge}`}>
                              {c.health_score.toFixed(0)}
                            </span>
                          ) : (
                            <span className="text-xs text-muted-foreground">—</span>
                          )}
                        </td>
                        <td className={`px-4 py-2 text-right font-mono text-xs font-semibold ${uptimeAccent(c.availability_pct)}`}>
                          {c.availability_pct !== null ? `${c.availability_pct.toFixed(2)}%` : '—'}
                        </td>
                        <td className="px-4 py-2 text-right font-mono text-xs">
                          <span className={c.outages_count > 0 ? 'text-red-400 font-semibold' : 'text-muted-foreground'}>
                            {c.outages_count}
                          </span>
                          {c.downtime_seconds > 0 && (
                            <div className="text-[10px] text-muted-foreground">{formatDuration(c.downtime_seconds)}</div>
                          )}
                        </td>
                        <td className="px-4 py-2 text-right font-mono text-xs text-muted-foreground hidden sm:table-cell">
                          {c.avg_latency_ms !== null ? `${c.avg_latency_ms.toFixed(0)}ms` : '—'}
                          {' / '}
                          {c.avg_packet_loss_pct !== null ? `${c.avg_packet_loss_pct.toFixed(1)}%` : '—'}
                        </td>
                        <td className="px-4 py-2 text-xs text-muted-foreground max-w-[260px] truncate hidden xl:table-cell" title={c.top_alert ?? ''}>
                          {c.top_alert ?? '—'}
                        </td>
                      </tr>
                    )
                  })}
                  {data.affected_clients.length === 0 && (
                    <tr>
                      <td colSpan={8} className="px-4 py-8 text-center text-xs text-muted-foreground">
                        No hay clientes que coincidan con los filtros actuales.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {totalAffected > 10 && (
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 border-t border-border/50 text-xs">
                <div className="flex items-center gap-2 text-muted-foreground">
                  <span>Por página:</span>
                  <select
                    value={affectedPageSize}
                    onChange={(e) => { setAffectedPageSize(Number(e.target.value)); setAffectedPage(1) }}
                    className="input-field !py-1 text-xs"
                  >
                    <option value={10}>10</option>
                    <option value={25}>25</option>
                    <option value={50}>50</option>
                  </select>
                </div>

                {totalPages > 1 && (
                  <div className="flex items-center gap-2 self-end sm:self-auto">
                    <button
                      type="button"
                      disabled={affectedPage <= 1}
                      onClick={() => setAffectedPage((p) => Math.max(1, p - 1))}
                      className="btn-secondary !py-1 !px-2.5 text-xs disabled:opacity-40"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                      <span>Anterior</span>
                    </button>
                    <span className="font-mono text-muted-foreground px-1">
                      Página {affectedPage} de {totalPages}
                    </span>
                    <button
                      type="button"
                      disabled={affectedPage >= totalPages}
                      onClick={() => setAffectedPage((p) => Math.min(totalPages, p + 1))}
                      className="btn-secondary !py-1 !px-2.5 text-xs disabled:opacity-40"
                    >
                      <span>Siguiente</span>
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>


        </>
      )}
    </div>
  )
}
