interface BandwidthGaugeCardProps {
  /** Tasa actual de descarga en bps (null = sin lectura en vivo). */
  downloadBps: number | null
  /** Tasa actual de subida en bps (null = sin lectura en vivo). */
  uploadBps: number | null
  /** Capacidad máxima configurada de descarga en Mbps (0 o null = sin configurar). */
  capacityDownMbps?: number | null
  /** Capacidad máxima configurada de subida en Mbps (0 o null = sin configurar). */
  capacityUpMbps?: number | null
  /** Pico de descarga en bps dentro del periodo elegido; si supera la capacidad, la escala crece hasta él. */
  peakDownBps?: number | null
  /** Pico de subida en bps dentro del periodo elegido; si supera la capacidad, la escala crece hasta él. */
  peakUpBps?: number | null
}

function splitRate(bps: number | null): { number: string; unit: string } {
  if (bps === null || !Number.isFinite(bps)) return { number: '—', unit: '' }
  if (bps <= 0) return { number: '0.00', unit: 'Mbps' }
  if (bps >= 1_000_000_000) return { number: (bps / 1_000_000_000).toFixed(2), unit: 'Gbps' }
  if (bps >= 100_000) return { number: (bps / 1_000_000).toFixed(2), unit: 'Mbps' }
  if (bps >= 1_000) return { number: (bps / 1_000).toFixed(1), unit: 'Kbps' }
  return { number: Math.round(bps).toString(), unit: 'bps' }
}

const DEFAULT_CAPACITY_MBPS = 1000 // 1 Gbps por defecto cuando el equipo aún no define capacidad explícita

function formatMbps(mbps: number): string {
  return mbps >= 1000 && mbps % 100 === 0 ? `${mbps / 1000} Gbps` : `${Math.round(mbps * 100) / 100} Mbps`
}

function formatCapacityHint(mbps: number | null | undefined, scaleMbps: number): string {
  const configured = mbps && mbps > 0
  const base = `Capacidad: ${formatMbps(configured ? mbps : DEFAULT_CAPACITY_MBPS)}${configured ? '' : ' (por defecto)'}`
  return scaleMbps > (configured ? mbps : DEFAULT_CAPACITY_MBPS) ? `${base} · Escala: ${formatMbps(scaleMbps)} (pico)` : base
}

/** Escala del medidor: la capacidad configurada (o 1 Gbps), ampliada si la tasa actual o el pico del periodo la superan. */
function scaleMbpsFor(capacityMbps: number | null | undefined, bps: number | null, peakBps: number | null | undefined): number {
  const configured = capacityMbps && capacityMbps > 0 ? capacityMbps : DEFAULT_CAPACITY_MBPS
  const observedMbps = Math.max(bps && bps > 0 ? bps : 0, peakBps && peakBps > 0 ? peakBps : 0) / 1_000_000
  return Math.max(configured, observedMbps)
}

function pctLabel(bps: number | null, scaleMbps: number): { text: string; fillPct: number } {
  if (bps === null || !Number.isFinite(bps)) return { text: '0%', fillPct: 0 }
  const safeBps = bps > 0 ? bps : 0
  const pct = (safeBps / (scaleMbps * 1_000_000)) * 100
  if (safeBps <= 0) return { text: '0%', fillPct: 0 }
  if (pct < 1) return { text: '<1%', fillPct: 3 }
  return { text: `${Math.min(100, Math.round(pct))}%`, fillPct: Math.max(3, Math.min(100, pct)) }
}

interface TankProps {
  direction: 'down' | 'up'
  bps: number | null
  capacityMbps: number | null | undefined
  peakBps: number | null | undefined
}

function Tank({ direction, bps, capacityMbps, peakBps }: TankProps) {
  const isDown = direction === 'down'
  const scaleMbps = scaleMbpsFor(capacityMbps, bps, peakBps)
  const { text, fillPct } = pctLabel(bps, scaleMbps)
  const rate = splitRate(bps)
  const hint = formatCapacityHint(capacityMbps, scaleMbps)

  return (
    <div className="flex flex-col items-center gap-2 h-full">
      <span
        className={`font-mono text-xs font-semibold uppercase tracking-widest ${
          isDown ? 'text-cyan-400' : 'text-emerald-400'
        }`}
      >
        {isDown ? '↓ DOWNLOAD' : '↑ UPLOAD'}
      </span>

      <span className="font-mono text-xs text-muted-foreground">
        {text}
        <span className="text-muted-foreground/70"> / {formatMbps(capacityMbps && capacityMbps > 0 ? capacityMbps : DEFAULT_CAPACITY_MBPS)}</span>
      </span>

      <div className="relative w-full flex-1 min-h-[176px] rounded-xl border border-border/50 bg-slate-950/55 overflow-hidden" title={hint}>
        {fillPct > 0 ? (
          <div
            className={`absolute inset-x-0 bottom-0 transition-all duration-500 ${
              isDown
                ? 'bg-gradient-to-t from-cyan-400/25 to-cyan-400/10 border-t-2 border-cyan-400 shadow-[0_-2px_14px_rgba(34,211,238,0.45)]'
                : 'bg-gradient-to-t from-emerald-400/25 to-emerald-400/10 border-t-2 border-emerald-400 shadow-[0_-2px_14px_rgba(52,211,153,0.45)]'
            }`}
            style={{ height: `${fillPct}%` }}
          />
        ) : (
          <div
            className={`absolute inset-x-0 bottom-0 h-[2px] ${
              isDown ? 'bg-cyan-400/35' : 'bg-emerald-400/35'
            }`}
          />
        )}
      </div>

      <div className="pt-0.5 font-mono text-center">
        <span className="text-base font-semibold text-foreground">{rate.number}</span>
        {rate.unit && <span className="ml-1 text-xs text-muted-foreground">{rate.unit}</span>}
      </div>
    </div>
  )
}

/** Medidores verticales de uso de ancho de banda (↓ Download y ↑ Upload) frente a la capacidad del equipo. */
export function BandwidthGaugeCard({
  downloadBps,
  uploadBps,
  capacityDownMbps,
  capacityUpMbps,
  peakDownBps,
  peakUpBps,
}: BandwidthGaugeCardProps) {
  return (
    <section className="glass-card p-5 flex flex-col justify-between h-full">
      <div className="grid grid-cols-2 gap-4 flex-1">
        <Tank direction="down" bps={downloadBps} capacityMbps={capacityDownMbps} peakBps={peakDownBps} />
        <Tank direction="up" bps={uploadBps} capacityMbps={capacityUpMbps} peakBps={peakUpBps} />
      </div>
    </section>
  )
}
