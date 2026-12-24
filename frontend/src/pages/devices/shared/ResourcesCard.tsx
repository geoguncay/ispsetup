import { useState } from 'react'
import { formatAxisTime, useChartXAxisLayout } from '@/components/charts/chartXAxis'
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { Cpu } from 'lucide-react'
import { useTimeFormat } from '@/hooks/useDateFormat'
import type { DeviceLatencyReport } from './DeviceLatencyCard'

export type DeviceStatsPeriod = '1h' | '24h' | '7d' | '30d'

export interface DeviceResourcePoint {
  at: string
  cpu_avg: number | null
  cpu_max: number | null
  memory_pct: number | null
  temperature: number | null
  pppoe_sessions: number | null
  dhcp_leases: number | null
}

export interface DeviceResources {
  period: DeviceStatsPeriod
  bin_seconds: number
  current: {
    at: string
    cpu_load: number | null
    memory_pct: number | null
    memory_total: number | null
    disk_pct: number | null
    disk_total: number | null
    temperature: number | null
    pppoe_sessions: number | null
    dhcp_leases: number | null
  } | null
  summary: {
    cpu_avg: number | null
    cpu_peak: number | null
    memory_peak: number | null
    temperature_peak: number | null
    pppoe_peak: number | null
    dhcp_peak: number | null
  } | null
  series: DeviceResourcePoint[]
  latency?: DeviceLatencyReport
}

type Metric = 'cpu' | 'memory' | 'temperature' | 'clients'

interface MetricConfig {
  id: Metric
  label: string
  unit: string
  lines: Array<{ key: keyof DeviceResourcePoint; label: string; color: string }>
}

function metricsFor(kind: 'router' | 'load_balancer'): MetricConfig[] {
  return [
    {
      id: 'cpu',
      label: 'CPU',
      unit: '%',
      lines: [
        { key: 'cpu_avg', label: 'Promedio', color: '#22d3ee' },
        { key: 'cpu_max', label: 'Máximo', color: '#f59e0b' },
      ],
    },
    {
      id: 'memory',
      label: 'Memoria',
      unit: '%',
      lines: [{ key: 'memory_pct', label: 'En uso', color: '#a78bfa' }],
    },
    {
      id: 'temperature',
      label: 'Temperatura',
      unit: '°C',
      lines: [{ key: 'temperature', label: 'Máxima', color: '#f87171' }],
    },
    {
      id: 'clients',
      label: kind === 'load_balancer' ? 'Concesiones DHCP' : 'Clientes conectados',
      unit: '',
      lines: kind === 'load_balancer'
        ? [{ key: 'dhcp_leases', label: 'Concesiones DHCP', color: '#60a5fa' }]
        : [
            { key: 'pppoe_sessions', label: 'Sesiones PPPoE', color: '#34d399' },
            { key: 'dhcp_leases', label: 'Concesiones DHCP', color: '#60a5fa' },
          ],
    },
  ]
}

const DEFAULT_BIN_SECONDS: Record<DeviceStatsPeriod, number> = {
  '1h': 60,
  '24h': 300,
  '7d': 3600,
  '30d': 14400,
}

const PERIOD_MS: Record<DeviceStatsPeriod, number> = {
  '1h': 3_600_000,
  '24h': 24 * 3_600_000,
  '7d': 7 * 24 * 3_600_000,
  '30d': 30 * 24 * 3_600_000,
}

const show = (value: number | null | undefined, unit: string) => (value === null || value === undefined ? '—' : `${value}${unit}`)

/**
 * Dominio del eje Y ajustado a los valores que se muestran (con un margen),
 * en lugar de un rango fijo. Devuelve undefined si no hay valores.
 */
