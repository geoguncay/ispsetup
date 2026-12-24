import { Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { useChartXAxisLayout } from '@/components/charts/chartXAxis'
import { useBucketFormat } from './useBucketFormat'
import type { ClientStats } from './types'
import { AXIS, delta, fmtMs, fmtPct, GRID, SERIES, STATUS, TOOLTIP_STYLE } from './chartTheme'
import { Empty, Legend, Section, StatTile } from './chartKit'

const NAMES: Record<string, string> = {
  latency_avg_ms: 'Latencia media',
  latency_p95_ms: 'Latencia p95',
  jitter_avg_ms: 'Jitter',
}

/** Latencia, jitter y pérdida medidos con ping desde el router del cliente. */
export function QualitySection({ stats }: { stats: ClientStats }) {
  const { quality, period } = stats
  const hourly = period.resolution_seconds === 3600
  const fmt = useBucketFormat(stats.timezone, hourly)
  const tick = fmt.tick
  const label = (v: unknown) => fmt.label(String(v))
  const prev = quality.previous

  const xAxis = useChartXAxisLayout()
  return (
    <Section title="Calidad de conexión" subtitle={`Ping desde el router al cliente · ${quality.pings} mediciones en el periodo.`}>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="Latencia media" value={fmtMs(quality.latency_avg_ms)} hint={delta(quality.latency_avg_ms, prev.latency_avg_ms, ' ms') ?? undefined} />
        <StatTile label="Latencia p95" value={fmtMs(quality.latency_p95_ms)} hint={`Máxima ${fmtMs(quality.latency_max_ms)}`} />
        <StatTile label="Jitter medio" value={fmtMs(quality.jitter_avg_ms)} hint={delta(quality.jitter_avg_ms, prev.jitter_avg_ms, ' ms') ?? undefined} />
        <StatTile
          label="Pérdida media"
          value={fmtPct(quality.packet_loss_avg_pct)}
          tone={quality.packet_loss_avg_pct == null ? 'default' : quality.packet_loss_avg_pct < 1 ? 'good' : quality.packet_loss_avg_pct < 5 ? 'warn' : 'bad'}
          hint={delta(quality.packet_loss_avg_pct, prev.packet_loss_avg_pct, ' pts') ?? undefined}
        />
      </div>

      {quality.series.length < 2 ? (
        <Empty>Aún no hay suficientes mediciones para graficar (el ping se reparte entre rondas de un minuto).</Empty>
      ) : (
        <>
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-semibold text-foreground">Latencia y jitter por {hourly ? 'hora' : 'día'} (ms)</p>
              <Legend items={[
                { label: 'Latencia media', color: SERIES.primary },
                { label: 'Latencia p95', color: SERIES.primary, dashed: true },
                { label: 'Jitter', color: SERIES.secondary },
              ]} />
            </div>
            <div className="h-56">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={quality.series} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke={GRID} vertical={false} />
                  <XAxis dataKey="bucket" tickFormatter={tick} {...AXIS} {...xAxis} />
                  <YAxis unit=" ms" width={60} {...AXIS} />
                  <Tooltip
                    {...TOOLTIP_STYLE}
                    labelFormatter={label}
                    formatter={(v, name) => [fmtMs(v as number), NAMES[String(name)] ?? String(name)]}
                  />
                  <Line type="monotone" dataKey="latency_avg_ms" stroke={SERIES.primary} strokeWidth={2} dot={false} activeDot={{ r: 4 }} connectNulls isAnimationActive={false} />
                  <Line type="monotone" dataKey="latency_p95_ms" stroke={SERIES.primary} strokeWidth={1.5} strokeDasharray="4 3" dot={false} activeDot={{ r: 4 }} connectNulls isAnimationActive={false} />
                  <Line type="monotone" dataKey="jitter_avg_ms" stroke={SERIES.secondary} strokeWidth={2} dot={false} activeDot={{ r: 4 }} connectNulls isAnimationActive={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>
          <div className="space-y-2">
            <p className="text-xs font-semibold text-foreground">Pérdida de paquetes por {hourly ? 'hora' : 'día'} (%)</p>
            <div className="h-28">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={quality.series} margin={{ top: 4, right: 8, left: -12, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke={GRID} vertical={false} />
                  <XAxis dataKey="bucket" tickFormatter={tick} minTickGap={40} {...AXIS} />
                  <YAxis unit=" %" width={60} allowDecimals={false} {...AXIS} />
                  <Tooltip
                    {...TOOLTIP_STYLE}
                    cursor={{ fill: 'rgba(255,255,255,0.05)' }}
                    labelFormatter={label}
                    formatter={(v) => [fmtPct(v as number), 'Pérdida']}
                  />
                  <Bar dataKey="packet_loss_avg_pct" fill={STATUS.critical} radius={[4, 4, 0, 0]} maxBarSize={18} isAnimationActive={false} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        </>
      )}
    </Section>
  )
}
