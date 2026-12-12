import type { ReactNode } from 'react'

interface InfoRowProps {
  label: ReactNode
  value: ReactNode
  mono?: boolean
  breakAll?: boolean
  last?: boolean
}

/** Fila "etiqueta: valor" de las tarjetas de información del perfil. */
export function InfoRow({ label, value, mono, breakAll, last }: InfoRowProps) {
  return (
    <div className={`flex justify-between gap-4 py-2 ${last ? '' : 'border-b border-border/20'}`}>
      <span className="text-muted-foreground shrink-0">{label}:</span>
      <span className={`font-semibold text-foreground text-right ${mono ? 'font-mono' : ''} ${breakAll ? 'break-all' : ''}`}>
        {value}
      </span>
    </div>
  )
}
