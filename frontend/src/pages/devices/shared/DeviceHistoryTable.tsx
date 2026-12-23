import { useMemo, useState } from 'react'
import { ClipboardList, Loader2 } from 'lucide-react'
import { formatDateTime } from '@/lib/utils'
import { useDateFormat, useTimeFormat } from '@/hooks/useDateFormat'
import { PaginationBar } from './PaginationBar'
import { HistoryTimeline } from './HistoryTimeline'
import type { TimeRange } from '@/components/TimelineBars'
import { formatClock } from '@/pages/notifications/notificationFormat'
import { KIND_CLASSES, KIND_LABELS, dropRedundantConnectionRows, rowTime, type HistoryKind, type HistoryRow } from './deviceHistory'

const PAGE_SIZE = 10
const KIND_ORDER: HistoryKind[] = ['conexion', 'configuracion', 'cliente', 'alerta', 'puerto', 'script', 'log']

const PREVIEW_CHARS = 140

/**
 * Detalle de una fila. Si el texto es largo se muestra recortado a 2 líneas
 * y un botón "Ver más" lo expande dentro de la misma fila.
 */
function DetailCell({ lines }: { lines: string[] }) {
  const [expanded, setExpanded] = useState(false)
  if (lines.length === 0) return <span className="text-xs text-muted-foreground">—</span>

  const long = lines.length > 2 || lines.join('\n').length > PREVIEW_CHARS
  const showFull = expanded || !long

  return (
    <div className="space-y-1 text-xs text-muted-foreground">
      {showFull ? (
        <ul className="space-y-0.5">
          {lines.map((line, i) => <li key={i} className="break-words">{line}</li>)}
        </ul>
      ) : (
        <p
          className="break-words"
          style={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}
        >
          {lines.join(' · ')}
        </p>
      )}
      {long && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="font-semibold text-brand-400 hover:underline"
        >
          {expanded ? 'Ver menos' : 'Ver más'}
        </button>
      )}
    </div>
  )
}

interface DeviceHistoryTableProps {
  rows: HistoryRow[]
  loading?: boolean
  emptyText: string
}

/** Historial unificado del equipo: filtros por tipo (solo los que tienen filas) y paginación de 10 en 10. */
export function DeviceHistoryTable({ rows, loading = false, emptyText }: DeviceHistoryTableProps) {
  const dateFormat = useDateFormat()
  const timeFormat = useTimeFormat()
  const [filter, setFilter] = useState<HistoryKind | 'todos'>('todos')
  const [page, setPage] = useState(1)
  // Intervalo elegido en la línea de tiempo: filtra las filas a ese rango.
  const [range, setRange] = useState<TimeRange | null>(null)

  const sorted = useMemo(
    () => dropRedundantConnectionRows(rows).sort((a, b) => rowTime(b) - rowTime(a)),
    [rows],
  )
  const inRange = range
    ? sorted.filter((row) => {
        const t = rowTime(row)
        return t >= Date.parse(range.from) && t < Date.parse(range.to)
      })
    : sorted
  const kinds = KIND_ORDER.filter((kind) => inRange.some((row) => row.kind === kind))
  const visible = filter === 'todos' ? inRange : inRange.filter((row) => row.kind === filter)

  const totalPages = Math.max(1, Math.ceil(visible.length / PAGE_SIZE))
  const currentPage = Math.min(page, totalPages)
  const pageRows = visible.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE)

  if (loading && rows.length === 0) {
    return (
      <div className="flex items-center justify-center gap-2 py-12 text-muted-foreground">
        <Loader2 className="h-5 w-5 animate-spin" />
        <span className="text-sm">Cargando historial...</span>
      </div>
    )
  }

  if (rows.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-border/40 py-12 text-center text-sm text-muted-foreground">
        <ClipboardList className="mx-auto mb-2 h-8 w-8 opacity-30" />
        <p>{emptyText}</p>
      </div>
    )
  }

  const chip = (active: boolean) => (active ? 'btn-primary text-xs py-1.5 px-3' : 'btn-secondary text-xs py-1.5 px-3')

  return (
    <div className="space-y-4">
      <HistoryTimeline
        rows={rows}
        selected={range}
        onSelect={(next) => { setRange(next); setPage(1) }}
      />

      {range && (
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span>
            Intervalo <span className="font-mono text-foreground">{formatClock(range.from, timeFormat === '12H')} – {formatClock(range.to, timeFormat === '12H')}</span> · {visible.length} {visible.length === 1 ? 'evento' : 'eventos'}
          </span>
          <button
            type="button"
            onClick={() => { setRange(null); setPage(1) }}
            className="ml-auto rounded-md px-2 py-0.5 hover:bg-secondary/50 hover:text-foreground"
          >
            Quitar
          </button>
        </div>
      )}

      {kinds.length > 1 && (
        <div className="flex flex-wrap gap-2">
          {(['todos', ...kinds] as const).map((value) => (
            <button
              key={value}
              type="button"
              onClick={() => { setFilter(value); setPage(1) }}
              className={chip(filter === value)}
            >
              {value === 'todos' ? 'Todos' : KIND_LABELS[value]}
            </button>
          ))}
        </div>
      )}

      <div className="glass-card overflow-x-auto">
        {visible.length === 0 ? (
          <p className="p-8 text-center text-sm text-muted-foreground">No hay eventos de este tipo.</p>
        ) : (
          <table className="data-table">
            <thead>
              <tr>
                <th>Fecha</th>
                <th>Tipo</th>
                <th>Evento</th>
                <th>Detalle</th>
                <th>Usuario</th>
              </tr>
            </thead>
            <tbody>
              {pageRows.map((row) => (
                <tr
                  key={row.key}
                  onClick={row.onClick}
                  className={row.onClick ? 'cursor-pointer transition-colors hover:bg-secondary/40' : 'transition-colors hover:bg-secondary/30'}
                >
                  <td className="whitespace-nowrap font-mono text-xs text-muted-foreground">
                    {row.at ? formatDateTime(row.at, dateFormat, timeFormat) : (row.dateLabel ?? '—')}
                  </td>
                  <td>
                    <span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${KIND_CLASSES[row.kind]}`}>
                      {KIND_LABELS[row.kind]}
                    </span>
                  </td>
                  <td>
                    <div className="flex flex-wrap items-center gap-2">
                      {row.subject && <span className="font-mono text-sm font-semibold text-foreground">{row.subject}</span>}
                      <span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${row.event.className}`}>
                        {row.event.label}
                      </span>
                    </div>
                  </td>
                  <td className="min-w-[14rem] max-w-md">
                    <DetailCell lines={row.details} />
                  </td>
                  <td className="text-xs text-muted-foreground">{row.by}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <PaginationBar page={currentPage} pageSize={PAGE_SIZE} total={visible.length} noun="eventos" onPageChange={setPage} />
    </div>
  )
}
