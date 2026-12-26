/**
 * UnitConverterPage — conversiones de uso diario: potencia óptica/RF, velocidad, tiempo de
 * descarga según el plan y consumo mensual.
 */
import { useState, type ReactNode } from 'react'
import { ArrowLeftRight, Radio, Gauge, Download, BarChart2, Binary, ChevronLeft } from 'lucide-react'
import { NumberField, ToolHeader } from '../shared'
import { usePersistentState } from '../usePersistentState'
import { DataSizeCard } from './DataSizeCard'
import {
  RATE_TO_KBPS, SIZE_TO_MB, convertRate, dbToRatio, dbmToMw, downloadSeconds, fmt, formatDuration,
  gbToAvgMbps, lossToPercent, monthlyGb, mwToDbm, type RateUnit, type SizeUnit,
} from './units'

interface State {
  dbm: number
  lossDb: number
  rate: number
  rateUnit: RateUnit
  size: number
  sizeUnit: SizeUnit
  planMbps: number
  efficiency: number
  avgMbps: number
  hours: number
  gbMonth: number
}

const DEFAULTS: State = {
  dbm: -20, lossDb: 3, rate: 100, rateUnit: 'Mbps', size: 50, sizeUnit: 'GB', planMbps: 100, efficiency: 90,
  avgMbps: 5, hours: 8, gbMonth: 500,
}

type CalcId = 'potencia' | 'velocidad' | 'descarga' | 'consumo' | 'datos'

/** Calculadoras del menú de móvil; en escritorio se ven todas a la vez. */
const CALCULATORS: { id: CalcId; icon: typeof Radio; title: string; hint: string }[] = [
  { id: 'potencia', icon: Radio, title: 'Potencia (óptica y RF)', hint: 'dBm, mW, watts y pérdidas en dB' },
  { id: 'velocidad', icon: Gauge, title: 'Velocidad', hint: 'kbps, Mbps, MB/s y más' },
  { id: 'descarga', icon: Download, title: 'Tiempo de descarga', hint: 'Según el tamaño y la velocidad del plan' },
  { id: 'consumo', icon: BarChart2, title: 'Consumo mensual', hint: 'GB al mes y promedio en Mbps' },
  { id: 'datos', icon: Binary, title: 'Unidades de datos', hint: 'Bits y bytes, decimal y binario' },
]

function Card({ icon: Icon, title, children, visible }: { icon: typeof Radio; title: string; children: ReactNode; visible: boolean }) {
  return (
    <div className={`${visible ? 'block' : 'hidden lg:block'} glass-card p-4 space-y-3`}>
      <p className="text-sm font-semibold text-foreground flex items-center gap-2"><Icon className="w-4 h-4 text-cyan-400" />{title}</p>
      {children}
    </div>
  )
}

function Result({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 rounded-lg bg-secondary/30 px-3 py-2">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="font-mono text-sm font-semibold text-foreground">{value}</span>
    </div>
  )
}

