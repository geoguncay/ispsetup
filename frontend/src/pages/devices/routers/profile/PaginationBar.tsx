interface PaginationBarProps {
  page: number
  pageSize: number
  total: number
  noun: string
  onPageChange: (page: number) => void
}

/** Controles Anterior / Siguiente con el rango visible. No se muestra si todo cabe en una página. */
export function PaginationBar({ page, pageSize, total, noun, onPageChange }: PaginationBarProps) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize))
  if (totalPages <= 1) return null
  const from = (page - 1) * pageSize + 1
  const to = Math.min(page * pageSize, total)

  return (
    <div className="flex items-center justify-between p-1">
      <span className="text-xs text-muted-foreground">
        Mostrando {from}–{to} de {total} {noun}
      </span>
      <div className="flex items-center gap-2">
        <button type="button" onClick={() => onPageChange(Math.max(page - 1, 1))} disabled={page === 1} className="btn-secondary py-1.5 px-3 text-xs">
          Anterior
        </button>
        <span className="text-xs text-foreground font-medium font-mono px-2">Página {page} de {totalPages}</span>
        <button type="button" onClick={() => onPageChange(Math.min(page + 1, totalPages))} disabled={page === totalPages} className="btn-secondary py-1.5 px-3 text-xs">
          Siguiente
        </button>
      </div>
    </div>
  )
}
