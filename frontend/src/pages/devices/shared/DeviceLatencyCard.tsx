import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { useTimeFormat } from '@/hooks/useDateFormat'

export interface DeviceLatencyBar {
  at: string
  ms: number | null
  max_ms: number | null
  loss_pct: number | null
  jitter_ms: number | null
}

export interface DeviceLatencyReport {
  target: string
  bar_seconds: number
  current_ms: number | null
  current_jitter_ms: number | null
  min_ms: number | null
  max_ms: number | null
  loss_pct: number | null
  bars: DeviceLatencyBar[]
}

interface DeviceLatencyCardProps {
  latency: DeviceLatencyReport | undefined
  fallbackTarget?: string
}

interface HoveredBarState {
  idx: number
  bar: DeviceLatencyBar
  anchorX: number
  anchorTop: number
  anchorBottom: number
}

const fmtMs = (value: number | null | undefined) =>
  value === null || value === undefined ? '—' : String(Math.round(value))

const fmtDetailMs = (value: number | null | undefined) => {
  if (value === null || value === undefined) return '—'
  return Number.isInteger(value) ? `${value} ms` : `${value.toFixed(1)} ms`
}

function currentTone(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return 'text-muted-foreground'
  if (ms >= 100) return 'text-rose-400'
  if (ms >= 45) return 'text-amber-400'
  return 'text-emerald-400'
}

function maxTone(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return 'text-muted-foreground'
  if (ms >= 100) return 'text-rose-400'
  if (ms >= 40) return 'text-amber-400'
  return 'text-emerald-400'
}

function jitterTone(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return 'text-muted-foreground'
  if (ms >= 30) return 'text-rose-400'
  if (ms >= 10) return 'text-amber-400'
  return 'text-emerald-400'
}

function lossTone(loss: number | null | undefined): string {
  if (loss === null || loss === undefined) return 'text-muted-foreground'
  if (loss >= 20) return 'text-rose-400'
  if (loss > 0) return 'text-amber-400'
  return 'text-emerald-400'
}

function formatSlotMoment(atIso: string, barSeconds: number, hour12: boolean): string {
  const start = new Date(atIso)
  if (Number.isNaN(start.getTime())) return atIso
  const base = start.toLocaleString([], {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12,
  })
  if (barSeconds <= 60) return base
  const end = new Date(start.getTime() + barSeconds * 1000)
  const sameDay = start.toDateString() === end.toDateString()
  const endStr = sameDay
    ? end.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12 })
    : end.toLocaleString([], { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12 })
  return `${base} – ${endStr}`
}

