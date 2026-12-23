/**
 * Cabecera del catálogo: título y botón de nuevo plan.
 */
import { Zap, PlusCircle } from 'lucide-react'
import { Plan } from '../planModel'
interface PlansHeaderSectionProps {
  isAdmin: boolean
  openDialog: (plan: Plan | null) => void
}

export function PlansHeaderSection({ isAdmin, openDialog }: PlansHeaderSectionProps) {
  return (
    <>
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <h1 className="sm:text-2xl font-bold text-foreground flex items-center gap-2">
          <Zap className="w-6 h-6 text-cyan-400 animate-pulse" />
          Planes de Internet
        </h1>
        {isAdmin && (
          <button
            onClick={() => openDialog(null)}
            className="w-full sm:w-auto bg-primary hover:bg-primary-hover text-primary-foreground font-semibold px-4 py-2.5 rounded-lg flex items-center justify-center gap-2 transition-all shadow-lg shadow-primary/20 cursor-pointer"
          >
            <PlusCircle className="w-4 h-4" />
            Agregar plan
          </button>
        )}
      </div>
    </>
  )
}
