/**
 * Resultado de la validación fila por fila, con edición y exclusión.
 */
import { Dispatch, SetStateAction } from 'react'
import { Loader2, CheckCircle, Download, Pencil } from 'lucide-react'
import type { FieldDef, ValidationRow, ValidationResult } from './types'
import { MAX_ROWS_SHOWN, FIELDS } from './importUtils'
// Agrupa dos <tr> hermanas (fila + editor) sin añadir nodos al DOM
export function FragmentRow({ children }: { children: React.ReactNode }) {
  return <>{children}</>
}

interface ImportValidationSectionProps {
  allValidIncluded: boolean
  downloadErrors: () => void
  duplicates: number
  editingRow: number | null
  errorRows: ValidationRow[]
  excluded: Set<number>
  filter: 'all' | 'errors'
  importIndexes: number[]
  importing: boolean
  missingRequired: FieldDef[]
  onDuplicate: 'skip' | 'update'
  otherErrors: number
  payloadRows: Record<string, string | undefined>[]
  progress: { processed: number; total: number } | null
  rowsResult: ValidationRow[]
  selectedRouterId: string
  setEditingRow: Dispatch<SetStateAction<number | null>>
  setExcluded: Dispatch<SetStateAction<Set<number>>>
  setFilter: Dispatch<SetStateAction<'all' | 'errors'>>
  setOverride: (rowIndex: number, key: string, value: string) => void
  toggleExcluded: (i: number) => void
  updates: number
  validIndexes: number[]
  validating: boolean
  validation: ValidationResult | null
  visibleRows: ValidationRow[]
}

