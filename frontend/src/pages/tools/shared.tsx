/** Piezas comunes de las páginas del menú Herramientas. */
import { useState, type ComponentType, type ReactNode } from 'react'
import { ArrowLeft, Check, Copy, Download } from 'lucide-react'

export function ToolHeader({ icon: Icon, title, description, actions }: {
  icon: ComponentType<{ className?: string }>
  title: string
  description: ReactNode
  actions?: ReactNode
}) {
  return (
    <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
      <div>
        {/* Botón de retroceso a la página principal de herramientas */}
        <button 
          type="button" 
          onClick={() => window.history.back()} aria-label="Volver a Herramientas" 
          title="Volver a Herramientas" 
          className="btn-secondary text-xs py-1.5 my-3 hover:text-cyan-400 transition-colors"
          >
          <ArrowLeft className="w-4 h-4 text-cyan-400" />
          Herramientas   
        </button>
        <h1 className="sm:text-2xl font-bold text-foreground flex items-center gap-2">
          <Icon className="w-6 h-6 text-cyan-400" />
          {title}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground max-w-3xl">{description}</p>
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  )
}

export function NumberField({ label, value, onChange, step = 'any', min, suffix, hint }: {
  label: ReactNode
  value: number
  onChange: (value: number) => void
  step?: number | 'any'
  min?: number
  suffix?: string
  hint?: ReactNode
}) {
  const [draft, setDraft] = useState<string | null>(null)
  return (
    <div>
      <label className="block text-xs font-medium text-foreground mb-1.5">{label}</label>
      <div className="relative">
        <input
          type="number"
          step={step}
          min={min}
          value={draft ?? (Number.isFinite(value) ? value : '')}
          onFocus={(e) => setDraft(e.target.value)}
          onBlur={() => setDraft(null)}
          onChange={(e) => {
            // Mientras se escribe se respeta el texto (p. ej. «-» o vacío) y solo se avisa con números válidos.
            setDraft(e.target.value)
            const n = e.target.value === '' ? NaN : Number(e.target.value)
            if (Number.isFinite(n)) onChange(n)
          }}
          className={`input-field font-mono text-sm ${suffix ? 'pr-12' : ''}`}
        />
        {suffix && (
          <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">{suffix}</span>
        )}
      </div>
      {hint && <p className="text-[10px] text-muted-foreground mt-1">{hint}</p>}
    </div>
  )
}

export function Stat({ label, value, hint, tone = 'default' }: {
  label: string
  value: ReactNode
  hint?: ReactNode
  tone?: 'default' | 'good' | 'warn' | 'bad' | 'accent'
}) {
  const color = {
    default: 'text-foreground',
    good: 'text-emerald-400',
    warn: 'text-amber-400',
    bad: 'text-red-400',
    accent: 'text-cyan-400',
  }[tone]
  return (
    <div className="glass-card p-3">
      <p className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</p>
      <p className={`mt-1 text-lg font-bold font-mono ${color}`}>{value}</p>
      {hint && <p className="text-[11px] text-muted-foreground mt-0.5">{hint}</p>}
    </div>
  )
}

/** Bloque de código con botones para copiar y descargar (p. ej. un script .rsc de RouterOS). */
export function CodeBlock({ code, filename, maxLines = 400 }: { code: string; filename: string; maxLines?: number }) {
  const [copied, setCopied] = useState(false)
  const lines = code.split('\n')
  const shown = lines.length > maxLines ? lines.slice(0, maxLines).join('\n') : code
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      /* sin permiso de portapapeles: queda el botón de descargar */
    }
  }
  const download = () => {
    const url = URL.createObjectURL(new Blob([code + '\n'], { type: 'text/plain' }))
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    a.click()
    URL.revokeObjectURL(url)
  }
  return (
    <div className="rounded-lg border border-border/60 bg-black/30">
      <div className="flex items-center justify-between gap-2 border-b border-border/60 px-3 py-1.5">
        <span className="text-[11px] font-mono text-muted-foreground">{filename} · {lines.length} líneas</span>
        <div className="flex gap-1.5">
          <button type="button" onClick={copy} className="btn-secondary text-[11px] px-2 py-1">
            {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />} {copied ? 'Copiado' : 'Copiar'}
          </button>
          <button type="button" onClick={download} className="btn-secondary text-[11px] px-2 py-1">
            <Download className="w-3 h-3" /> .rsc
          </button>
        </div>
      </div>
      <pre className="max-h-[420px] overflow-auto p-3 text-[11px] leading-relaxed font-mono text-emerald-300 whitespace-pre">{shown}</pre>
      {lines.length > maxLines && (
        <p className="border-t border-border/60 px-3 py-1.5 text-[11px] text-amber-400">
          Se muestran {maxLines} de {lines.length} líneas. Copiar y descargar incluyen el script completo.
        </p>
      )}
    </div>
  )
}
