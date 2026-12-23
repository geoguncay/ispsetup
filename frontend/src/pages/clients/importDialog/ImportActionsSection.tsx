/**
 * Acciones del paso de revisión: volver e importar.
 */
import { Loader2, CheckCircle } from 'lucide-react'
interface ImportActionsSectionProps {
  handleImport: () => void
  importIndexes: number[]
  importing: boolean
  onClose: () => void
  validating: boolean
}

export function ImportActionsSection({ handleImport, importIndexes, importing, onClose, validating }: ImportActionsSectionProps) {
  return (
    <>
      <div className="flex items-center justify-between gap-3 pt-4 border-t border-border">
        <button onClick={onClose} className="btn-secondary px-4 py-2">{importing ? 'Cerrar (sigue en segundo plano)' : 'Cancelar'}</button>
        <button
          onClick={handleImport}
          disabled={importing || validating || importIndexes.length === 0}
          className="btn-primary bg-emerald-600 hover:bg-emerald-700 px-6 py-2 flex items-center gap-1.5 disabled:opacity-50"
        >
          {importing
            ? <><Loader2 className="w-4 h-4 animate-spin" /> Importando…</>
            : <>Importar {importIndexes.length} cliente{importIndexes.length === 1 ? '' : 's'} <CheckCircle className="w-4 h-4" /></>}
        </button>
      </div>
    </>
  )
}
