/**
 * BurstEditor — configuración de ráfaga (burst) de un plan, con vista previa.
 *
 * RouterOS deja que un cliente supere su velocidad (Rate) hasta la velocidad de ráfaga
 * (Burst Rate) mientras su promedio de los últimos "Burst Time" segundos se mantenga por
 * debajo del umbral (Burst Threshold). La ráfaga dura como máximo:
 *   burst-threshold × burst-time ÷ burst-limit
 */
import { useState } from 'react'
import type { UseFormRegisterReturn } from 'react-hook-form'
import { Zap } from 'lucide-react'
import { burstDurationSeconds, burstErrors, num, type BurstField, type BurstValues } from './burst'

type Direction = 'down' | 'up'

const mbps = (kbps: number) => (kbps >= 1000 ? `${+(kbps / 1000).toFixed(2)}M` : `${kbps}k`)
const secs = (s: number) => `${+s.toFixed(1)} s`

function BurstChart({ rate, limit, threshold, time }: { rate: number; limit: number; threshold: number; time: number }) {
  const W = 520
  const H = 190
  const left = 44
  const right = 12
  const top = 18
  const bottom = 34
  const plotW = W - left - right
  const plotH = H - top - bottom
  const yMax = Math.max(limit, rate) * 1.15
  const y = (v: number) => top + plotH - (v / yMax) * plotH
  const duration = Math.min(burstDurationSeconds(threshold, time, limit), time)
  const xBurstEnd = left + (duration / time) * plotW

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Vista previa de la ráfaga">
      <rect x={left} y={top} width={plotW} height={plotH} className="fill-secondary/20" />
      {/* Zona de ráfaga */}
      <rect x={left} y={y(limit)} width={Math.max(xBurstEnd - left, 1)} height={y(0) - y(limit)} className="fill-amber-500/25" />
      {/* Umbral */}
      <line x1={left} x2={left + plotW} y1={y(threshold)} y2={y(threshold)} className="stroke-red-400" strokeDasharray="5 4" />
      {/* Velocidad en ráfaga y velocidad del plan */}
      <polyline
        points={`${left},${y(limit)} ${xBurstEnd},${y(limit)} ${xBurstEnd},${y(rate)} ${left + plotW},${y(rate)}`}
        fill="none" strokeWidth={2.5} className="stroke-brand-400"
      />
      <line x1={left} x2={xBurstEnd} y1={y(limit)} y2={y(limit)} strokeWidth={2.5} className="stroke-amber-400" />
      {/* Etiquetas */}
      <text x={left + plotW} y={y(limit) - 5} textAnchor="end" className="fill-amber-400 text-[10px] font-semibold">
        BURST RATE {mbps(limit)}
      </text>
      <text x={left + plotW} y={y(rate) - 5} textAnchor="end" className="fill-brand-400 text-[10px] font-semibold">
        RATE {mbps(rate)} · PLAN
      </text>
      <text x={left + plotW} y={y(threshold) + 12} textAnchor="end" className="fill-red-400 text-[10px] font-semibold">
        THRESHOLD {mbps(threshold)}
      </text>
      <text x={left + 4} y={H - 18} className="fill-amber-400 text-[10px] font-semibold">
        ráfaga: {secs(duration)}
      </text>
      <text x={left + plotW} y={H - 18} textAnchor="end" className="fill-muted-foreground text-[10px]">
        ventana del promedio (burst time): {secs(time)}
      </text>
      <line x1={left} x2={left + plotW} y1={y(0)} y2={y(0)} className="stroke-border" />
      <text x={left - 6} y={y(0) + 3} textAnchor="end" className="fill-muted-foreground text-[10px]">0</text>
      <text x={left - 6} y={top + 8} textAnchor="end" className="fill-muted-foreground text-[10px]">{mbps(Math.round(yMax))}</text>
    </svg>
  )
}

interface BurstEditorProps {
  register: (name: BurstField) => UseFormRegisterReturn
  setValue: (name: BurstField, value: number | null, options?: { shouldDirty?: boolean }) => void
  values: BurstValues
  speedDownKbps: number
  speedUpKbps: number
}

