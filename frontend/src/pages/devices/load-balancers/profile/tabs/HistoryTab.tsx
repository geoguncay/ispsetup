import { useState } from 'react'
import { ClipboardList } from 'lucide-react'
import { formatDateTime } from '@/lib/utils'
import { useDateFormat, useTimeFormat } from '@/hooks/useDateFormat'
import { PaginationBar } from '@/pages/devices/shared/PaginationBar'
import type { ScriptRun } from '../types'
import { KIND_CLASSES, KIND_LABELS, useHistoryRows, type HistoryKind } from '../historyRows'

interface HistoryTabProps {
  loadBalancerId: string | undefined
  pollingPaused: boolean
  onSelectRun: (run: ScriptRun) => void
}

const PAGE_SIZE = 10

/** Historial del balanceador: conexión del equipo, eventos de puertos y ejecuciones de scripts en una sola línea de tiempo. */
export function HistoryTab({ loadBalancerId: id, pollingPaused, onSelectRun }: HistoryTabProps) {
  const dateFormat = useDateFormat()
  const timeFormat = useTimeFormat()
  const [filter, setFilter] = useState<HistoryKind | 'todos'>('todos')
  const [page, setPage] = useState(1)

  const rows = useHistoryRows(id, pollingPaused)

  const visible = filter === 'todos' ? rows : rows.filter((row) => row.kind === filter)
  const lastPage = Math.max(1, Math.ceil(visible.length / PAGE_SIZE))
  const currentPage = Math.min(page, lastPage)
  const pageRows = visible.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE)

  const filters: Array<[HistoryKind | 'todos', string]> = [
    ['todos', 'Todos'], ['conexion', 'Conexión'], ['puerto', 'Puertos'], ['script', 'Scripts'],
  ]

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {filters.map(([value, label]) => (
          <button
            key={value}
            type="button"
            onClick={() => { setFilter(value); setPage(1) }}
            className={filter === value ? 'btn-primary text-xs py-1.5 px-3' : 'btn-secondary text-xs py-1.5 px-3'}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="glass-card overflow-x-auto">
        {visible.length === 0 ? (
          <div className="p-8 text-center text-muted-foreground">
            <ClipboardList className="w-10 h-10 mx-auto mb-2 text-muted-foreground/60" />
            Aún no hay eventos registrados para este balanceador.
          </div>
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
                  onClick={row.run ? () => onSelectRun(row.run!) : undefined}
                  className={row.run ? 'cursor-pointer hover:bg-secondary/40 transition-colors' : undefined}
                >
                  <td className="text-xs font-mono text-muted-foreground whitespace-nowrap">{formatDateTime(row.at, dateFormat, timeFormat)}</td>
                  <td>
                    <span className={`text-[10px] uppercase font-bold px-2 py-0.5 rounded-full whitespace-nowrap ${KIND_CLASSES[row.kind]}`}>
                      {KIND_LABELS[row.kind]}
                    </span>
                  </td>
                  <td>
                    <div className="flex flex-wrap items-center gap-2">
                      {row.subject && <span className="font-mono text-sm font-semibold text-foreground">{row.subject}</span>}
                      <span className={`text-[10px] uppercase font-bold px-2 py-0.5 rounded-full whitespace-nowrap ${row.event.className}`}>
                        {row.event.label}
                      </span>
                    </div>
                  </td>
                  <td>
                    {row.details.length > 0 ? (
                      <ul className="space-y-0.5 text-xs text-muted-foreground">
                        {row.details.map((line) => <li key={line}>{line}</li>)}
                      </ul>
                    ) : <span className="text-xs text-muted-foreground">—</span>}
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
