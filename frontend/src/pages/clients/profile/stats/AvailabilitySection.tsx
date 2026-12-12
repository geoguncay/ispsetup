import { useMemo, useState } from 'react'
import { useBucketFormat } from './useBucketFormat'
import { formatDuration } from '@/pages/devices/shared/formatDuration'
import type { AvailabilityPoint, ClientStats } from './types'
import { fmtPct, STATUS } from './chartTheme'
import { Empty, Legend, Section, StatTile } from './chartKit'

type CellState = 'good' | 'warning' | 'critical' | 'suspended' | 'unknown'

const CELL_COLOR: Record<CellState, string> = {
  good: STATUS.good,
  warning: STATUS.warning,
  critical: STATUS.critical,
  suspended: STATUS.suspended,
  unknown: STATUS.unknown,
}

const CELL_LABEL: Record<CellState, string> = {
  good: '≥ 99,5 %',
  warning: '95–99,5 %',
  critical: '< 95 %',
  suspended: 'Suspendido',
  unknown: 'Sin datos',
}

function cellState(p: AvailabilityPoint | undefined): CellState {
  if (!p) return 'unknown'
  if (p.availability_pct == null) return p.suspended > 0 ? 'suspended' : 'unknown'
  return p.availability_pct >= 99.5 ? 'good' : p.availability_pct >= 95 ? 'warning' : 'critical'
}

/** Todos los buckets del periodo, con los que no tienen datos rellenados (alineados a los del backend). */
function fillBuckets(series: AvailabilityPoint[], start: string, end: string, resolution: number) {
  const step = resolution * 1000
  const byTime = new Map(series.map((p) => [new Date(p.bucket).getTime(), p]))
  const align = series.length ? new Date(series[0].bucket).getTime() % step : 0
  const s = new Date(start).getTime()
  const first = s - ((((s - align) % step) + step) % step)
  const out: Array<{ time: number; point?: AvailabilityPoint }> = []
  for (let t = first; t < new Date(end).getTime(); t += step) out.push({ time: t, point: byTime.get(t) })
  return out
}

export function AvailabilitySection({ stats }: { stats: ClientStats }) {
  const { availability, period } = stats
  const hourly = period.resolution_seconds === 3600
  const fmt = useBucketFormat(stats.timezone, hourly)
  const cells = useMemo(
    () => fillBuckets(availability.series, period.start, period.end, period.resolution_seconds),
    [availability.series, period],
  )
  const [hover, setHover] = useState<number | null>(null)
  const o = availability.outages
  const hovered = hover != null ? cells[hover] : null
  const minutes = (n: number) => formatDuration(n * 60)

  return (
    <Section
      title="Disponibilidad"
      subtitle={
        <>
          Tiempo en línea sobre el tiempo con dato (en línea + caído); las suspensiones y las rondas sin respuesta del
          router no cuentan.
          {availability.coverage_pct != null && ` Cobertura del periodo: ${fmtPct(availability.coverage_pct, 0)}.`}
        </>
      }
    >
      {availability.series.length === 0 ? (
        <Empty>Aún no hay historial de presencia para este periodo (se registra cada minuto desde el router).</Empty>
      ) : (
        <div className="space-y-2">
          <div className="h-5 text-xs text-foreground" aria-live="polite">
            {hovered ? (
              <>
                <span className="font-semibold">{fmt.label(new Date(hovered.time).toISOString())}</span>
                {' · '}
                {hovered.point ? (
                  <span className="text-muted-foreground">
                    {hovered.point.availability_pct == null
                      ? CELL_LABEL[cellState(hovered.point)]
                      : `Disponibilidad ${fmtPct(hovered.point.availability_pct, 2)}`}
                    {' · en línea '}{minutes(hovered.point.online)}
                    {hovered.point.offline > 0 && ` · caído ${minutes(hovered.point.offline)}`}
                    {hovered.point.suspended > 0 && ` · suspendido ${minutes(hovered.point.suspended)}`}
                    {hovered.point.unknown > 0 && ` · sin dato ${minutes(hovered.point.unknown)}`}
                  </span>
                ) : (
                  <span className="text-muted-foreground">Sin datos</span>
                )}
              </>
            ) : (
              <span className="text-muted-foreground">Pasa el cursor sobre la barra para ver cada {hourly ? 'hora' : 'día'}.</span>
            )}
          </div>
          <div
            className={`flex h-9 items-stretch ${cells.length > 120 ? 'gap-px' : 'gap-[2px]'}`}
            onMouseLeave={() => setHover(null)}
            role="img"
            aria-label={`Disponibilidad por ${hourly ? 'hora' : 'día'}`}
          >
            {cells.map((c, i) => {
              const state = cellState(c.point)
              return (
                <div
                  key={c.time}
                  className="min-w-px flex-1 rounded-[2px] transition-opacity"
                  style={{ background: CELL_COLOR[state], opacity: hover == null || hover === i ? 1 : 0.55 }}
                  onMouseEnter={() => setHover(i)}
                />
              )
            })}
          </div>
          <div className="flex justify-between text-[10px] text-muted-foreground">
            <span>{fmt.label(period.start)}</span>
            <span>Ahora</span>
          </div>
          <Legend items={(Object.keys(CELL_LABEL) as CellState[]).map((s) => ({ label: CELL_LABEL[s], color: CELL_COLOR[s], square: true }))} />
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile
          label="Cortes"
          value={String(o.count)}
          tone={o.ongoing ? 'bad' : o.count === 0 ? 'good' : 'default'}
          hint={o.ongoing ? `En curso desde hace ${formatDuration(o.ongoing.duration_seconds)}` : 'Atribuibles al cliente'}
        />
        <StatTile label="Tiempo caído" value={o.downtime_seconds ? formatDuration(o.downtime_seconds) : '0'} hint="Dentro del periodo" />
        <StatTile label="Corte más largo" value={o.longest_seconds != null ? formatDuration(o.longest_seconds) : '—'} />
        <StatTile label="Recuperación media" value={o.mttr_seconds != null ? formatDuration(o.mttr_seconds) : '—'} hint="De los cortes ya cerrados" />
      </div>

      {o.items.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-border text-left text-[10px] uppercase tracking-wider text-muted-foreground">
                <th className="py-2 pr-4 font-semibold">Inicio</th>
                <th className="py-2 pr-4 font-semibold">Fin</th>
                <th className="py-2 pr-4 font-semibold">Duración</th>
                <th className="py-2 font-semibold">Terminó</th>
              </tr>
            </thead>
            <tbody>
              {o.items.map((it) => (
                <tr key={it.started_at} className="border-b border-border/50">
                  <td className="py-2 pr-4 font-mono">{fmt.dateTime(it.started_at)}</td>
                  <td className="py-2 pr-4 font-mono">{it.ended_at ? fmt.dateTime(it.ended_at) : '—'}</td>
                  <td className="py-2 pr-4 font-mono">{formatDuration(it.duration_seconds)}</td>
                  <td className="py-2">
                    {it.ongoing
                      ? <span className="text-rose-400 font-semibold">En curso</span>
                      : it.end_reason === 'suspended' ? 'Se suspendió' : 'Volvió en línea'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {o.count > o.items.length && (
            <p className="mt-2 text-[11px] text-muted-foreground">Se muestran los {o.items.length} cortes más recientes de {o.count}.</p>
          )}
        </div>
      )}
    </Section>
  )
}
