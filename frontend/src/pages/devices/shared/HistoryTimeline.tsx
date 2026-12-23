import { TimelineBars, type TimeRange, type TimelineBar } from '@/components/TimelineBars'
import { KIND_LABELS, rowTime, type HistoryKind, type HistoryRow } from './deviceHistory'

const WINDOW_HOURS = 24
const BUCKETS = 288 // intervalos de 5 min, alineados al reloj (igual que /alerts/timeline)
const TICKS = 6 // una etiqueta cada 4 h

const KIND_COLOR: Record<HistoryKind, string> = {
  alerta: 'bg-amber-400',
  conexion: 'bg-sky-400',
  cliente: 'bg-brand-400',
  configuracion: 'bg-slate-400',
  puerto: 'bg-slate-300',
  script: 'bg-brand-300',
  log: 'bg-violet-400',
}

/** Cuenta las filas de cada intervalo de las últimas 24 h y les asigna el color del tipo más frecuente. */
export function buildHistoryBars(rows: HistoryRow[], now: number = Date.now()): TimelineBar[] {
  const width = (WINDOW_HOURS * 3600_000) / BUCKETS
  const gridEnd = Math.ceil(now / width) * width
  const gridStart = gridEnd - BUCKETS * width

  const counts: Record<string, Partial<Record<HistoryKind, number>>> = {}
  for (const row of rows) {
    const t = rowTime(row)
    if (!t || t < gridStart || t >= gridEnd) continue
    const index = Math.min(Math.floor((t - gridStart) / width), BUCKETS - 1)
    const key = String(index)
    const perKind = (counts[key] ??= {})
    perKind[row.kind] = (perKind[row.kind] ?? 0) + 1
  }

  return Array.from({ length: BUCKETS }, (_, i) => {
    const start = gridStart + i * width
    const perKind = counts[String(i)] ?? {}
    const entries = Object.entries(perKind) as [HistoryKind, number][]
    const total = entries.reduce((sum, [, n]) => sum + n, 0)
    const dominant = entries.sort((a, b) => b[1] - a[1])[0]?.[0] ?? null
    return {
      start: new Date(start).toISOString(),
      end: new Date(start + width).toISOString(),
      total,
      color: dominant ? KIND_COLOR[dominant] : null,
      details:
        total > 0 ? (
          <p className="text-muted-foreground">
            {entries.map(([kind, n]) => `${n} ${KIND_LABELS[kind].toLowerCase()}`).join(' · ')}
          </p>
        ) : null,
    }
  })
}

interface HistoryTimelineProps {
  rows: HistoryRow[]
  selected: TimeRange | null
  onSelect: (range: TimeRange | null) => void
}

/** Línea de tiempo del historial: eventos de las últimas 24 h; un clic filtra la tabla a ese intervalo. */
export function HistoryTimeline({ rows, selected, onSelect }: HistoryTimelineProps) {
  const bars = buildHistoryBars(rows)
  const total = bars.reduce((sum, b) => sum + b.total, 0)

  return (
    <div className="glass-card px-4 pt-4 pb-3">
      <div className="mb-2 flex items-center justify-between text-xs text-muted-foreground">
        <span>Eventos de las últimas {WINDOW_HOURS} h</span>
        <span className="font-mono">{total} en el periodo</span>
      </div>
      <TimelineBars bars={bars} ticks={TICKS} selected={selected} onSelect={onSelect} />
    </div>
  )
}
