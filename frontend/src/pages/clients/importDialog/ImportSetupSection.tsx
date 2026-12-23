/**
 * Sección de archivo, router de destino y ubicación de los clientes.
 */
import { Dispatch, SetStateAction } from 'react'
import { FileSpreadsheet, MapPin } from 'lucide-react'
import type { RouterOption } from './types'
interface ImportSetupSectionProps {
  assignCoordinates: boolean
  csvRows: Record<string, string>[]
  dbMikroTiks: RouterOption[]
  defaultMedium: '' | 'radio' | 'fiber'
  fileName: string
  fixedRouterId: string | undefined
  importing: boolean
  routerHasCoords: boolean
  selectedRouter: RouterOption | null
  selectedRouterId: string
  setAssignCoordinates: Dispatch<SetStateAction<boolean>>
  setDefaultMedium: Dispatch<SetStateAction<'' | 'radio' | 'fiber'>>
  setSelectedRouterId: Dispatch<SetStateAction<string>>
  setStep: Dispatch<SetStateAction<1 | 2 | 3>>
  unspecifiedMediumCount: number
}

export function ImportSetupSection({ assignCoordinates, csvRows, dbMikroTiks, defaultMedium, fileName, fixedRouterId, importing, routerHasCoords, selectedRouter, selectedRouterId, setAssignCoordinates, setDefaultMedium, setSelectedRouterId, setStep, unspecifiedMediumCount }: ImportSetupSectionProps) {
  return (
    <>
      {/* Archivo */}
      <div className="flex items-center justify-between p-3 bg-secondary/20 border border-border/60 rounded-xl text-xs">
        <span className="flex items-center gap-2 text-foreground font-semibold min-w-0">
          <FileSpreadsheet className="w-4 h-4 text-brand-400 shrink-0" />
          <span className="truncate">{fileName}</span>
          <span className="text-muted-foreground font-normal shrink-0">· {csvRows.length} filas</span>
        </span>
        <button onClick={() => setStep(1)} disabled={importing} className="text-brand-400 hover:underline cursor-pointer shrink-0 ml-3 disabled:opacity-40">
          Cambiar archivo
        </button>
      </div>

      {/* Router + ubicación */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="space-y-1.5">
          <label className="text-xs font-bold text-foreground">
            Router de destino <span className="text-red-500">*</span>
          </label>
          <select value={selectedRouterId} onChange={e => setSelectedRouterId(e.target.value)} disabled={!!fixedRouterId} className="input-field cursor-pointer text-sm disabled:opacity-70 disabled:cursor-not-allowed">
            <option value="">-- Seleccionar router --</option>
            {dbMikroTiks.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
        </div>
        <div className="space-y-1.5">
          <label className="text-xs font-bold text-foreground">Medio de los clientes sin medio en el archivo</label>
          <select value={defaultMedium} onChange={e => setDefaultMedium(e.target.value as '' | 'radio' | 'fiber')} className="input-field cursor-pointer text-sm">
            <option value="">Sin especificar</option>
            <option value="radio">Radio</option>
            <option value="fiber">Fibra</option>
          </select>
          {unspecifiedMediumCount > 0 && (
            <p className="text-[11px] text-amber-400">{unspecifiedMediumCount} cliente(s) quedarán con medio «sin especificar».</p>
          )}
        </div>
        <label className={`flex items-start gap-2.5 p-3 rounded-lg border text-xs select-none ${routerHasCoords ? 'cursor-pointer bg-secondary/30 border-border/40' : 'opacity-50 cursor-not-allowed bg-secondary/10 border-border/20'}`}>
          <input
            type="checkbox"
            disabled={!routerHasCoords}
            checked={assignCoordinates && routerHasCoords}
            onChange={() => setAssignCoordinates(v => !v)}
            className="mt-0.5 w-3.5 h-3.5 accent-brand-500"
          />
          <span>
            <span className="font-semibold text-foreground flex items-center gap-1"><MapPin className="w-3.5 h-3.5 text-brand-400" /> Ubicación aleatoria cerca del router</span>
            <span className="text-muted-foreground block mt-0.5 leading-snug">
              {!selectedRouter ? 'Selecciona un router.' : routerHasCoords
                ? 'Asigna una ubicación dentro de 1 km del router, para no exponer la dirección exacta.'
                : 'Este router no tiene coordenadas configuradas.'}
            </span>
          </span>
        </label>
      </div>
    </>
  )
}
