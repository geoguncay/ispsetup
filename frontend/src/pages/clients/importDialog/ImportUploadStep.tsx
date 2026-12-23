/**
 * Paso 1 del asistente: subir el archivo CSV o Excel y descargar la plantilla.
 */
import { Loader2, Upload, Download } from 'lucide-react'
import { downloadTemplate } from './importUtils'
interface ImportUploadStepProps {
  uploading: boolean
  handleFileInput: (e: React.ChangeEvent<HTMLInputElement>) => void
}

export function ImportUploadStep({ uploading, handleFileInput }: ImportUploadStepProps) {
  return (
    <div className="space-y-6">
      <div className="relative flex flex-col items-center justify-center h-56 border-2 border-dashed border-border/80 rounded-xl hover:border-brand-500/50 transition-all bg-secondary/10 group cursor-pointer">
        <input type="file" accept=".csv,.xlsx,.txt" onChange={handleFileInput} disabled={uploading} className="absolute inset-0 opacity-0 cursor-pointer w-full h-full" />
        {uploading
          ? <Loader2 className="w-12 h-12 text-brand-400 animate-spin mb-3" />
          : <Upload className="w-12 h-12 text-muted-foreground group-hover:text-brand-400 transition-colors mb-3" />}
        <p className="text-sm font-semibold text-foreground">{uploading ? 'Leyendo archivo…' : 'Arrastra tu archivo aquí'}</p>
        <p className="text-xs text-muted-foreground mt-1">Excel (.xlsx) o CSV · o haz clic para seleccionar</p>
      </div>

      <div className="p-4 bg-secondary/20 border border-border/60 rounded-xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <Download className="w-4 h-4 text-brand-400 mt-0.5 shrink-0" />
          <div>
            <p className="text-sm font-semibold text-foreground">¿No tienes un archivo listo?</p>
            <p className="text-xs text-muted-foreground mt-0.5">
              Descarga la plantilla. Los nombres de las columnas se reconocen solos; si tu archivo usa otros, podrás asociarlos en el siguiente paso.
            </p>
          </div>
        </div>
        <button type="button" onClick={downloadTemplate} className="btn-secondary px-3 py-1.5 text-xs flex items-center gap-1 cursor-pointer shrink-0">
          <Download className="w-3 h-3" /> Descargar plantilla
        </button>
      </div>
    </div>
  )
}
