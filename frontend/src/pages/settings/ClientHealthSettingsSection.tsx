/**
 * ClientHealthSettingsSection — tarjeta "Salud de clientes" en Ajustes → Integraciones.
 * Pesos y escalas del puntaje de salud (perfil del cliente y columna Salud de la lista) y umbrales de las
 * alertas. El puntaje diario se recalcula cada hora; los cambios se ven en el perfil al momento.
 */
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { HeartPulse, Loader2, RotateCcw, Save } from 'lucide-react'
import api from '@/services/api'
import { saveButtonClass } from '@/lib/utils'

type StatusSetter = (msg: { type: 'success' | 'error'; text: string } | null) => void

type WeightKey = 'availability' | 'quality' | 'radio' | 'billing' | 'support'

interface HealthConfig {
  weights: Record<WeightKey, number>
  availability_good_pct: number
  availability_bad_pct: number
  latency_good_ms: number
  latency_bad_ms: number
  signal_good_dbm: number
  signal_bad_dbm: number
  weak_signal_dbm: number
  saturation_pct: number
  alert_availability_pct: number
  alert_latency_p95_ms: number
  alert_packet_loss_pct: number
  alert_signal_drop_db: number
  alert_saturated_hours_week: number
  alert_outage_minutes: number
}

type NumKey = Exclude<keyof HealthConfig, 'weights'>

const DEFAULTS: HealthConfig = {
  weights: { availability: 30, quality: 20, radio: 20, billing: 20, support: 10 },
  availability_good_pct: 99.5, availability_bad_pct: 90,
  latency_good_ms: 20, latency_bad_ms: 150,
  signal_good_dbm: -60, signal_bad_dbm: -80,
  weak_signal_dbm: -75, saturation_pct: 90,
  alert_availability_pct: 95, alert_latency_p95_ms: 100, alert_packet_loss_pct: 5,
  alert_signal_drop_db: 5, alert_saturated_hours_week: 20, alert_outage_minutes: 30,
}

const WEIGHTS: Array<[WeightKey, string]> = [
  ['availability', 'Disponibilidad'],
  ['quality', 'Calidad (latencia y pérdida)'],
  ['radio', 'Señal de radio'],
  ['billing', 'Pagos'],
  ['support', 'Soporte'],
]

/** [bueno (100 puntos), malo (0 puntos), etiqueta, unidad, paso] */
const SCALES: Array<[NumKey, NumKey, string, string, number]> = [
  ['availability_good_pct', 'availability_bad_pct', 'Disponibilidad', '%', 0.1],
  ['latency_good_ms', 'latency_bad_ms', 'Latencia p95', 'ms', 1],
  ['signal_good_dbm', 'signal_bad_dbm', 'Señal media', 'dBm', 1],
]

const ALERTS: Array<[NumKey, string, string, number, string]> = [
  ['alert_outage_minutes', 'Corte en curso desde', 'min', 1, 'Alerta crítica si el cliente lleva fuera de línea al menos este tiempo.'],
  ['alert_availability_pct', 'Disponibilidad 30 días menor que', '%', 0.1, 'Crítica si además baja de la disponibilidad "mala" de la escala.'],
  ['alert_latency_p95_ms', 'Latencia p95 30 días mayor que', 'ms', 1, ''],
  ['alert_packet_loss_pct', 'Pérdida media 30 días mayor que', '%', 0.1, ''],
  ['alert_signal_drop_db', 'Caída de señal de al menos', 'dB', 1, 'Últimas 24 h frente a los 7 días anteriores, por equipo.'],
  ['alert_saturated_hours_week', 'Horas saturadas en 7 días', 'h', 1, 'Horas con el pico de descarga sobre el umbral de saturación.'],
]

