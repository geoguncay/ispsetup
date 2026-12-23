/**
 * Estilos y umbrales de salud para el reporte de red.
 */
export const LEVEL_STYLES: Record<string, { border: string; bar: string; text: string; badge: string }> = {
  good: {
    border: 'border-emerald-500/30',
    bar: 'bg-emerald-500',
    text: 'text-emerald-400',
    badge: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30',
  },
  fair: {
    border: 'border-amber-500/30',
    bar: 'bg-amber-400',
    text: 'text-amber-400',
    badge: 'bg-amber-500/15 text-amber-400 border-amber-500/30',
  },
  poor: {
    border: 'border-red-500/35',
    bar: 'bg-red-500',
    text: 'text-red-400',
    badge: 'bg-red-500/15 text-red-400 border-red-500/30',
  },
  unknown: {
    border: 'border-slate-500/30',
    bar: 'bg-slate-500',
    text: 'text-muted-foreground',
    badge: 'bg-secondary/40 text-muted-foreground border-border/50',
  },
}

export function uptimeAccent(val: number | null): string {
  if (val === null) return 'text-muted-foreground'
  if (val >= 99) return 'text-emerald-400'
  if (val >= 95) return 'text-amber-400'
  return 'text-red-400'
}

export function scoreAccent(val: number | null): string {
  if (val === null) return 'text-muted-foreground'
  if (val >= 80) return 'text-emerald-400'
  if (val >= 60) return 'text-amber-400'
  return 'text-red-400'
}
