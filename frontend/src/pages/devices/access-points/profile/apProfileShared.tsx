/**
 * Utilidades compartidas de las pestañas del perfil de AP.
 */
import React from 'react'
export function InfoRow({ label, value, mono = false }: { label: string; value: React.ReactNode; mono?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-4 py-2 border-b border-border/40 last:border-b-0 text-sm">
      <span className="text-muted-foreground text-xs shrink-0">{label}</span>
      <span className={`text-right text-foreground text-xs ${mono ? 'font-mono' : ''}`}>{value ?? '—'}</span>
    </div>
  )
}