export function ImportValidationSection({ allValidIncluded, downloadErrors, duplicates, editingRow, errorRows, excluded, filter, importIndexes, importing, missingRequired, onDuplicate, otherErrors, payloadRows, progress, rowsResult, selectedRouterId, setEditingRow, setExcluded, setFilter, setOverride, toggleExcluded, updates, validIndexes, validating, validation, visibleRows }: ImportValidationSectionProps) {
  return (
    <>
      {/* Resultado de la validación */}
      {!selectedRouterId ? (
        <p className="text-xs text-muted-foreground text-center py-6">Selecciona el router de destino para verificar los datos.</p>
      ) : missingRequired.length > 0 ? (
        <p className="text-xs text-muted-foreground text-center py-6">Asocia las columnas obligatorias para verificar los datos.</p>
      ) : !validation ? (
        <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
          <Loader2 className="w-4 h-4 animate-spin" /> Verificando datos…
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <div className="grid grid-cols-3 gap-3 flex-1 min-w-[300px]">
              <div className="p-3 bg-emerald-500/5 border border-emerald-500/20 rounded-xl text-center">
                <span className="block text-xl font-bold text-emerald-400 font-mono">{validation.valid_rows}</span>
                <span className="text-[11px] text-muted-foreground">Listos para importar</span>
              </div>
              <div className={`p-3 border rounded-xl text-center ${(onDuplicate === 'update' ? updates : duplicates) > 0 ? 'bg-amber-500/5 border-amber-500/20' : 'bg-secondary/20 border-border/30'}`}>
                <span className={`block text-xl font-bold font-mono ${(onDuplicate === 'update' ? updates : duplicates) > 0 ? 'text-amber-400' : 'text-muted-foreground'}`}>
                  {onDuplicate === 'update' ? updates : duplicates}
                </span>
                <span className="text-[11px] text-muted-foreground">{onDuplicate === 'update' ? 'Existentes (se actualizan)' : 'Ya existen (se omiten)'}</span>
              </div>
              <div className={`p-3 border rounded-xl text-center ${otherErrors > 0 ? 'bg-red-500/5 border-red-500/20' : 'bg-secondary/20 border-border/30'}`}>
                <span className={`block text-xl font-bold font-mono ${otherErrors > 0 ? 'text-red-400' : 'text-muted-foreground'}`}>{otherErrors}</span>
                <span className="text-[11px] text-muted-foreground">Con errores</span>
              </div>
            </div>
            {validating && <Loader2 className="w-4 h-4 animate-spin text-brand-400" aria-label="Verificando" />}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex gap-1.5">
              {([['all', `Todas (${rowsResult.length})`], ['errors', `Con errores (${errorRows.length})`]] as const).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setFilter(key)}
                  className={`px-3 py-1.5 rounded-lg border font-semibold cursor-pointer ${filter === key ? 'bg-brand-500/20 border-brand-500/50 text-brand-300' : 'bg-secondary/30 border-border/40 text-muted-foreground'}`}
                >
                  {label}
                </button>
              ))}
            </div>
            {errorRows.length > 0 && (
              <button type="button" onClick={downloadErrors} className="btn-secondary px-3 py-1.5 text-xs flex items-center gap-1 cursor-pointer">
                <Download className="w-3 h-3" /> Descargar filas con error
              </button>
            )}
          </div>

          <div className="border border-border/60 rounded-xl overflow-hidden">
            <div className="max-h-[34vh] overflow-y-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-secondary border-b border-border/60 text-muted-foreground uppercase font-bold text-[10px] sticky top-0 z-10">
                  <tr>
                    <th className="p-3 w-14">Fila</th>
                    <th className="p-3 w-48">Cliente</th>
                    <th className="p-3 w-32">Cédula</th>
                    <th className="p-3">Estado</th>
                    <th className="p-3 w-24 text-center">
                      <input
                        type="checkbox"
                        title="Incluir / excluir todos los válidos"
                        checked={allValidIncluded}
                        ref={el => { if (el) el.indeterminate = importIndexes.length > 0 && !allValidIncluded }}
                        onChange={() => setExcluded(allValidIncluded ? new Set(validIndexes) : new Set())}
                        className="w-3.5 h-3.5 rounded cursor-pointer accent-brand-500"
                      />
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/30">
                  {visibleRows.length === 0 && (
                    <tr><td colSpan={5} className="p-6 text-center text-muted-foreground">No hay filas para mostrar.</td></tr>
                  )}
                  {visibleRows.slice(0, MAX_ROWS_SHOWN).map((row: any) => {
                    const isEditing = editingRow === row.index
                    return (
                      <FragmentRow key={row.index}>
                        <tr className={row.valid ? (excluded.has(row.index) ? 'opacity-40' : 'hover:bg-emerald-500/5') : 'bg-red-500/5 hover:bg-red-500/10'}>
                          <td className="p-3 text-muted-foreground font-mono">{row.index + 1}</td>
                          <td className="p-3 font-semibold text-foreground">{row.data.nombre || '—'}</td>
                          <td className="p-3 font-mono text-muted-foreground">{row.data.cedula || '—'}</td>
                          <td className="p-3">
                            {row.valid ? (
                              <span className="text-emerald-400 font-semibold flex items-center gap-1">
                                <CheckCircle className="w-3.5 h-3.5" /> Listo
                                {row.warnings?.length > 0 && <span className="text-amber-400 font-normal ml-2">· {row.warnings[0]}</span>}
                              </span>
                            ) : (
                              <div className="text-red-400 space-y-0.5">
                                {row.errors.map((err: string, i: number) => (
                                  <p key={i} className="flex items-start gap-1"><span>•</span><span>{err}</span></p>
                                ))}
                              </div>
                            )}
                          </td>
                          <td className="p-3 text-center">
                            {row.valid ? (
                              <input
                                type="checkbox"
                                title="Incluir en la importación"
                                checked={!excluded.has(row.index)}
                                onChange={() => toggleExcluded(row.index)}
                                className="w-3.5 h-3.5 rounded cursor-pointer accent-brand-500"
                              />
                            ) : (
                              <button
                                type="button"
                                onClick={() => setEditingRow(isEditing ? null : row.index)}
                                className="inline-flex items-center gap-1 text-brand-400 hover:underline cursor-pointer"
                              >
                                <Pencil className="w-3 h-3" /> {isEditing ? 'Cerrar' : 'Corregir'}
                              </button>
                            )}
                          </td>
                        </tr>
                        {isEditing && (
                          <tr className="bg-secondary/30">
                            <td colSpan={5} className="p-3">
                              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                                {FIELDS.filter(f => f.editable).map(f => (
                                  <div key={f.key} className="flex flex-col gap-1">
                                    <label className="text-[11px] font-semibold text-foreground">{f.label}</label>
                                    <input
                                                                                    value={payloadRows[row.index]?.[f.key] ?? ''}
                                      onChange={e => setOverride(row.index, f.key, e.target.value)}
                                      className="input-field text-xs"
                                    />
                                  </div>
                                ))}
                              </div>
                              <p className="text-[11px] text-muted-foreground mt-2">Los cambios se verifican automáticamente. No modifican tu archivo original.</p>
                            </td>
                          </tr>
                        )}
                      </FragmentRow>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>
          {visibleRows.length > MAX_ROWS_SHOWN && (
            <p className="text-[11px] text-muted-foreground text-center">
              Mostrando {MAX_ROWS_SHOWN} de {visibleRows.length} filas. Usa «Con errores» o descarga las filas con error para ver el resto.
            </p>
          )}
        </>
      )}

      {importing && progress && (
        <div className="space-y-1.5">
          <div className="flex justify-between text-xs text-muted-foreground">
            <span>Importando en segundo plano… puedes cerrar esta ventana; el avance queda en «Actividad».</span>
            <span className="font-mono">{progress.processed} / {progress.total}</span>
          </div>
          <div className="h-2 rounded-full bg-secondary/50 overflow-hidden">
            <div
              className="h-full bg-emerald-500 transition-all duration-500"
              style={{ width: `${progress.total ? Math.round((progress.processed / progress.total) * 100) : 0}%` }}
            />
          </div>
        </div>
      )}
    </>
  )
}
