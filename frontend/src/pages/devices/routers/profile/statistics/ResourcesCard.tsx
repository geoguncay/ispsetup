import { useState } from 'react'
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { Cpu } from 'lucide-react'
import type { ResourcePoint, RouterResources, StatsPeriod } from './statsTypes'

type Metric = 'cpu' | 'memory' | 'temperature' | 'clients'

interface MetricConfig {
  id: Metric
  label: string
  unit: string
  lines: Array<{ key: keyof ResourcePoint; label: string; color: string }>
  domain?: [number, number]
}

const METRICS: MetricConfig[] = [
  { id: 'cpu', label: 'CPU', unit: '%', domain: [0, 100], lines: [
    { key: 'cpu_avg', label: 'Promedio', color: '#22d3ee' },
    { key: 'cpu_max', label: 'Máximo', color: '#f59e0b' },
  ] },
  { id: 'memory', label: 'Memoria', unit: '%', domain: [0, 100], lines: [{ key: 'memory_pct', label: 'En uso', color: '#a78bfa' }] },
  { id: 'temperature', label: 'Temperatura', unit: '°C', lines: [{ key: 'temperature', label: 'Máxima', color: '#f87171' }] },
  { id: 'clients', label: 'Clientes conectados', unit: '', lines: [
    { key: 'pppoe_sessions', label: 'Sesiones PPPoE', color: '#34d399' },
    { key: 'dhcp_leases', label: 'Concesiones DHCP', color: '#60a5fa' },
  ] },
]

const show = (value: number | null | undefined, unit: string) => (value === null || value === undefined ? '—' : `${value}${unit}`)

function Figure({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-lg border border-border/50 bg-secondary/20 p-3">
      <p className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</p>
      <p className="font-mono text-lg font-semibold text-foreground">{value}</p>
      {hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  )
}

/** Estado del equipo (CPU, memoria, disco, temperatura) y clientes conectados, con su historial. */
export function ResourcesCard({ data, period }: { data: RouterResources | undefined; period: StatsPeriod }) {
  const [metric, setMetric] = useState<Metric>('cpu')
  const config = METRICS.find((item) => item.id === metric) as MetricConfig
  const { current, summary, series } = data ?? { current: null, summary: null, series: [] as ResourcePoint[] }

  const rows = series.map((point) => ({ ...point, time: new Date(point.at).getTime() }))
  const hasPoints = rows.some((row) => config.lines.some((line) => row[line.key] !== null))
  const formatTick = (time: number) =>
    period === '1h' || period === '24h'
      ? new Date(time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      : new Date(time).toLocaleDateString([], { day: '2-digit', month: 'short' })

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
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
            <Figure label="CPU" value={show(current.cpu_load, '%')} hint={summary?.cpu_peak != null ? `Pico ${summary.cpu_peak}%` : undefined} />
            <Figure label="Memoria" value={show(current.memory_pct, '%')} hint={summary?.memory_peak != null ? `Pico ${summary.memory_peak}%` : undefined} />
            <Figure label="Disco" value={show(current.disk_pct, '%')} />
            <Figure label="Temperatura" value={show(current.temperature, ' °C')} hint={summary?.temperature_peak != null ? `Pico ${summary.temperature_peak} °C` : undefined} />
            <Figure label="Sesiones PPPoE" value={show(current.pppoe_sessions, '')} hint={summary?.pppoe_peak != null ? `Máx. ${summary.pppoe_peak}` : undefined} />
            <Figure label="Concesiones DHCP" value={show(current.dhcp_leases, '')} hint={summary?.dhcp_peak != null ? `Máx. ${summary.dhcp_peak}` : undefined} />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex rounded-lg border border-border bg-secondary/30 p-0.5" role="tablist" aria-label="Métrica">
              {METRICS.map((item) => (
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
                  <XAxis dataKey="time" type="number" scale="time" domain={['dataMin', 'dataMax']} tickFormatter={formatTick}
                    tickLine={false} axisLine={false} minTickGap={32}
                    tick={{ fontSize: 9, fill: 'rgba(255, 255, 255, 0.45)', fontFamily: 'monospace' }} />
                  <YAxis width={44} domain={config.domain ?? ['auto', 'auto']} allowDecimals={false} tickLine={false} axisLine={false}
                    tickFormatter={(value) => `${value}${config.unit}`}
                    tick={{ fontSize: 9, fill: 'rgba(255, 255, 255, 0.45)', fontFamily: 'monospace' }} />
                  <Tooltip
                    content={({ active, payload }) => {
                      const row = payload?.[0]?.payload as (ResourcePoint & { time: number }) | undefined
                      if (!active || !row) return null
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
