/**
 * ResourceCombobox — campo de nombre con lista de recursos existentes del router.
 *
 * Al abrirlo muestra TODAS las opciones aunque el campo ya tenga un valor (un <datalist>
 * nativo filtraría por el texto actual y obligaría a borrarlo). Solo filtra cuando el
 * usuario escribe. Un nombre que no esté en la lista es válido: se creará al guardar.
 */
import { useId, useState } from 'react'
import type { UseFormRegisterReturn } from 'react-hook-form'
import { Check, ChevronDown } from 'lucide-react'

interface ResourceComboboxProps {
  label: string
  registration: UseFormRegisterReturn
  value: string | undefined
  options: string[]
  onSelect: (value: string) => void
  status?: { text: string; tone: 'ok' | 'warn' | 'new' } | null
  hint?: string
}

const TONE_CLASS = { ok: 'text-emerald-400', warn: 'text-amber-400', new: 'text-brand-400' } as const

export function ResourceCombobox({ label, registration, value, options, onSelect, status, hint }: ResourceComboboxProps) {
  const listId = useId()
  const [open, setOpen] = useState(false)
  // null = el usuario aún no escribió: se muestran todas las opciones.
  const [query, setQuery] = useState<string | null>(null)

  const needle = query?.trim().toLowerCase() ?? ''
  const visible = needle ? options.filter((option) => option.toLowerCase().includes(needle)) : options

  const close = () => {
    setOpen(false)
    setQuery(null)
  }

  return (
    <div className="relative">
      <label className="mb-1.5 block text-xs font-medium text-foreground">{label}</label>
      <div className="relative">
        <input
          {...registration}
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          autoComplete="off"
          placeholder="Seleccionar"
          className="input-field pr-9 font-mono"
          onFocus={() => setOpen(true)}
          onBlur={(event) => {
            registration.onBlur(event)
            close()
          }}
          onChange={(event) => {
            registration.onChange(event)
            setQuery(event.target.value)
            setOpen(true)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') close()
          }}
        />
        <button
          type="button"
          tabIndex={-1}
          aria-label={`Mostrar opciones de ${label}`}
          // mouseDown (no click) para que el campo no pierda el foco antes de alternar la lista.
          onMouseDown={(event) => {
            event.preventDefault()
            if (open) close()
            else setOpen(true)
          }}
          className="absolute inset-y-0 right-0 flex w-9 items-center justify-center text-muted-foreground hover:text-foreground"
        >
          <ChevronDown className={`h-4 w-4 transition-transform ${open ? 'rotate-180' : ''}`} />
        </button>
      </div>

      {open && (
        <ul
          id={listId}
          role="listbox"
          className="absolute z-20 mt-1 max-h-48 w-full overflow-y-auto rounded-lg border border-border bg-secondary py-1 shadow-xl"
        >
          {options.length === 0 && (
            <li className="px-3 py-2 text-xs text-muted-foreground">El router no tiene recursos para elegir. Escriba un nombre para crear uno.</li>
          )}
          {options.length > 0 && visible.length === 0 && (
            <li className="px-3 py-2 text-xs text-muted-foreground">Sin coincidencias: se creará «{query?.trim()}» al guardar.</li>
          )}
          {visible.map((option) => (
            <li
              key={option}
              role="option"
              aria-selected={option === value}
              // mouseDown evita el blur del campo, que cerraría la lista antes de seleccionar.
              onMouseDown={(event) => {
                event.preventDefault()
                onSelect(option)
                close()
              }}
              className={`flex cursor-pointer items-center justify-between px-3 py-1.5 text-sm hover:bg-border/40 ${option === value ? 'text-brand-400' : 'text-foreground'}`}
            >
              {option}
              {option === value && <Check className="h-3.5 w-3.5" />}
            </li>
          ))}
        </ul>
      )}

      {status ? (
        <p className={`mt-1 text-[11px] ${TONE_CLASS[status.tone]}`}>{status.text}</p>
      ) : hint ? (
        <p className="mt-1 text-[11px] text-muted-foreground">{hint}</p>
      ) : null}
    </div>
  )
}
