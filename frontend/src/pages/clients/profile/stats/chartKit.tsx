/** Componentes comunes de la pestaña Estadísticas: secciones, tarjetas, leyenda y vacío. */
import type { ReactNode } from 'react'

export function Section({ title, subtitle, actions, children }: {
  title: string
  subtitle?: ReactNode
  actions?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="glass-card p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-xs font-bold text-brand-400 uppercase tracking-wider">{title}</h3>
          {subtitle && <p className="mt-1 text-xs text-muted-foreground">{subtitle}</p>}
        </div>
        {actions}
      </div>
      {children}
    </section>
  )
}

export type Tone = 'good' | 'warn' | 'bad' | 'default'

const TONE_CLASS: Record<Tone, string> = {
  good: 'text-emerald-400',
  warn: 'text-amber-400',
  bad: 'text-rose-400',
  default: 'text-foreground',
}

export function StatTile({ label, value, hint, tone = 'default' }: {
  label: string
  value: string
  hint?: ReactNode
  tone?: Tone
}) {
  return (
    <div className="rounded-xl border border-border bg-background/40 p-3">
      <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">{label}</p>
      <p className={`mt-1 font-mono text-lg font-bold ${TONE_CLASS[tone]}`}>{value}</p>
      {hint && <p className="mt-0.5 text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  )
}

export function Legend({ items }: { items: Array<{ label: string; color: string; dashed?: boolean; square?: boolean }> }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
      {items.map((it) => (
        <span key={it.label} className="inline-flex items-center gap-1.5">
          {it.square ? (
            <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: it.color }} />
          ) : (
            <span
              className="inline-block w-4"
              style={{ borderTop: `2px ${it.dashed ? 'dashed' : 'solid'} ${it.color}` }}
            />
          )}
          {it.label}
        </span>
      ))}
    </div>
  )
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="py-6 text-center text-xs text-muted-foreground">{children}</p>
}
