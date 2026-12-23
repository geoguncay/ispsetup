import type { ReactNode } from 'react'

/** Tarjeta de resumen del perfil de un equipo. Si recibe `onClick`, es un botón que lleva a su pestaña. */
export function OverviewCard({ title, icon, children, onClick }: { title: string; icon: ReactNode; children: ReactNode; onClick?: () => void }) {
  const body = (
    <>
      <div className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
        {icon}{title}
      </div>
      <div className="mt-2 space-y-1">{children}</div>
    </>
  )
  return onClick ? (
    <button type="button" onClick={onClick} className="glass-card p-4 text-left transition-colors hover:bg-secondary/40">{body}</button>
  ) : (
    <div className="glass-card p-4">{body}</div>
  )
}

/** Fila etiqueta · valor dentro de una OverviewCard. */
export function OverviewLine({ label, value }: { label: string; value: ReactNode }) {
  return (
    <p className="flex items-baseline justify-between gap-3 text-xs">
      <span className="text-muted-foreground">{label}</span>
      <span className="font-mono text-foreground">{value}</span>
    </p>
  )
}

/** Color del porcentaje de disponibilidad: verde ≥ 99.5, ámbar ≥ 95, rojo debajo. */
export function availabilityColor(value: number | null | undefined): string {
  if (value === null || value === undefined) return 'text-muted-foreground'
  if (value >= 99.5) return 'text-emerald-400'
  return value >= 95 ? 'text-amber-400' : 'text-red-400'
}
