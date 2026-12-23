/**
 * Campo de formulario: etiqueta, pista de ayuda o mensaje de error, y el control dentro.
 */
import type { ReactNode } from 'react'

export function FormField({ label, error, hint, children, className = '' }: {
  label: ReactNode
  error?: string
  hint?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <div className={className}>
      <label className="block text-xs font-medium text-foreground mb-1.5">{label}</label>
      {children}
      {hint && !error && <p className="text-[10px] text-muted-foreground mt-1">{hint}</p>}
      {error && <p className="text-xs text-destructive mt-1">{error}</p>}
    </div>
  )
}
