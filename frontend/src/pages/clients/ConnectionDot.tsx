import { connectionHint, connectionState, CONNECTION_LABELS, type ClientConnectionStatus, type ConnectionState } from './connectionStatus'

const DOT_TONES: Record<ConnectionState, string> = {
  online: 'bg-emerald-400 shadow-[0_0_6px] shadow-emerald-400/60',
  offline: 'bg-rose-500',
  unknown: 'bg-muted-foreground/40',
}

/** Punto de color con tooltip para tablas y títulos. */
export function ConnectionDot({ status, className = '' }: { status: ClientConnectionStatus | null | undefined; className?: string }) {
  const state = connectionState(status)
  const label = `${CONNECTION_LABELS[state]} — ${connectionHint(status)}`
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={`inline-block w-2.5 h-2.5 rounded-full shrink-0 ${DOT_TONES[state]} ${className}`}
    />
  )
}