const errorDetail = (err: unknown) => {
  const detail = (err as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail
  if (typeof detail === 'string') return detail
  if (Array.isArray(detail) && detail[0]?.msg) return String(detail[0].msg).replace(/^Value error, /, '')
  return null
}

function NumberField({ label, unit, step, value, onChange, hint }: {
  label: string; unit: string; step: number; value: number; onChange: (v: number) => void; hint?: string
}) {
  return (
    <label className="flex flex-col gap-1.5">
      {/* Dos líneas reservadas: las etiquetas largas no desalinean los campos de la fila. */}
      <span className="min-h-[2rem] flex items-end text-xs font-semibold text-muted-foreground uppercase tracking-wider">{label}</span>
      <div className="flex items-center gap-2">
        <input
          type="number" step={step} value={Number.isFinite(value) ? value : ''}
          onChange={(e) => onChange(e.target.value === '' ? NaN : Number(e.target.value))}
          className="input-field font-mono"
        />
        <span className="min-w-[1.25rem] shrink-0 text-xs text-muted-foreground">{unit}</span>
      </div>
      {hint && <span className="block text-[11px] text-muted-foreground">{hint}</span>}
    </label>
  )
}

function HealthForm({ data, setStatusMessage }: { data: HealthConfig; setStatusMessage: StatusSetter }) {
  const queryClient = useQueryClient()
  const [cfg, setCfg] = useState<HealthConfig>(data)
  const [saved, setSaved] = useState<HealthConfig>(data)
  const isDirty = JSON.stringify(cfg) !== JSON.stringify(saved)
  const totalWeight = Object.values(cfg.weights).reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0)

  const mutation = useMutation({
    mutationFn: async (payload: HealthConfig) =>
      (await api.put<HealthConfig>('/settings/system/client-health', payload)).data,
    onSuccess: (next) => {
      setSaved(next)
      setCfg(next)
      queryClient.setQueryData(['client-health-settings'], next)
      queryClient.invalidateQueries({ queryKey: ['client-stats'] })
      setStatusMessage({ type: 'success', text: 'Ajustes de salud de clientes guardados.' })
    },
    onError: (err: unknown) => {
      setStatusMessage({ type: 'error', text: errorDetail(err) || 'Error al guardar los ajustes de salud de clientes.' })
    },
  })

  const setNum = (key: NumKey) => (v: number) => setCfg((c) => ({ ...c, [key]: v }))
  const setWeight = (key: WeightKey) => (v: number) => setCfg((c) => ({ ...c, weights: { ...c.weights, [key]: v } }))

  return (
    <form onSubmit={(e) => { e.preventDefault(); mutation.mutate(cfg) }} className="space-y-6">
      <fieldset className="space-y-3">
        <legend className="text-sm font-semibold text-foreground">Peso de cada componente</legend>
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-4">
          {WEIGHTS.map(([k, label]) => (
            <NumberField key={k} label={label} unit={totalWeight ? `${Math.round((cfg.weights[k] || 0) / totalWeight * 100)} %` : ''}
              step={1} value={cfg.weights[k]} onChange={setWeight(k)} />
          ))}
        </div>
        <p className="text-[11px] text-muted-foreground">
          Valores de 0 a 100; no hace falta que sumen 100 (a la derecha, la parte del total). Un componente sin datos en el
          periodo se excluye y el resto se reparte su peso.
        </p>
      </fieldset>

      <fieldset className="space-y-3">
        <legend className="text-sm font-semibold text-foreground">Escalas del puntaje</legend>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          {SCALES.map(([good, bad, label, unit, step]) => (
            <div key={good} className="rounded-lg border border-border/50 p-3">
              <p className="text-xs font-semibold text-foreground">{label}</p>
              <div className="grid grid-cols-2 gap-2">
                <NumberField label="100 puntos" unit={unit} step={step} value={cfg[good]} onChange={setNum(good)} />
                <NumberField label="0 puntos" unit={unit} step={step} value={cfg[bad]} onChange={setNum(bad)} />
              </div>
            </div>
          ))}
        </div>
        <p className="text-[11px] text-muted-foreground">Entre ambos valores el puntaje del componente es proporcional.</p>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <NumberField label="Señal débil por debajo de" unit="dBm" step={1} value={cfg.weak_signal_dbm}
            onChange={setNum('weak_signal_dbm')} />
          <NumberField label="Plan saturado desde" unit="%" step={1} value={cfg.saturation_pct}
            onChange={setNum('saturation_pct')} hint="Pico de descarga de la hora frente a la velocidad del plan." />
        </div>
      </fieldset>

      <fieldset className="space-y-3">
        <legend className="text-sm font-semibold text-foreground">Alertas</legend>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          {ALERTS.map(([k, label, unit, step, hint]) => (
            <NumberField key={k} label={label} unit={unit} step={step} value={cfg[k]} onChange={setNum(k)} hint={hint || undefined} />
          ))}
        </div>
        <p className="text-[11px] text-muted-foreground">
          Se muestran en el perfil del cliente y como contador en la columna Salud de la lista. Los clientes suspendidos no
          generan alertas de red. Además se avisa si la MAC vista en el router no es la registrada.
        </p>
      </fieldset>

      <div className="flex justify-between gap-3 pt-4 border-t border-border/50">
        <button type="button" onClick={() => setCfg(DEFAULTS)}
          className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground">
          <RotateCcw className="w-3.5 h-3.5" /> Valores por defecto
        </button>
        <button type="submit" disabled={mutation.isPending} className={saveButtonClass(isDirty, mutation.isPending)}>
          {mutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
          {mutation.isPending ? 'Guardando...' : 'Guardar'}
        </button>
      </div>
    </form>
  )
}

export function ClientHealthSettingsSection({ setStatusMessage }: { setStatusMessage: StatusSetter }) {
  const { data, isLoading } = useQuery({
    queryKey: ['client-health-settings'],
    queryFn: async () => (await api.get<HealthConfig>('/settings/system/client-health')).data,
  })

  return (
    <div className="glass-card p-6 space-y-6">
      <div>
        <h3 className="text-lg font-semibold text-foreground flex items-center gap-2">
          <HeartPulse className="w-5 h-5 text-brand-400" />
          Salud de clientes
        </h3>
        <p className="text-muted-foreground text-xs mt-1">
          Cómo se calcula el puntaje de salud (0–100) de cada cliente y cuándo se generan alertas. El puntaje diario de la
          lista de clientes se recalcula cada hora.
        </p>
      </div>
      {isLoading || !data ? (
        <div className="flex items-center justify-center py-8">
          <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
        </div>
      ) : (
        <HealthForm data={data} setStatusMessage={setStatusMessage} />
      )}
    </div>
  )
}
