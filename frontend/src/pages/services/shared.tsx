/**
 * Piezas comunes de las páginas del menú Servicios (planes, promociones, instalaciones y servicios
 * adicionales): modal, confirmación de borrado, campo con etiqueta, insignias y filtros.
 */
import type { InputHTMLAttributes, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X, Loader2 } from 'lucide-react'

export function Modal({ title, onClose, children, size = 'lg' }: {
  title: ReactNode
  onClose: () => void
  children: ReactNode
  size?: 'md' | 'lg' | 'xl'
}) {
  const width = size === 'md' ? 'max-w-lg' : size === 'lg' ? 'max-w-2xl' : 'max-w-4xl'
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm overflow-y-auto py-10">
      <div className={`glass-card w-full ${width} mx-4 animate-fade-in my-auto`}>
        <div className="flex items-center justify-between p-5 border-b border-border">
          <h2 className="text-lg font-semibold text-foreground">{title}</h2>
          <button type="button" onClick={onClose} className="text-muted-foreground hover:text-foreground transition-colors" aria-label="Cerrar">
            <X className="w-5 h-5" />
          </button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  )
}

export function ConfirmDelete({ title, message, error, pending, onCancel, onConfirm }: {
  title: string
  message: string
  error?: string | null
  pending?: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
      <div className="glass-card p-6 w-full max-w-sm mx-4 animate-fade-in">
        <h3 className="text-lg font-semibold text-foreground mb-2">{title}</h3>
        <p className="text-muted-foreground text-sm mb-4">{message}</p>
        {error && (
          <div className="p-3 mb-4 rounded bg-destructive/10 border border-destructive/20 text-destructive text-xs animate-fade-in">
            {error}
          </div>
        )}
        <div className="flex gap-3">
          <button onClick={onCancel} className="btn-secondary flex-1 justify-center">Cancelar</button>
          <button onClick={onConfirm} disabled={pending} className="btn-destructive flex-1 justify-center">
            {pending ? 'Eliminando...' : 'Eliminar'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

export function Field({ label, error, hint, children, className = '' }: {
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

export function Checkbox({ label, hint, ...props }: { label: ReactNode; hint?: ReactNode } & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="flex items-start gap-2.5 py-1 text-xs text-foreground cursor-pointer select-none">
      <input
        type="checkbox"
        {...props}
        className="mt-0.5 w-4 h-4 rounded bg-secondary/50 border-border text-brand-600 focus:ring-brand-500/50 cursor-pointer"
      />
      <span>
        <span className="font-medium">{label}</span>
        {hint && <span className="block text-[10px] text-muted-foreground mt-0.5">{hint}</span>}
      </span>
    </label>
  )
}

const BADGE_TONES = {
  green: 'border-emerald-500/25 text-emerald-400',
  blue: 'border-blue-500/25 text-blue-400',
  purple: 'border-purple-500/25 text-purple-400',
  amber: 'border-amber-500/25 text-amber-400',
  slate: 'border-slate-500/25 text-slate-400',
  brand: 'border-brand-500/25 text-brand-400',
  red: 'border-red-500/25 text-red-400',
} as const

export type BadgeTone = keyof typeof BADGE_TONES

export function Badge({ tone, children, title }: { tone: BadgeTone; children: ReactNode; title?: string }) {
  return (
    <span title={title} className={`text-[10px] font-medium px-1.5 py-[1px] rounded border whitespace-nowrap ${BADGE_TONES[tone]}`}>
      {children}
    </span>
  )
}

export function FilterChips<T extends string>({ value, options, onChange }: {
  value: T
  options: { value: NoInfer<T>; label: string; count?: number }[]
  onChange: (value: NoInfer<T>) => void
}) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          onClick={() => onChange(o.value)}
          className={`text-xs px-3 py-1.5 rounded-full border transition-colors cursor-pointer ${value === o.value
            ? 'border-brand-500/50 bg-brand-500/10 text-brand-400'
            : 'border-border text-muted-foreground hover:text-foreground'}`}
        >
          {o.label}
          {o.count !== undefined && <span className="ml-1.5 font-mono opacity-70">{o.count}</span>}
        </button>
      ))}
    </div>
  )
}

export function Tabs<T extends string>({ value, tabs, onChange }: {
  value: T
  tabs: { value: NoInfer<T>; label: string; hasError?: boolean }[]
  onChange: (value: NoInfer<T>) => void
}) {
  return (
    <div className="flex gap-1 border-b border-border overflow-x-auto overflow-y-hidden" role="tablist">
      {tabs.map((t) => (
        <button
          key={t.value}
          type="button"
          role="tab"
          aria-selected={value === t.value}
          onClick={() => onChange(t.value)}
          className={`relative px-4 py-2.5 text-xs font-semibold whitespace-nowrap border-b-2 -mb-px transition-colors cursor-pointer ${value === t.value
            ? 'border-brand-500 text-brand-400'
            : 'border-transparent text-muted-foreground hover:text-foreground'}`}
        >
          {t.label}
          {t.hasError && <span className="absolute top-2 right-1.5 w-1.5 h-1.5 rounded-full bg-destructive" title="Hay campos con error" />}
        </button>
      ))}
    </div>
  )
}

export function FormActions({ pending, submitLabel, onCancel }: { pending: boolean; submitLabel: string; onCancel: () => void }) {
  return (
    <div className="flex gap-3 border-t border-border/50 pt-4">
      <button type="button" onClick={onCancel} className="btn-secondary flex-1 justify-center">Cancelar</button>
      <button type="submit" disabled={pending} className="btn-primary flex-1 justify-center">
        {pending && <Loader2 className="w-4 h-4 animate-spin" />}
        {pending ? 'Guardando...' : submitLabel}
      </button>
    </div>
  )
}

export function ErrorBox({ message }: { message: string | null }) {
  if (!message) return null
  return (
    <div className="bg-destructive/10 border border-destructive/30 rounded-lg p-3 text-xs text-destructive">{message}</div>
  )
}
