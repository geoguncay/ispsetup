import { Line, LineChart, ResponsiveContainer, Tooltip, YAxis } from 'recharts'
import { signalTone } from '../../snmpFormat'
import type { ClientStats, HealthKey } from './types'
import { HEALTH_LEVELS } from '../../healthLevel'
import { delta, fmtMs, fmtPct, SERIES, STATUS, TOOLTIP_STYLE } from './chartTheme'
import { useBucketFormat } from './useBucketFormat'
import { StatTile, type Tone } from './chartKit'

const COMPONENT_LABELS: Record<HealthKey, string> = {
  availability: 'Disponibilidad',
  quality: 'Calidad de conexión',
  radio: 'Señal de radio',
  billing: 'Pagos',
  support: 'Soporte',
}

function scoreColor(score: number) {
  return score >= 80 ? STATUS.good : score >= 60 ? STATUS.warning : STATUS.critical
}

function availabilityTone(pct: number | null): Tone {
  if (pct == null) return 'default'
  return pct >= 99.5 ? 'good' : pct >= 95 ? 'warn' : 'bad'
}

function latencyTone(ms: number | null): Tone {
  if (ms == null) return 'default'
  return ms <= 40 ? 'good' : ms <= 100 ? 'warn' : 'bad'
}

/** Puntaje de salud con su desglose y los cuatro indicadores principales del periodo. */
export function SummarySection({ stats }: { stats: ClientStats }) {
  const { health, availability, quality, radio, billing } = stats
  const level = HEALTH_LEVELS[health.level]
  const known = health.level !== 'unknown'
  const signals = radio.devices.map((d) => d.signal_avg_dbm).filter((v): v is number => v != null)
  const worstSignal = signals.length ? Math.min(...signals) : null
  const sTone = signalTone(worstSignal)
  const components = (Object.keys(COMPONENT_LABELS) as HealthKey[]).filter((k) => health.components[k])

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
      <section className="glass-card p-5">
        <div className="flex items-center gap-4">
          <div
            className="flex h-20 w-20 shrink-0 flex-col items-center justify-center rounded-full border-4"
            style={{ borderColor: level.color }}
            aria-label={known ? `Puntaje de salud ${health.score} de 100` : 'Sin datos de red para el puntaje'}
          >
            <span className="font-mono text-2xl font-bold text-foreground">{known ? Math.round(health.score) : '—'}</span>
            <span className="text-[9px] uppercase tracking-wider text-muted-foreground">de 100</span>
          </div>
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Salud del cliente</p>
            <p className="mt-1 flex items-center gap-1.5 text-lg font-bold text-foreground">
              <level.Icon className="h-5 w-5" style={{ color: level.color }} /> {level.label}
            </p>
            {!known && (
              <p className="mt-0.5 text-[11px] text-muted-foreground">
                Sin presencia, pings ni SNMP en el periodo: el puntaje solo refleja pagos y soporte.
              </p>
            )}
          </div>
        </div>
        <HealthTrend stats={stats} />
        <ul className="mt-4 space-y-2.5">
          {components.map((k) => {
            const c = health.components[k]!
            return (
              <li key={k}>
                <div className="flex items-baseline justify-between gap-2 text-xs">
                  <span className="text-foreground">{COMPONENT_LABELS[k]}</span>
                  <span className="font-mono text-muted-foreground">{Math.round(c.score)}</span>
                </div>
                <div className="mt-1 h-1.5 rounded-full bg-muted">
                  <div className="h-1.5 rounded-full" style={{ width: `${c.score}%`, background: scoreColor(c.score) }} />
                </div>
                <p className="mt-0.5 text-[11px] text-muted-foreground">{c.reason} · peso {c.weight} %</p>
              </li>
            )
          })}
        </ul>
        {health.missing.length > 0 && (
          <p className="mt-3 text-[11px] text-muted-foreground">
            Sin datos para: {health.missing.map((k) => COMPONENT_LABELS[k].toLowerCase()).join(', ')}. El puntaje se
            calcula con el resto.
          </p>
        )}
      </section>

      <div className="grid grid-cols-2 gap-3 content-start">
        <StatTile
          label="Disponibilidad"
          value={fmtPct(availability.availability_pct, 2)}
          tone={availabilityTone(availability.availability_pct)}
          hint={availability.availability_pct == null
            ? 'Aún sin historial de presencia'
            : delta(availability.availability_pct, availability.previous_availability_pct, ' pts', 2)
              ?? `${availability.outages.count} corte${availability.outages.count === 1 ? '' : 's'} en el periodo`}
        />
        <StatTile
          label="Latencia p95"
          value={fmtMs(quality.latency_p95_ms)}
          tone={latencyTone(quality.latency_p95_ms)}
          hint={quality.latency_p95_ms == null
            ? 'Sin pings en el periodo'
            : `Media ${fmtMs(quality.latency_avg_ms)} · pérdida ${fmtPct(quality.packet_loss_avg_pct)}`}
        />
        <StatTile
          label="Señal de la antena"
          value={worstSignal == null ? '—' : `${Math.round(worstSignal)} dBm`}
          tone={sTone === 'none' ? 'default' : sTone}
          hint={worstSignal == null
            ? 'Sin equipos monitoreados por SNMP'
            : radio.devices.length > 1 ? 'Media del equipo con peor señal' : 'Media del periodo'}
        />
        <StatTile
          label="Pagos a tiempo"
          value={fmtPct(billing.on_time_pct, 0)}
          tone={billing.overdue_debt > 0 ? 'bad' : billing.on_time_pct == null ? 'default'
            : billing.on_time_pct >= 90 ? 'good' : billing.on_time_pct >= 60 ? 'warn' : 'bad'}
          hint={billing.overdue_debt > 0
            ? `Deuda vencida $${billing.overdue_debt.toFixed(2)}`
            : billing.invoices_measured
              ? `${billing.invoices_measured} factura${billing.invoices_measured === 1 ? '' : 's'} con vencimiento en el periodo`
              : 'Sin facturas que medir en el periodo'}
        />
      </div>
    </div>
  )
}

/** Tendencia del puntaje diario guardado (una línea, eje 0–100). */
function HealthTrend({ stats }: { stats: ClientStats }) {
  const fmt = useBucketFormat(stats.timezone, false)
  const points = stats.health_history
    .filter((d) => d.level !== 'unknown')
    .map((d) => ({ day: d.day, score: d.score }))
  if (points.length < 2) return null
  return (
    <div className="mt-4">
      <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Puntaje por día</p>
      <div className="h-14">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={points} margin={{ top: 4, right: 4, bottom: 0, left: 4 }}>
            <YAxis domain={[0, 100]} hide />
            <Tooltip
              {...TOOLTIP_STYLE}
              labelFormatter={(d) => fmt.label(`${d}T12:00:00Z`)}
              formatter={(v) => [Math.round(Number(v)), 'Puntaje']}
            />
            <Line dataKey="score" stroke={SERIES.primary} strokeWidth={2} dot={false} isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
      </div>
    </div>
  )
}
