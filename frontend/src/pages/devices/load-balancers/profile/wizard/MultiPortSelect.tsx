import { useEffect, useRef, useState } from 'react'
import { ChevronDown, X } from 'lucide-react'

interface MultiPortSelectProps {
  label: string
  /** Puertos que se pueden elegir (incluye los ya seleccionados). */
  options: string[]
  selected: string[]
  onChange: (selected: string[]) => void
}

/** Un solo campo desplegable para elegir varios puertos; los elegidos se ven como etiquetas. */
export function MultiPortSelect({ label, options, selected, onChange }: MultiPortSelectProps) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    const closeOutside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', closeOutside)
    return () => document.removeEventListener('pointerdown', closeOutside)
  }, [open])

  const toggle = (name: string) =>
    onChange(
      selected.includes(name)
        ? selected.filter((n) => n !== name)
        : [...selected, name].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
    )

  return (
    <div
      ref={root}
      className="relative"
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !open) return
        e.stopPropagation()
        setOpen(false)
        trigger.current?.focus()
      }}
      // Al salir con el teclado se cierra la lista.
      onBlur={(e) => { if (e.relatedTarget && !root.current?.contains(e.relatedTarget as Node)) setOpen(false) }}
    >
      <span className="block text-sm font-medium text-foreground mb-1.5">{label}</span>
      <button
        ref={trigger}
        type="button"
        aria-expanded={open}
        aria-label={`${label}: ${selected.join(', ') || 'ninguno'}`}
        onClick={() => setOpen(!open)}
        className="input-field flex items-center justify-between gap-2 text-left"
      >
        <span className={selected.length ? 'text-foreground' : 'text-muted-foreground'}>
          {selected.length ? `${selected.length} ${selected.length === 1 ? 'puerto' : 'puertos'}` : 'Seleccionar puertos...'}
        </span>
        <ChevronDown className={`w-4 h-4 shrink-0 text-muted-foreground transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div role="group" aria-label={label} className="absolute z-20 mt-1 w-full max-h-56 overflow-y-auto rounded-lg border border-border bg-card p-1 shadow-xl">
          {options.length === 0 && <p className="px-2 py-1.5 text-xs text-muted-foreground">No quedan puertos libres.</p>}
          <div className="grid grid-cols-2">
            {options.map((name) => (
              <label key={name} className="flex items-center gap-2 rounded px-2 py-1.5 text-sm font-mono cursor-pointer hover:bg-secondary/60">
                <input type="checkbox" checked={selected.includes(name)} onChange={() => toggle(name)} />
                {name}
              </label>
            ))}
          </div>
        </div>
      )}

      {selected.length > 0 && (
        <ul className="mt-2 flex flex-wrap gap-1.5">
          {selected.map((name) => (
            <li key={name} className="flex items-center gap-1 rounded-md border border-brand-500/30 bg-brand-500/10 py-0.5 pl-2 pr-1 text-xs font-mono text-foreground">
              {name}
              <button type="button" title={`Quitar ${name}`} onClick={() => toggle(name)} className="rounded p-0.5 text-muted-foreground hover:text-destructive">
                <X className="w-3 h-3" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