/** Tarjeta compacta de latencia y pérdida de paquetes hacia el Ping Target del router o balanceador. */
export function DeviceLatencyCard({ latency, fallbackTarget = '1.1.1.1' }: DeviceLatencyCardProps) {
  const hour12 = useTimeFormat() === '12H'
  const [hovered, setHovered] = useState<HoveredBarState | null>(null)

  const target = latency?.target || fallbackTarget
  const barSeconds = latency?.bar_seconds ?? 60
  const bars = latency?.bars ?? []
  const hasAnySample = bars.some((b) => b.ms !== null || b.loss_pct !== null)
  const scrollRef = useRef<HTMLDivElement>(null)

  // En móvil las barras no caben: el gráfico hace scroll horizontal y arranca en lo más reciente.
  useEffect(() => {
    const el = scrollRef.current
    if (el) el.scrollLeft = el.scrollWidth
  }, [bars.length])

  useEffect(() => {
    if (!hovered) return
    const clear = () => setHovered(null)
    window.addEventListener('scroll', clear, true)
    window.addEventListener('resize', clear)
    return () => {
      window.removeEventListener('scroll', clear, true)
      window.removeEventListener('resize', clear)
    }
  }, [hovered])

  const measuredPeaks = bars
    .map((b) => b.max_ms ?? b.ms ?? 0)
    .filter((v) => v > 0)
  const rawMax = Math.max(latency?.max_ms ?? 0, ...(measuredPeaks.length ? measuredPeaks : [20]))
  const yMax = Math.max(10, Math.ceil(rawMax * 1.1))
  const spikeThreshold = Math.max(40, (latency?.min_ms ?? 15) * 2.4)

  const handleEnter = (idx: number, bar: DeviceLatencyBar, el: HTMLElement) => {
    const rect = el.getBoundingClientRect()
    setHovered({
      idx,
      bar,
      anchorX: rect.left + rect.width / 2,
      anchorTop: rect.top,
      anchorBottom: rect.bottom,
    })
  }

  const renderTooltip = () => {
    if (!hovered || typeof document === 'undefined') return null
    const { bar, anchorX, anchorTop, anchorBottom } = hovered
    const val = bar.max_ms ?? bar.ms
    const measured = val !== null || bar.loss_pct !== null
    const isTimeout = bar.loss_pct === 100 && bar.ms === null
    const hasPeak = bar.max_ms !== null && bar.ms !== null && bar.max_ms > bar.ms

    const halfWidth = 110
    const clampedX = Math.max(halfWidth + 12, Math.min(window.innerWidth - halfWidth - 12, anchorX))
    const placeBelow = anchorTop < 120

    const dotClass = !measured
      ? 'bg-slate-500'
      : isTimeout || (bar.loss_pct ?? 0) > 0 || (val ?? 0) >= 100
        ? 'bg-rose-400'
        : (val ?? 0) >= spikeThreshold
          ? 'bg-amber-400'
          : 'bg-emerald-400'

    return createPortal(
      <div
        role="tooltip"
        style={{
          position: 'fixed',
          left: clampedX,
          top: placeBelow ? anchorBottom + 8 : anchorTop - 8,
          transform: placeBelow ? 'translate(-50%, 0)' : 'translate(-50%, -100%)',
        }}
        className="pointer-events-none z-[100] min-w-[190px] glass-card p-3 border border-border/50 backdrop-blur-md rounded-xl text-xs space-y-1.5 shadow-xl"
      >
        <div className="flex items-center justify-between gap-3 font-mono text-[10px] text-muted-foreground uppercase tracking-wider">
          <span>{formatSlotMoment(bar.at, barSeconds, hour12)}</span>
          <span className="text-foreground/70 lowercase">→ {target}</span>
        </div>

        {!measured ? (
          <p className="text-muted-foreground text-[11px]">Sin muestra en este intervalo</p>
        ) : (
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-5">
              <span className="flex items-center gap-1.5 text-muted-foreground font-medium">
                <span className={`w-2 h-2 rounded-full ${dotClass}`} />
                Latencia
              </span>
              <span className={`font-mono font-semibold ${isTimeout ? 'text-rose-400' : currentTone(bar.ms)}`}>
                {isTimeout ? 'Sin respuesta' : fmtDetailMs(bar.ms)}
              </span>
            </div>

            {hasPeak && (
              <div className="flex items-center justify-between gap-5">
                <span className="flex items-center gap-1.5 text-muted-foreground font-medium">
                  <span className="w-2 h-2 rounded-full bg-amber-400" />
                  Pico
                </span>
                <span className={`font-mono font-semibold ${maxTone(bar.max_ms)}`}>
                  {fmtDetailMs(bar.max_ms)}
                </span>
              </div>
            )}

            {bar.jitter_ms !== null && bar.jitter_ms !== undefined && (
              <div className="flex items-center justify-between gap-5">
                <span className="flex items-center gap-1.5 text-muted-foreground font-medium">
                  <span className="w-2 h-2 rounded-full bg-sky-400" />
                  Jitter
                </span>
                <span className={`font-mono font-semibold ${jitterTone(bar.jitter_ms)}`}>
                  {fmtDetailMs(bar.jitter_ms)}
                </span>
              </div>
            )}

            {bar.loss_pct !== null && bar.loss_pct !== undefined && (
              <div className="flex items-center justify-between gap-5">
                <span className="flex items-center gap-1.5 text-muted-foreground font-medium">
                  <span className={`w-2 h-2 rounded-full ${(bar.loss_pct ?? 0) > 0 ? 'bg-rose-400' : 'bg-emerald-400'}`} />
                  Pérdida
                </span>
                <span className={`font-mono font-semibold ${lossTone(bar.loss_pct)}`}>
                  {bar.loss_pct}%
                </span>
              </div>
            )}
          </div>
        )}
      </div>,
      document.body,
    )
  }

  return (
    <section className="glass-card px-5 py-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3 font-mono text-xs">
        <span className="text-muted-foreground">
          Latency <span className="mx-1 text-muted-foreground/70">→</span>{' '}
          <span className="text-foreground/90">{target}</span>
        </span>

        <div className="flex flex-wrap items-center gap-4">
          <span>
            <strong className={`text-sm font-semibold ${currentTone(latency?.current_ms)}`}>
              {fmtMs(latency?.current_ms)}
            </strong>{' '}
            <span className="text-muted-foreground">ms</span>
          </span>
          <span>
            <strong className="text-sm font-semibold text-emerald-400">{fmtMs(latency?.min_ms)}</strong>{' '}
            <span className="text-muted-foreground">min</span>
          </span>
          <span>
            <strong className={`text-sm font-semibold ${maxTone(latency?.max_ms)}`}>
              {fmtMs(latency?.max_ms)}
            </strong>{' '}
            <span className="text-muted-foreground">max</span>
          </span>
          <span>
            <strong className={`text-sm font-semibold ${jitterTone(latency?.current_jitter_ms)}`}>
              {fmtMs(latency?.current_jitter_ms)}
            </strong>{' '}
            <span className="text-muted-foreground">jitter</span>
          </span>
          <span>
            <strong className={`text-sm font-semibold ${lossTone(latency?.loss_pct)}`}>
              {latency?.loss_pct == null ? '—' : `${latency.loss_pct}%`}
            </strong>{' '}
            <span className="text-muted-foreground">loss</span>
          </span>
        </div>
      </div>

      {!hasAnySample ? (
        <p className="py-5 text-center text-xs text-muted-foreground">
          Midiendo latencia hacia {target}… aparecerá en unos segundos.
        </p>
      ) : (
        <div className="flex items-stretch gap-2 sm:gap-3">
          <div className="flex flex-col justify-between text-[10px] font-mono text-muted-foreground select-none w-9 sm:w-10 text-right shrink-0">
            <span>{yMax}ms</span>
            <span>0ms</span>
          </div>

          <div ref={scrollRef} className="flex-1 min-w-0 overflow-x-auto overscroll-x-contain pb-1">
          <div
            className="relative h-24 sm:h-16 flex items-end gap-[3px] min-w-[var(--bars-min)] sm:min-w-0"
            style={{ '--bars-min': `${bars.length * 9}px` } as CSSProperties}
            onMouseLeave={() => setHovered(null)}
          >
            {/* Líneas guía horizontales */}
            <div className="pointer-events-none absolute inset-x-0 top-0 border-t border-white/[0.06]" />
            <div className="pointer-events-none absolute inset-x-0 top-1/2 border-t border-white/[0.04]" />
            <div className="pointer-events-none absolute inset-x-0 bottom-0 border-b border-white/[0.06]" />

            {bars.map((bar, idx) => {
              const val = bar.max_ms ?? bar.ms
              const measured = val !== null || bar.loss_pct !== null
              const isTimeout = bar.loss_pct === 100 && val === null
              const isHovered = hovered?.idx === idx
              const heightPct = isTimeout
                ? 100
                : val !== null
                  ? Math.max(12, Math.min(100, (val / yMax) * 100))
                  : 0
              const colorClass = isTimeout || (bar.loss_pct ?? 0) > 0 || (val ?? 0) >= 100
                ? isHovered ? 'bg-rose-400 ring-1 ring-rose-300/60' : 'bg-rose-500'
                : (val ?? 0) >= spikeThreshold
                  ? isHovered ? 'bg-amber-400 ring-1 ring-amber-300/60' : 'bg-amber-500'
                  : isHovered ? 'bg-emerald-400 ring-1 ring-emerald-300/60' : 'bg-emerald-500/90'

              return (
                <div
                  key={`${bar.at}-${idx}`}
                  tabIndex={measured ? 0 : -1}
                  onMouseEnter={(e) => handleEnter(idx, bar, e.currentTarget)}
                  onFocus={(e) => handleEnter(idx, bar, e.currentTarget)}
                  onBlur={() => setHovered(null)}
                  className={`relative z-10 flex-1 h-full flex items-end rounded-[3px] cursor-crosshair outline-none transition-colors ${
                    isHovered ? 'bg-white/[0.06]' : ''
                  }`}
                >
                  {measured ? (
                    <div
                      className={`w-full rounded-[3px] transition-all ${colorClass}`}
                      style={{ height: `${heightPct}%` }}
                    />
                  ) : (
                    <div className={`w-full h-[2px] rounded-full ${isHovered ? 'bg-white/25' : 'bg-white/[0.05]'}`} />
                  )}
                </div>
              )
            })}
          </div>
          </div>
        </div>
      )}

      {renderTooltip()}
    </section>
  )
}
