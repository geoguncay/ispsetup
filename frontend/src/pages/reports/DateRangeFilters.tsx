/**
 * Atajos de fechas y selector de rango para los reportes.
 */
import { RotateCcw } from 'lucide-react'
// ── Presets y selector de rango de fechas ────────────────────────────────────
import { DATE_PRESETS } from './datePresets'

export function DateRangeFilters({
  dateFrom,
  dateTo,
  onFrom,
  onTo,
  presets = ['7d', '30d', 'this_month', 'last_month', '3m', 'this_year'],
}: {
  dateFrom: string
  dateTo: string
  onFrom: (v: string) => void
  onTo: (v: string) => void
  presets?: string[]
}) {
  const invalidRange = Boolean(dateFrom && dateTo && dateFrom > dateTo)
  const visiblePresets = DATE_PRESETS.filter((p) => presets.includes(p.id))

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-end gap-2">
        <div className="flex flex-col gap-1">
          <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Desde</label>
          <input
            type="date"
            value={dateFrom}
            max={dateTo || undefined}
            onChange={(e) => onFrom(e.target.value)}
            className="input-field !py-1.5 text-xs"
          />
        </div>
        <div className="flex flex-col gap-1">
          <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Hasta</label>
          <input
            type="date"
            value={dateTo}
            min={dateFrom || undefined}
            onChange={(e) => onTo(e.target.value)}
            className="input-field !py-1.5 text-xs"
          />
        </div>
        {(dateFrom || dateTo) && (
          <button
            type="button"
            onClick={() => { onFrom(''); onTo('') }}
            className="btn-secondary !py-1.5 !px-2.5 text-xs"
            title="Restablecer rango por defecto"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {visiblePresets.length > 0 && (
        <div className="flex flex-wrap items-center gap-1">
          {visiblePresets.map((preset) => {
            const [pFrom, pTo] = preset.range()
            const active = dateFrom === pFrom && dateTo === pTo
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => { onFrom(pFrom); onTo(pTo) }}
                className={`px-2 py-0.5 rounded-md text-[11px] font-medium border transition-colors ${
                  active
                    ? 'bg-brand-500/20 text-brand-300 border-brand-500/40'
                    : 'bg-secondary/20 text-muted-foreground border-border/50 hover:text-foreground hover:bg-secondary/40'
                }`}
              >
                {preset.label}
              </button>
            )
          })}
        </div>
      )}

      {invalidRange && (
        <p className="text-xs text-red-400">La fecha «Desde» no puede ser posterior a «Hasta».</p>
      )}
    </div>
  )
}
