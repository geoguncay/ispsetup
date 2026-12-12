import { useState } from 'react'
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { useBucketFormat } from './useBucketFormat'
import { formatVolume } from '@/lib/traffic'
import type { ClientStats } from './types'
import { AXIS, formatRate, GRID, SERIES, TOOLTIP_STYLE } from './chartTheme'
import { Empty, Legend, Section, StatTile } from './chartKit'

const DAYS = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom']
// Gama secuencial de un solo tono (azul), de cerca de la superficie a brillante (skill dataviz).
const RAMP = ['#0e3d7e', '#1757ac', '#2370cd', '#338ced', '#6aabf1', '#9dc8f7']
const ZERO = 'rgba(255,255,255,0.04)'

function rampColor(value: number, max: number) {
  if (!value || !max) return ZERO
  return RAMP[Math.min(Math.floor((value / max) * RAMP.length), RAMP.length - 1)]
}

function Heatmap({ data, timezone }: { data: number[][]; timezone: string }) {
  const [hover, setHover] = useState<{ d: number; h: number } | null>(null)
  const max = Math.max(0, ...data.flat())
  if (!max) return <Empty>Sin consumo registrado para el mapa de horas.</Empty>
  const hv = hover ? data[hover.d][hover.h] : null
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-semibold text-foreground">Consumo medio por hora del día ({timezone})</p>
        <p className="h-4 text-[11px] text-muted-foreground" aria-live="polite">
          {hover ? `${DAYS[hover.d]} ${String(hover.h).padStart(2, '0')}:00 · ${formatVolume(hv ?? 0)} por hora en promedio` : 'Pasa el cursor sobre una celda'}
        </p>
      </div>
      <div className="overflow-x-auto">
        <div className="grid min-w-[560px] gap-[2px]" style={{ gridTemplateColumns: '32px repeat(24, minmax(0, 1fr))' }} onMouseLeave={() => setHover(null)}>
          <span />
          {Array.from({ length: 24 }, (_, h) => (
            <span key={h} className="text-center text-[9px] text-muted-foreground">{h % 3 === 0 ? h : ''}</span>
          ))}
          {data.map((row, d) => (
            <div key={d} className="contents">
              <span className="pr-1 text-right text-[10px] leading-5 text-muted-foreground">{DAYS[d]}</span>
              {row.map((v, h) => (
                <div
                  key={h}
                  className="h-5 rounded-[3px]"
                  style={{
                    background: rampColor(v, max),
                    outline: hover?.d === d && hover?.h === h ? '2px solid rgba(255,255,255,0.8)' : undefined,
                  }}
                  onMouseEnter={() => setHover({ d, h })}
                />
              ))}
            </div>
          ))}
        </div>
      </div>
      <div className="flex items-center gap-2 text-[10px] text-muted-foreground">
        <span>Menos</span>
        {RAMP.map((c) => <span key={c} className="h-2.5 w-5 rounded-sm" style={{ background: c }} />)}
        <span>Más ({formatVolume(max)}/h)</span>
      </div>
    </div>
  )
}

/** Consumo del periodo, horas de uso y saturación del plan. */
export function UsageSection({ stats }: { stats: ClientStats }) {
  const { usage, period } = stats
  const hourly = period.resolution_seconds === 3600
  const fmt = useBucketFormat(stats.timezone, hourly)
  const peakPct = usage.plan_download_bps && usage.peak_download_bps
    ? Math.round((usage.peak_download_bps / usage.plan_download_bps) * 100) : null

  return (
    <Section title="Uso" subtitle="Descarga y subida medidas en el router (cola o Traffic Flow).">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="Consumo total" value={formatVolume(usage.download_bytes + usage.upload_bytes)} hint={`↓ ${formatVolume(usage.download_bytes)} · ↑ ${formatVolume(usage.upload_bytes)}`} />
        <StatTile label="Promedio diario" value={formatVolume(usage.daily_avg_bytes)} />
        <StatTile
          label="Pico de descarga"
          value={formatRate(usage.peak_download_bps)}
          tone={peakPct == null ? 'default' : peakPct >= 90 ? 'warn' : 'default'}
          hint={peakPct != null ? `${peakPct} % del plan · p95 por hora ${formatRate(usage.p95_hourly_download_bps)}` : 'Sin plan o sin datos por hora'}
        />
        <StatTile
          label="Horas saturadas"
          value={usage.saturated_hours == null ? '—' : String(usage.saturated_hours)}
          tone={usage.saturated_hours == null ? 'default' : usage.saturated_hours === 0 ? 'good' : usage.saturated_hours > 20 ? 'bad' : 'warn'}
          hint={usage.saturated_hours == null
            ? 'El cliente no tiene plan activo'
            : `Con pico ≥ ${usage.saturation_threshold_pct} % del plan, de ${usage.hours_with_rates} h medidas`}
        />
      </div>

      {usage.series.length === 0 ? (
        <Empty>Sin consumo registrado en el periodo.</Empty>
      ) : (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-semibold text-foreground">Consumo por {hourly ? 'hora' : 'día'}</p>
            <Legend items={[{ label: 'Descarga', color: SERIES.primary, square: true }, { label: 'Subida', color: SERIES.secondary, square: true }]} />
          </div>
          <div className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={usage.series} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke={GRID} vertical={false} />
                <XAxis dataKey="bucket" tickFormatter={fmt.tick} minTickGap={40} {...AXIS} />
                <YAxis tickFormatter={(v) => formatVolume(v as number)} width={78} {...AXIS} />
                <Tooltip
                  {...TOOLTIP_STYLE}
                  cursor={{ fill: 'rgba(255,255,255,0.05)' }}
                  labelFormatter={(v) => fmt.label(String(v))}
                  formatter={(v, name) => [formatVolume(v as number), name === 'download_bytes' ? 'Descarga' : 'Subida']}
                />
                {/* Apiladas: la altura total es el consumo; el borde del color de la superficie las separa. */}
                <Bar dataKey="download_bytes" stackId="t" fill={SERIES.primary} stroke="#0b1121" strokeWidth={2} maxBarSize={28} isAnimationActive={false} />
                <Bar dataKey="upload_bytes" stackId="t" fill={SERIES.secondary} stroke="#0b1121" strokeWidth={2} radius={[4, 4, 0, 0]} maxBarSize={28} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}

      <Heatmap data={usage.heatmap} timezone={stats.timezone} />
    </Section>
  )
}