export function UnitConverterPage() {
  const [s, setS] = usePersistentState<State>('tools.units', DEFAULTS)
  // En móvil: null muestra el menú; una calculadora se abre sola. En escritorio no afecta.
  const [selected, setSelected] = useState<CalcId | null>(null)
  const set = <K extends keyof State>(key: K, value: State[K]) => setS((p) => ({ ...p, [key]: value }))
  const mw = dbmToMw(s.dbm)
  const seconds = downloadSeconds(s.size, s.sizeUnit, s.planMbps, s.efficiency / 100)

  return (
    <div className="space-y-6 animate-fade-in">
      <ToolHeader
        icon={ArrowLeftRight}
        title="Convertidor de unidades"
        description="Conversiones rápidas para el día a día: potencia en dBm y mW, pérdidas en dB, velocidades, unidades de datos (bits y bytes), tiempo de descarga según el plan y consumo mensual."
      />

      {selected === null ? (
        <div className="lg:hidden space-y-2">
          {CALCULATORS.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => setSelected(c.id)}
              className="glass-card w-full p-4 flex items-center gap-3 text-left"
            >
              <c.icon className="w-5 h-5 text-cyan-400 shrink-0" />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold text-foreground">{c.title}</span>
                <span className="block text-xs text-muted-foreground">{c.hint}</span>
              </span>
            </button>
          ))}
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setSelected(null)}
          className="lg:hidden btn-secondary text-xs py-1.5 w-fit"
        >
          <ChevronLeft className="w-4 h-4 text-cyan-400" />
          Todas las calculadoras
        </button>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card icon={Radio} title="Potencia (óptica y RF)" visible={selected === 'potencia'}>
          <div className="grid grid-cols-2 gap-3">
            <NumberField label="dBm" value={+s.dbm.toFixed(3)} onChange={(v) => set('dbm', v)} step={0.1} />
            <NumberField
              label="mW"
              value={+mw.toPrecision(4)}
              onChange={(v) => v > 0 && set('dbm', mwToDbm(v))}
              step="any"
              min={0}
            />
          </div>
          <Result label="Watts" value={`${fmt(mw / 1000, 6)} W`} />
          <Result label="Microwatts" value={`${fmt(mw * 1000)} µW`} />
          <div className="border-t border-border/50 pt-3 space-y-2">
            <NumberField label="Pérdida o ganancia" value={s.lossDb} onChange={(v) => set('lossDb', v)} suffix="dB" step={0.1} />
            <Result label="Relación de potencia" value={`×${fmt(dbToRatio(s.lossDb))}`} />
            <Result label="Potencia que queda tras esa pérdida" value={`${fmt(lossToPercent(s.lossDb), 2)} %`} />
            <p className="text-[11px] text-muted-foreground">3 dB es la mitad de la potencia; 10 dB, una décima parte.</p>
          </div>
        </Card>

        <Card icon={Gauge} title="Velocidad" visible={selected === 'velocidad'}>
          <div className="grid grid-cols-[1fr_auto] gap-2 items-end">
            <NumberField label="Valor" value={s.rate} onChange={(v) => set('rate', v)} min={0} />
            <select value={s.rateUnit} onChange={(e) => set('rateUnit', e.target.value as RateUnit)} className="input-field text-sm w-28">
              {Object.keys(RATE_TO_KBPS).map((u) => <option key={u} value={u}>{u}</option>)}
            </select>
          </div>
          {(Object.keys(RATE_TO_KBPS) as RateUnit[]).filter((u) => u !== s.rateUnit).map((u) => (
            <Result key={u} label={u} value={fmt(convertRate(s.rate, s.rateUnit, u))} />
          ))}
          <p className="text-[11px] text-muted-foreground">
            Bits (b) en minúscula, bytes (B) en mayúscula: 1 byte = 8 bits. Un plan de 100 Mbps descarga a 12,5 MB/s como máximo.
          </p>
        </Card>

        <Card icon={Download} title="Tiempo de descarga" visible={selected === 'descarga'}>
          <div className="grid grid-cols-[1fr_auto] gap-2 items-end">
            <NumberField label="Tamaño del archivo" value={s.size} onChange={(v) => set('size', v)} min={0} />
            <select value={s.sizeUnit} onChange={(e) => set('sizeUnit', e.target.value as SizeUnit)} className="input-field text-sm w-24">
              {Object.keys(SIZE_TO_MB).map((u) => <option key={u} value={u}>{u}</option>)}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <NumberField label="Velocidad del plan" value={s.planMbps} onChange={(v) => set('planMbps', v)} suffix="Mbps" min={0} />
            <NumberField label="Eficiencia" value={s.efficiency} onChange={(v) => set('efficiency', v)} suffix="%" min={1} hint="TCP/IP y cabeceras: 85–95 %" />
          </div>
          <Result label="Tiempo estimado" value={formatDuration(seconds)} />
          <div className="grid grid-cols-3 gap-2">
            {[10, 50, 200].map((m) => (
              <div key={m} className="rounded-lg bg-secondary/20 px-2 py-1.5 text-center">
                <p className="text-[10px] text-muted-foreground">a {m} Mbps</p>
                <p className="font-mono text-xs text-foreground">{formatDuration(downloadSeconds(s.size, s.sizeUnit, m, s.efficiency / 100))}</p>
              </div>
            ))}
          </div>
        </Card>

        <Card icon={BarChart2} title="Consumo mensual" visible={selected === 'consumo'}>
          <div className="grid grid-cols-2 gap-3">
            <NumberField label="Uso promedio" value={s.avgMbps} onChange={(v) => set('avgMbps', v)} suffix="Mbps" min={0} />
            <NumberField label="Horas al día" value={s.hours} onChange={(v) => set('hours', Math.min(24, v))} suffix="h" min={0} />
          </div>
          <Result label="Consumo en 30 días" value={`${fmt(monthlyGb(s.avgMbps, s.hours), 1)} GB`} />
          <div className="border-t border-border/50 pt-3 space-y-2">
            <NumberField label="Consumo del mes" value={s.gbMonth} onChange={(v) => set('gbMonth', v)} suffix="GB" min={0} />
            <Result label="Equivale a un promedio constante de" value={`${fmt(gbToAvgMbps(s.gbMonth), 2)} Mbps`} />
            <p className="text-[11px] text-muted-foreground">Sirve para dimensionar la salida a Internet: suma el promedio de todos los clientes en la hora pico.</p>
          </div>
        </Card>

        <div className={`lg:col-span-2 ${selected === 'datos' ? 'block' : 'hidden lg:block'}`}>
          <DataSizeCard />
        </div>
      </div>
    </div>
  )
}
