import { Clock } from 'lucide-react'
import { formatBytes } from '@/pages/devices/shared/formatBytes'
import type { CommercialStats } from './statsTypes'

const DAYS = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom']
const DAYS_LONG = ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo']
const hourLabel = (hour: number) => `${String(hour).padStart(2, '0')}:00`

/** Mapa de calor del consumo por día y hora local: dice cuándo se satura la red. */
export function PeakHoursCard({ data, periodLabel }: { data: CommercialStats['peak_hours'] | undefined; periodLabel: string }) {
  const cells = data?.cells
  const max = cells ? Math.max(1, ...cells.flat()) : 1
  const hasData = !!cells && cells.flat().some((value) => value > 0)

  return (
    <section className="glass-card p-5 space-y-3">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <Clock className="h-4 w-4 text-brand-400" /> Horas pico · {periodLabel}
        </h3>
        {hasData && data?.peak && (
          <p className="text-[11px] text-muted-foreground">
            Mayor carga: {DAYS_LONG[data.peak.weekday]} a las {hourLabel(data.peak.hour)} ({formatBytes(data.peak.bytes)}). Hora local ({data.timezone}).
          </p>
        )}
      </div>

      {!hasData || !cells ? (
        <p className="py-8 text-center text-xs text-muted-foreground">Sin consumo registrado en este periodo.</p>
      ) : (
        <div className="overflow-x-auto">
          <div className="min-w-[600px] space-y-1">
            <div className="grid gap-[3px] lg:h-64" style={{ gridTemplateColumns: '2.25rem repeat(24, minmax(0, 1fr))' }}>
              <span />
              {Array.from({ length: 24 }, (_, hour) => (
                <span key={hour} className="text-center font-mono text-[9px] text-muted-foreground">{hour % 3 === 0 ? hour : ''}</span>
              ))}
              {cells.map((row, day) => (
                <div key={DAYS[day]} className="contents">
                  <span className="pr-1 text-right text-[10px] leading-5 text-muted-foreground">{DAYS[day]}</span>
                  {row.map((value, hour) => (
                    <span
                      key={hour}
                      className="h-5 rounded-[3px] bg-emerald-400 hover:bg-emerald-500 transition-opacity"
                      style={{ opacity: value > 0 ? 0.12 + 0.88 * (value / max) : 0.05 }}
                      title={`${DAYS[day]} ${hourLabel(hour)} · ${formatBytes(value)}`}
                    />
                  ))}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