function fitDomain(rows: DeviceResourcePoint[], keys: Array<keyof DeviceResourcePoint>): [number, number] | undefined {
  let min = Infinity
  let max = -Infinity
  for (const row of rows) {
    for (const key of keys) {
      const value = row[key]
      if (typeof value === 'number' && Number.isFinite(value)) {
        if (value < min) min = value
        if (value > max) max = value
      }
    }
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return undefined
  const pad = Math.max((max - min) * 0.1, 1)
  let low = Math.floor(min - pad)
  const high = Math.ceil(max + pad)
  if (min >= 0 && low < 0) low = 0
  return [low, Math.max(high, low + 1)]
}

function buildFullResourceRows(
  series: DeviceResourcePoint[],
  binSeconds: number,
  period: DeviceStatsPeriod,
): Array<DeviceResourcePoint & { time: number }> {
  if (series.length === 0) return []
  const step = binSeconds * 1000
  const bySlot = new Map<number, DeviceResourcePoint>()
  let maxMs = 0
  for (const point of series) {
    const ms = new Date(point.at).getTime()
    if (!Number.isFinite(ms)) continue
    if (ms > maxMs) maxMs = ms
    bySlot.set(Math.floor(ms / step) * step, point)
  }
  if (bySlot.size === 0) return []

  const endMs = Math.max(Date.now(), maxMs + 1)
  const startMs = endMs - PERIOD_MS[period]
  const rows: Array<DeviceResourcePoint & { time: number }> = []
  for (let at = Math.floor(startMs / step) * step; at < endMs; at += step) {
    const found = bySlot.get(at)
    rows.push(
      found
        ? { ...found, time: at }
        : {
            at: new Date(at).toISOString(),
            time: at,
            cpu_avg: null,
            cpu_max: null,
            memory_pct: null,
            temperature: null,
            pppoe_sessions: null,
            dhcp_leases: null,
          },
    )
  }
  return rows
}

function Figure({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-lg border border-border/50 bg-secondary/20 p-3">
      <p className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</p>
      <p className="font-mono text-lg font-semibold text-foreground">{value}</p>
      {hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  )
}

interface ResourcesCardProps {
  data: DeviceResources | undefined
  period: DeviceStatsPeriod
  kind?: 'router' | 'load_balancer'
}

/** Estado del equipo (CPU, memoria, disco, temperatura y sesiones/concesiones), con su historial en el periodo. */
export function ResourcesCard({ data, period, kind = 'router' }: ResourcesCardProps) {
  const [metric, setMetric] = useState<Metric>('cpu')
  const metrics = metricsFor(kind)
  const config = metrics.find((item) => item.id === metric) ?? metrics[0]
  const { current, summary, series } = data ?? { current: null, summary: null, series: [] as DeviceResourcePoint[] }
  const binSeconds = data?.bin_seconds ?? DEFAULT_BIN_SECONDS[period]

  const rows = buildFullResourceRows(series, binSeconds, period)
  const hasPoints = rows.some((row) => config.lines.some((line) => row[line.key] !== null))
  const yDomain = fitDomain(rows, config.lines.map((line) => line.key)) ?? (['auto', 'auto'] as const)
  const domainStart = rows[0]?.time ?? Date.now() - PERIOD_MS[period]
  const domainEnd = rows[rows.length - 1]?.time ?? Date.now()
  const hour12 = useTimeFormat() === '12H'
  const formatTick = (time: number) =>
    period === '1h' || period === '24h'
      ? formatAxisTime(new Date(time), hour12)
      : new Date(time).toLocaleDateString([], { day: '2-digit', month: 'short' })

  const xAxis = useChartXAxisLayout()
  return (
    <section className="glass-card p-5 space-y-4">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <Cpu className="h-4 w-4 text-brand-400" /> Estado del equipo
        </h3>
        <p className="text-[11px] text-muted-foreground">Se mide una vez por minuto.</p>
      </div>

      {!current ? (
        <p className="py-8 text-center text-xs text-muted-foreground">
          Recopilando datos del equipo… aparecerán en el próximo minuto.
        </p>
      ) : (
        <>
          <div className={`grid grid-cols-2 gap-3 md:grid-cols-3 ${kind === 'load_balancer' ? 'xl:grid-cols-5' : 'xl:grid-cols-6'}`}>
            <Figure label="CPU" value={show(current.cpu_load, '%')} hint={summary?.cpu_peak != null ? `Pico ${summary.cpu_peak}%` : undefined} />
            <Figure label="Memoria" value={show(current.memory_pct, '%')} hint={summary?.memory_peak != null ? `Pico ${summary.memory_peak}%` : undefined} />
            <Figure label="Disco" value={show(current.disk_pct, '%')} />
            <Figure label="Temperatura" value={show(current.temperature, ' °C')} hint={summary?.temperature_peak != null ? `Pico ${summary.temperature_peak} °C` : undefined} />
            {kind === 'router' && (
              <Figure label="Sesiones PPPoE" value={show(current.pppoe_sessions, '')} hint={summary?.pppoe_peak != null ? `Máx. ${summary.pppoe_peak}` : undefined} />
            )}
            <Figure label="Concesiones DHCP" value={show(current.dhcp_leases, '')} hint={summary?.dhcp_peak != null ? `Máx. ${summary.dhcp_peak}` : undefined} />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex rounded-lg border border-border bg-secondary/30 p-0.5" role="tablist" aria-label="Métrica">
              {metrics.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={metric === item.id}
                  onClick={() => setMetric(item.id)}
                  className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${metric === item.id
                    ? 'bg-brand-500/20 text-brand-400'
                    : 'text-muted-foreground hover:text-foreground'}`}
                >
                  {item.label}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-3 text-[11px] text-muted-foreground">
              {config.lines.map((line) => (
                <span key={line.key} className="flex items-center gap-1">
                  <span className="inline-block h-2 w-2 rounded-sm" style={{ background: line.color }} />{line.label}
                </span>
              ))}
            </div>
          </div>

          {!hasPoints ? (
            <p className="py-10 text-center text-xs text-muted-foreground">Este equipo no informa «{config.label.toLowerCase()}».</p>
          ) : (
            <div className="h-56">
              <ResponsiveContainer>
                <LineChart data={rows} margin={{ top: 8, right: 10, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgba(255, 255, 255, 0.05)" />
                  <XAxis dataKey="time" type="number" scale="time" domain={[domainStart, domainEnd]} tickFormatter={formatTick}
                    tickLine={false} axisLine={false} {...xAxis} />
                  <YAxis width={44} domain={yDomain} allowDecimals={false} tickLine={false} axisLine={false}
                    tickFormatter={(value) => `${value}${config.unit}`}
                    tick={{ fontSize: 9, fill: 'rgba(255, 255, 255, 0.45)', fontFamily: 'monospace' }} />
                  <Tooltip
                    content={({ active, payload }) => {
                      const row = payload?.[0]?.payload as (DeviceResourcePoint & { time: number }) | undefined
                      if (!active || !row || !config.lines.some((line) => row[line.key] !== null)) return null
                      return (
                        <div className="glass-card p-3 text-xs space-y-1 shadow-xl">
                          <p className="font-mono text-[10px] text-muted-foreground">{new Date(row.time).toLocaleString()}</p>
                          {config.lines.map((line) => (
                            <p key={line.key} className="flex justify-between gap-6">
                              <span className="text-muted-foreground">{line.label}</span>
                              <span className="font-mono text-foreground">{show(row[line.key] as number | null, config.unit)}</span>
                            </p>
                          ))}
                        </div>
                      )
                    }}
                  />
                  {config.lines.map((line) => (
                    <Line key={line.key} type="monotone" dataKey={line.key} stroke={line.color} strokeWidth={2} dot={false}
                      connectNulls={false} isAnimationActive={false} />
                  ))}
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
        </>
      )}
    </section>
  )
}
