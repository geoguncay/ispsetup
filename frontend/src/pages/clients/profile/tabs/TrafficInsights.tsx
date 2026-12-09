interface Sample {
  timestamp: string
  download_bytes: number
  upload_bytes: number
}

interface TrafficInsightsProps {
  samples: Sample[]
  /** Inicio y fin del periodo consultado (ISO). */
  periodStart: string
  periodEnd: string
  /** Velocidad contratada en Mbps (null si el cliente no tiene plan). */
  planDownMbps: number | null
  planUpMbps: number | null
}

const formatRate = (bps: number) => {
  if (!bps) return '0 bps'
  const units = ['bps', 'Kbps', 'Mbps', 'Gbps']
  const unit = Math.min(Math.floor(Math.log(bps) / Math.log(1000)), units.length - 1)
  return `${(bps / Math.pow(1000, unit)).toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`
}

/** Duración típica de un punto de la serie: la menor separación entre muestras consecutivas. */
function bucketSeconds(samples: Sample[]): number {
  const times = samples.map((s) => new Date(s.timestamp).getTime()).sort((a, b) => a - b)
  let min = Infinity
  for (let i = 1; i < times.length; i++) {
    const diff = times[i] - times[i - 1]
    if (diff > 0 && diff < min) min = diff
  }
  return Number.isFinite(min) ? min / 1000 : 0
}

interface StatProps {
  label: string
  value: string
  hint?: string
  tone?: string
}

function Stat({ label, value, hint, tone = 'text-foreground' }: StatProps) {
  return (
    <div className="rounded-xl border border-border/40 bg-secondary/10 p-4">
      <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">{label}</p>
      <p className={`mt-1 font-mono text-lg font-bold ${tone}`}>{value}</p>
      {hint && <p className="mt-0.5 text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  )
}

/** Velocidad media y pico del periodo, y cuánto del plan contratado se usó en el pico. */
export function TrafficInsights({ samples, periodStart, periodEnd, planDownMbps, planUpMbps }: TrafficInsightsProps) {
  if (samples.length === 0) return null

  const startMs = new Date(periodStart).getTime()
  // En periodos de calendario el fin queda en el futuro: se promedia solo sobre el tiempo transcurrido.
  const elapsedSeconds = Math.max((Math.min(new Date(periodEnd).getTime(), Date.now()) - startMs) / 1000, 1)
  const bucket = bucketSeconds(samples)

  const totalDown = samples.reduce((acc, s) => acc + s.download_bytes, 0)
  const totalUp = samples.reduce((acc, s) => acc + s.upload_bytes, 0)
  const avgDown = (totalDown * 8) / elapsedSeconds
  const avgUp = (totalUp * 8) / elapsedSeconds

  const peakDown = bucket ? (Math.max(...samples.map((s) => s.download_bytes)) * 8) / bucket : 0
  const peakUp = bucket ? (Math.max(...samples.map((s) => s.upload_bytes)) * 8) / bucket : 0

  const planUse = planDownMbps && peakDown ? (peakDown / (planDownMbps * 1_000_000)) * 100 : null
  const planTone = planUse === null ? 'text-foreground' : planUse >= 90 ? 'text-rose-400' : planUse >= 70 ? 'text-amber-400' : 'text-emerald-400'

  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <Stat label="Promedio descarga" value={formatRate(avgDown)} hint="Sobre el tiempo transcurrido" tone="text-cyan-400" />
      <Stat label="Promedio subida" value={formatRate(avgUp)} tone="text-violet-400" />
      <Stat
        label="Pico descarga"
        value={formatRate(peakDown)}
        hint={`Pico de subida: ${formatRate(peakUp)}`}
        tone="text-cyan-400"
      />
      <Stat
        label="Uso del plan en el pico"
        value={planUse === null ? '—' : `${planUse.toFixed(0)}%`}
        hint={planDownMbps ? `Plan: ${planDownMbps}/${planUpMbps ?? '—'} Mbps` : 'Sin plan activo'}
        tone={planTone}
      />
    </div>
  )
}
