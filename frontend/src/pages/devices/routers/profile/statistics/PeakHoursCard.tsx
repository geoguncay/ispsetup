import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Clock } from 'lucide-react'
import { useTimeFormat } from '@/hooks/useDateFormat'
import { formatBytes } from '@/pages/devices/shared/formatBytes'
import type { CommercialStats } from './statsTypes'

const DAYS = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom']
const DAYS_LONG = ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo']
const DAYS_TITLE = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo']

function formatHourSlot(hour: number, hour12: boolean): string {
  if (!hour12) {
    return `${String(hour).padStart(2, '0')}:00`
  }
  const suffix = hour >= 12 ? 'p. m.' : 'a. m.'
  const h12 = hour % 12 || 12
  return `${h12}:00 ${suffix}`
}

function formatHourRange(hour: number, hour12: boolean): string {
  const next = (hour + 1) % 24
  return `${formatHourSlot(hour, hour12)} – ${formatHourSlot(next, hour12)}`
}

interface HoveredCellState {
  day: number
  hour: number
  value: number
  anchorX: number
  anchorTop: number
  anchorBottom: number
}

/** Mapa de calor del consumo por día y hora local: dice cuándo se satura la red. */
export function PeakHoursCard({ data, periodLabel }: { data: CommercialStats['peak_hours'] | undefined; periodLabel: string }) {
  const hour12 = useTimeFormat() === '12H'
  const [hovered, setHovered] = useState<HoveredCellState | null>(null)

  const cells = data?.cells
  const max = cells ? Math.max(1, ...cells.flat()) : 1
  const hasData = !!cells && cells.flat().some((value) => value > 0)

  useEffect(() => {
    if (!hovered) return
    const clear = () => setHovered(null)
    window.addEventListener('scroll', clear, true)
    window.addEventListener('resize', clear)
    return () => {
      window.removeEventListener('scroll', clear, true)
      window.removeEventListener('resize', clear)
    }
  }, [hovered])

  const handleCellEnter = (day: number, hour: number, value: number, el: HTMLElement) => {
    const rect = el.getBoundingClientRect()
    setHovered({
      day,
      hour,
      value,
      anchorX: rect.left + rect.width / 2,
      anchorTop: rect.top,
      anchorBottom: rect.bottom,
    })
  }

  const renderTooltip = () => {
    if (!hovered || typeof document === 'undefined') return null
    const { day, hour, value, anchorX, anchorTop, anchorBottom } = hovered
    const isPeak = data?.peak?.weekday === day && data?.peak?.hour === hour && value > 0
    const pct = value <= 0 ? 0 : (value / max) * 100
    const pctText = value <= 0 ? '0%' : pct < 1 ? '<1%' : `${Math.round(pct)}%`

    const halfWidth = 115
    const clampedX = Math.max(halfWidth + 12, Math.min(window.innerWidth - halfWidth - 12, anchorX))
    const placeBelow = anchorTop < 115

    return createPortal(
      <div
        role="tooltip"
        style={{
          position: 'fixed',
          left: clampedX,
          top: placeBelow ? anchorBottom + 8 : anchorTop - 8,
          transform: placeBelow ? 'translate(-50%, 0)' : 'translate(-50%, -100%)',
        }}
        className="pointer-events-none z-[100] min-w-[205px] glass-card p-3 border border-border/50 backdrop-blur-md rounded-xl text-xs space-y-1.5 shadow-xl"
      >
        <div className="flex items-center justify-between gap-3">
          <span className="font-mono text-[10px] text-muted-foreground uppercase tracking-wider">
            {DAYS_TITLE[day]} · {formatHourRange(hour, hour12)}
          </span>
          {isPeak && (
            <span className="rounded bg-emerald-500/20 border border-emerald-400/40 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-300">
              Hora pico
            </span>
          )}
        </div>

        <div className="space-y-1">
          <div className="flex items-center justify-between gap-5">
            <span className="flex items-center gap-1.5 text-emerald-400 font-medium">
              <span className="w-2 h-2 rounded-full bg-emerald-400" />
              Consumo
            </span>
            <span className="font-mono font-semibold text-foreground">
              {formatBytes(value)}
            </span>
          </div>

          <div className="flex items-center justify-between gap-5">
            <span className="text-muted-foreground font-medium">Respecto al pico</span>
            <span className="font-mono font-semibold text-muted-foreground">{pctText}</span>
          </div>
        </div>
      </div>,
      document.body,
    )
  }

  return (
    <section className="glass-card p-5 space-y-3">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <Clock className="h-4 w-4 text-brand-400" /> Horas pico · {periodLabel}
        </h3>
        {hasData && data?.peak && (
          <p className="text-[11px] text-muted-foreground">
            Mayor carga: {DAYS_LONG[data.peak.weekday]} a las {formatHourSlot(data.peak.hour, hour12)} ({formatBytes(data.peak.bytes)}). Hora local ({data.timezone}).
          </p>
        )}
      </div>

      {!hasData || !cells ? (
        <p className="py-8 text-center text-xs text-muted-foreground">Sin consumo registrado en este periodo.</p>
      ) : (
        <div className="overflow-x-auto" onMouseLeave={() => setHovered(null)}>
          <div className="min-w-[600px] space-y-1">
            <div className="grid gap-[3px] lg:h-64" style={{ gridTemplateColumns: '2.25rem repeat(24, minmax(0, 1fr))' }}>
              <span />
              {Array.from({ length: 24 }, (_, hour) => (
                <span key={hour} className="text-center font-mono text-[9px] text-muted-foreground">{hour % 3 === 0 ? hour : ''}</span>
              ))}
              {cells.map((row, day) => (
                <div key={DAYS[day]} className="contents">
                  <span className="pr-1 text-right text-[10px] leading-5 text-muted-foreground">{DAYS[day]}</span>
                  {row.map((value, hour) => {
                    const isHovered = hovered?.day === day && hovered?.hour === hour
                    return (
                      <span
                        key={hour}
                        tabIndex={0}
                        aria-label={`${DAYS_TITLE[day]} ${formatHourRange(hour, hour12)}: ${formatBytes(value)}`}
                        onMouseEnter={(e) => handleCellEnter(day, hour, value, e.currentTarget)}
                        onFocus={(e) => handleCellEnter(day, hour, value, e.currentTarget)}
                        onBlur={() => setHovered(null)}
                        className={`h-5 rounded-[3px] bg-emerald-400 cursor-pointer outline-none transition-all ${
                          isHovered ? 'ring-1 ring-white/80 brightness-110 z-10' : 'hover:bg-emerald-300'
                        }`}
                        style={{ opacity: isHovered ? Math.max(0.45, 0.12 + 0.88 * (value / max)) : value > 0 ? 0.12 + 0.88 * (value / max) : 0.05 }}
                      />
                    )
                  })}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {renderTooltip()}
    </section>
  )
}
