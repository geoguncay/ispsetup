/**
 * Encabezado de reporte con título, descripción y acciones.
 */
import { Receipt, Calendar, ArrowLeft } from 'lucide-react'
// ── Encabezado de reporte ────────────────────────────────────────────────────
export function ReportHeader({
  title,
  description,
  icon: Icon,
  periodLabel,
  actions,
}: {
  title: string
  description: string
  icon: typeof Receipt
  periodLabel?: string
  actions?: React.ReactNode
}) {
  return (
    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
      <div>
        {/* Botón de retroceso a la página principal de los reportes */}
        <button
          type="button"
          onClick={() => window.history.back()}
          aria-label="Volver a Reportes"
          title="Volver a Reportes"
          className="btn-secondary text-xs py-1.5 my-3 hover:text-brand-400 transition-colors"
        >
          <ArrowLeft className="w-4 h-4 text-brand-400" />
          Reportes
        </button>
        <h1 className="text-xl font-bold text-foreground flex items-center gap-2">
          <Icon className="w-5 h-5 text-brand-400" /> {title}
        </h1>
        {description && <p className="text-muted-foreground text-xs mt-1">{description}</p>}
        {periodLabel && (
          <div className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground bg-secondary/30 border border-border/50 rounded-md px-2 py-0.5 mt-1.5">
            <Calendar className="w-3 h-3 text-brand-400" />
            <span>{periodLabel}</span>
          </div>
        )}
      </div>
      {actions && <div className="flex items-center gap-2 self-start sm:self-center">{actions}</div>}
    </div>
  )
}
