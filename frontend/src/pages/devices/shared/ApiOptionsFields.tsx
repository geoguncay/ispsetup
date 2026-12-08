import { Clock } from 'lucide-react'
import type { ApiOptions } from './apiOptions'

interface ApiOptionsFieldsProps {
  values: ApiOptions
  onChange: (patch: Partial<ApiOptions>) => void
}

/** Opciones de la API MikroTik propias de cada equipo (dentro de "Credenciales API"). */
export function ApiOptionsFields({ values, onChange }: ApiOptionsFieldsProps) {
  const attempts = Number(values.api_attempts) || 1
  const timeout = Number(values.api_timeout) || 1
  const worstCase = attempts * timeout + Math.max(0, attempts - 1)

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <NumberField
          id="api-timeout"
          label="Timeout (seg)"
          min={1}
          max={120}
          value={values.api_timeout}
          onChange={(api_timeout) => onChange({ api_timeout })}
        />
        <NumberField
          id="api-attempts"
          label="Attempts (intentos)"
          min={1}
          max={10}
          value={values.api_attempts}
          onChange={(api_attempts) => onChange({ api_attempts })}
        />
        <Toggle
          label="SSL"
          help="Conexión cifrada TLS con la API (puerto 8729)."
          checked={values.api_ssl}
          onChange={(api_ssl) => onChange({ api_ssl })}
        />
        <Toggle
          label="Debug"
          help="Muestra la pestaña Logs ROS en el perfil de este equipo."
          checked={values.api_debug}
          onChange={(api_debug) => onChange({ api_debug })}
        />
      </div>
      <p className="flex items-start gap-2 text-xs text-muted-foreground">
        <Clock className="w-3.5 h-3.5 shrink-0 mt-0.5" />
        <span>
          Sin respuesta, una conexión puede tardar hasta <strong className="text-foreground">{worstCase} seg</strong>.
          Los sondeos automáticos pueden desistir antes.
        </span>
      </p>
    </div>
  )
}

function NumberField({ id, label, min, max, value, onChange }: {
  id: string
  label: string
  min: number
  max: number
  value: number
  onChange: (value: number) => void
}) {
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium text-foreground mb-1.5">{label}</label>
      <input
        id={id}
        type="number"
        min={min}
        max={max}
        value={value}
        onChange={(e) => onChange(Math.min(max, Math.max(min, parseInt(e.target.value) || min)))}
        className="input-field font-mono"
      />
    </div>
  )
}

function Toggle({ label, help, checked, onChange }: {
  label: string
  help: string
  checked: boolean
  onChange: (checked: boolean) => void
}) {
  return (
    <label className="flex items-start gap-3 py-3 px-4 rounded-xl bg-secondary/20 border border-border/50 cursor-pointer">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-1 h-4 w-4 accent-brand-500"
      />
      <span>
        <span className="text-sm font-medium text-foreground block">{label}</span>
        <span className="text-xs text-muted-foreground">{help}</span>
      </span>
    </label>
  )
}