export function BurstEditor({ register, setValue, values, speedDownKbps, speedUpKbps }: BurstEditorProps) {
  const [direction, setDirection] = useState<Direction>('down')
  const rate = num(direction === 'down' ? speedDownKbps : speedUpKbps)
  const limit = num(direction === 'down' ? values.burst_limit_down_kbps : values.burst_limit_up_kbps)
  const threshold = num(direction === 'down' ? values.burst_threshold_down_kbps : values.burst_threshold_up_kbps)
  const time = num(values.burst_time_seconds)
  const complete = rate > 0 && limit > 0 && threshold > 0 && time > 0
  const errors = burstErrors(values, speedDownKbps, speedUpKbps)
  const valid = complete && errors.length === 0
  const duration = valid ? Math.min(burstDurationSeconds(threshold, time, limit), time) : 0

  const suggest = () => {
    const opts = { shouldDirty: true }
    setValue('burst_limit_down_kbps', num(speedDownKbps) * 2, opts)
    setValue('burst_limit_up_kbps', num(speedUpKbps) * 2, opts)
    setValue('burst_threshold_down_kbps', Math.round(num(speedDownKbps) / 2), opts)
    setValue('burst_threshold_up_kbps', Math.round(num(speedUpKbps) / 2), opts)
    setValue('burst_time_seconds', 16, opts)
  }
  const clear = () => {
    const opts = { shouldDirty: true }
    const fields: BurstField[] = [
      'burst_limit_down_kbps', 'burst_limit_up_kbps', 'burst_threshold_down_kbps',
      'burst_threshold_up_kbps', 'burst_time_seconds',
    ]
    for (const field of fields) setValue(field, null, opts)
  }

  const field = (name: BurstField, label: string, placeholder: string) => (
    <div>
      <label className="block text-xs font-medium text-foreground mb-1.5">{label}</label>
      <input type="number" min={1} placeholder={placeholder} {...register(name)} className="input-field font-mono text-sm" />
    </div>
  )

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <label className="block text-xs font-semibold text-muted-foreground uppercase tracking-wider">Ráfaga (Burst)</label>
          <p className="mt-1 text-xs text-muted-foreground">
            Permite que el cliente supere su velocidad un momento, por ejemplo para que el test de velocidad arranque rápido.
            Déjalo vacío si el plan no usa ráfaga.
          </p>
        </div>
        <div className="flex flex-shrink-0 gap-2">
          <button type="button" onClick={suggest} className="btn-secondary text-xs px-2.5 py-1.5">
            <Zap className="w-3.5 h-3.5" /> Sugerir
          </button>
          <button type="button" onClick={clear} className="btn-secondary text-xs px-2.5 py-1.5">Quitar</button>
        </div>
      </div>

      <div className="rounded-lg border border-border/50 bg-secondary/10 p-3 text-xs text-muted-foreground space-y-1">
        <p><span className="font-semibold text-brand-400">Rate</span>: la velocidad del plan (la que ya configuraste arriba).</p>
        <p><span className="font-semibold text-amber-400">Burst Rate</span>: hasta dónde puede subir durante la ráfaga. Debe ser mayor que el Rate.</p>
        <p><span className="font-semibold text-red-400">Burst Threshold</span>: nivel del consumo promedio hasta el que se permite ráfaga. Debe ser menor o igual al Rate.</p>
        <p><span className="font-semibold text-foreground">Burst Time</span>: segundos sobre los que se promedia el consumo.</p>
      </div>

      <div className="grid grid-cols-2 gap-3">
        {field('burst_limit_down_kbps', 'Burst Rate · descarga (Kbps)', `ej. ${num(speedDownKbps) * 2 || 20000}`)}
        {field('burst_limit_up_kbps', 'Burst Rate · subida (Kbps)', `ej. ${num(speedUpKbps) * 2 || 10000}`)}
        {field('burst_threshold_down_kbps', 'Burst Threshold · descarga (Kbps)', `ej. ${Math.round(num(speedDownKbps) / 2) || 5000}`)}
        {field('burst_threshold_up_kbps', 'Burst Threshold · subida (Kbps)', `ej. ${Math.round(num(speedUpKbps) / 2) || 2500}`)}
      </div>
      <div className="max-w-[50%] pr-1.5">
        {field('burst_time_seconds', 'Burst Time (segundos)', 'ej. 16')}
      </div>

      {errors.map((message) => (
        <p key={message} className="rounded-lg border border-destructive/30 bg-destructive/10 p-2.5 text-xs text-destructive">{message}</p>
      ))}

      {valid && (
        <div className="rounded-xl border border-border/50 bg-secondary/10 p-3 space-y-3">
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold text-foreground">Vista previa</p>
            <div className="inline-flex overflow-hidden rounded-lg border border-border/60 text-xs">
              {(['down', 'up'] as const).map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setDirection(d)}
                  className={`px-3 py-1 ${direction === d ? 'bg-brand-500 text-white' : 'text-muted-foreground hover:text-foreground'}`}
                >
                  {d === 'down' ? 'Descarga' : 'Subida'}
                </button>
              ))}
            </div>
          </div>
          <BurstChart rate={rate} limit={limit} threshold={threshold} time={time} />
          <div className="rounded-lg bg-secondary/30 p-3 text-center">
            <p className="font-mono text-xs text-muted-foreground">
              burst-threshold × burst-time ÷ burst-limit
            </p>
            <p className="mt-1 font-mono text-sm text-foreground">
              {mbps(threshold)} × {time} s ÷ {mbps(limit)} = <span className="text-lg font-bold text-amber-400">{secs(duration)}</span>
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              El cliente podrá navegar hasta {mbps(limit)} durante unos {secs(duration)} y luego volverá a {mbps(rate)}.
              Si deja de consumir, la ráfaga se recupera sola.
            </p>
          </div>
        </div>
      )}
    </div>
  )
}
