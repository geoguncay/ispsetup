/**
 * Opciones de duplicados y mapeo de columnas.
 */
import { Dispatch, SetStateAction } from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react'
import type { FieldDef } from './types'
import { FIELDS } from './importUtils'
interface ImportOptionsSectionProps {
  columnMapping: Record<string, string>
  csvHeaders: string[]
  missingRequired: FieldDef[]
  onDuplicate: 'skip' | 'update'
  setColumnMapping: Dispatch<SetStateAction<Record<string, string>>>
  setOnDuplicate: Dispatch<SetStateAction<'skip' | 'update'>>
  setShowMapping: Dispatch<SetStateAction<boolean>>
  showMapping: boolean
}

export function ImportOptionsSection({ columnMapping, csvHeaders, missingRequired, onDuplicate, setColumnMapping, setOnDuplicate, setShowMapping, showMapping }: ImportOptionsSectionProps) {
  return (
    <>
      {/* Clientes que ya existen */}
      <div className="flex flex-wrap items-center gap-3 text-xs">
        <span className="font-bold text-foreground">Si la cédula ya existe:</span>
        {([['skip', 'Omitir al cliente'], ['update', 'Actualizar sus datos de contacto']] as const).map(([value, label]) => (
          <label key={value} className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg border cursor-pointer select-none ${onDuplicate === value ? 'bg-brand-500/20 border-brand-500/50 text-brand-300' : 'bg-secondary/30 border-border/40 text-muted-foreground'}`}>
            <input type="radio" name="on-duplicate" checked={onDuplicate === value} onChange={() => setOnDuplicate(value)} className="accent-brand-500" />
            {label}
          </label>
        ))}
        {onDuplicate === 'update' && (
          <span className="text-[11px] text-muted-foreground">Actualiza nombres, teléfono, dirección y correo (solo los que vengan con valor). No cambia plan, IP ni PPPoE.</span>
        )}
      </div>

      {/* Columnas */}
      <div className={`rounded-xl border ${missingRequired.length > 0 ? 'border-amber-500/40 bg-amber-500/5' : 'border-border/60 bg-secondary/20'}`}>
        <button
          type="button"
          onClick={() => setShowMapping(v => !v)}
          className="w-full flex items-center justify-between p-3 text-xs cursor-pointer"
        >
          <span className="font-semibold text-foreground text-left">
            {missingRequired.length > 0
              ? `Necesito tu ayuda: falta asociar ${missingRequired.map(f => f.label).join(', ')}`
              : `Columnas reconocidas: ${FIELDS.filter(f => columnMapping[f.key]).length} de ${csvHeaders.length}`}
          </span>
          <span className="flex items-center gap-1 text-brand-400 shrink-0 ml-3">
            {showMapping ? 'Ocultar' : 'Ajustar columnas'}
            {showMapping ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </span>
        </button>
        {showMapping && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 p-3 pt-0">
            {FIELDS.map(field => (
              <div key={field.key} className="flex flex-col gap-1">
                <label className="text-[11px] font-semibold text-foreground">
                  {field.label}{field.required && <span className="text-red-500"> *</span>}
                </label>
                <select
                  value={columnMapping[field.key] || ''}
                  onChange={e => setColumnMapping(m => {
                    const n = { ...m }
                    if (e.target.value) n[field.key] = e.target.value; else delete n[field.key]
                    return n
                  })}
                  className={`input-field cursor-pointer text-xs ${field.required && !columnMapping[field.key] ? 'border-amber-500/60' : ''}`}
                >
                  <option value="">{field.required ? '-- Seleccionar columna --' : '-- Ignorar --'}</option>
                  {csvHeaders.map(h => <option key={h} value={h}>{h}</option>)}
                </select>
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  )
}
