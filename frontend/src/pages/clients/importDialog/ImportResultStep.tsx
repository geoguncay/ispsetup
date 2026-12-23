/**
 * Paso 3 del asistente: resumen de la importación y descarga de los clientes fallidos.
 */
import { AlertTriangle, CheckCircle, Download } from 'lucide-react'
import type { ImportResult } from './types'
interface ImportResultStepProps {
  importResult: ImportResult
  downloadFailures: () => void
  onClose: () => void
}

export function ImportResultStep({ importResult, downloadFailures, onClose }: ImportResultStepProps) {
  return (
    <div className="space-y-6 py-4 text-center flex flex-col items-center">
      <div className={`w-16 h-16 rounded-full flex items-center justify-center border ${importResult.failed_count > 0 || importResult.sync_pending_count > 0 ? 'bg-amber-500/10 text-amber-400 border-amber-500/20' : 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'}`}>
        <CheckCircle className="w-8 h-8" />
      </div>
      <div>
        <h4 className="text-xl font-bold text-foreground">Importación finalizada</h4>
        <p className="text-sm text-muted-foreground mt-1">Este es el resultado:</p>
      </div>
      <div className="grid gap-4 w-full max-w-xl grid-cols-2 sm:grid-cols-[repeat(auto-fit,minmax(110px,1fr))]">
        <div className="p-4 bg-emerald-500/5 border border-emerald-500/20 rounded-xl">
          <span className="block text-2xl font-bold text-emerald-400 font-mono">{importResult.imported_count}</span>
          <span className="text-xs text-muted-foreground">Importados</span>
        </div>
        {importResult.updated_count > 0 && (
          <div className="p-4 bg-brand-500/5 border border-brand-500/20 rounded-xl">
            <span className="block text-2xl font-bold text-brand-300 font-mono">{importResult.updated_count}</span>
            <span className="text-xs text-muted-foreground">Actualizados</span>
          </div>
        )}
        {importResult.sync_pending_count > 0 && (
          <div className="p-4 bg-amber-500/5 border border-amber-500/20 rounded-xl">
            <span className="block text-2xl font-bold text-amber-400 font-mono">{importResult.sync_pending_count}</span>
            <span className="text-xs text-muted-foreground">Sync pendiente</span>
          </div>
        )}
        <div className="p-4 bg-secondary/30 border border-border/40 rounded-xl">
          <span className="block text-2xl font-bold text-red-400 font-mono">{importResult.failed_count}</span>
          <span className="text-xs text-muted-foreground">Fallidos</span>
        </div>
      </div>

      {importResult.sync_pending_count > 0 && (
        <div className="w-full flex items-start gap-3 p-4 bg-amber-500/5 border border-amber-500/20 rounded-xl text-left">
          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <div className="text-xs text-amber-300">
            <span className="font-semibold block mb-0.5">
              {importResult.sync_pending_count} cliente{importResult.sync_pending_count > 1 ? 's fueron guardados' : ' fue guardado'} pero la sincronización con el router quedó pendiente.
            </span>
            Se ejecutará automáticamente cuando el router restablezca la conexión, o manualmente desde la página del router → <span className="font-semibold">Sync Pendiente</span>.
          </div>
        </div>
      )}

      {importResult.failed_count > 0 && (
        <div className="w-full text-left space-y-2">
          <div className="flex items-center justify-between">
            <p className="text-xs font-bold text-foreground">Clientes que no se pudieron importar</p>
            <button type="button" onClick={downloadFailures} className="btn-secondary px-3 py-1.5 text-xs flex items-center gap-1 cursor-pointer">
              <Download className="w-3 h-3" /> Descargar
            </button>
          </div>
          <div className="border border-border/60 rounded-xl max-h-48 overflow-y-auto">
            <table className="w-full text-xs">
              <tbody className="divide-y divide-border/30">
                {importResult.failures.map((f, i) => (
                  <tr key={i}>
                    <td className="p-2.5 font-semibold text-foreground">{f.name || '—'}</td>
                    <td className="p-2.5 font-mono text-muted-foreground">{f.cedula || '—'}</td>
                    <td className="p-2.5 text-red-400">{f.error}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <button onClick={onClose} className="btn-primary px-8 py-2">Cerrar</button>
    </div>
  )
}
