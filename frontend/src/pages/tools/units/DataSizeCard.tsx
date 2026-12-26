/**
 * DataSizeCard — tarjeta del convertidor de unidades: bits y bytes en sistema decimal (SI)
 * y binario (IEC). Se escribe una cantidad con su unidad (de cualquier sistema) y se elige el
 * sistema de destino; la columna derecha muestra la cantidad en todas las unidades de ese sistema.
 */
import { Binary } from 'lucide-react'
import { NumberField } from '../shared'
import { usePersistentState } from '../usePersistentState'
import {
  DATA_UNITS, convertData, decimalVsBinaryGap, formatDataNumber, type DataSystem,
} from './dataUnits'

interface State {
  unit: string
  value: number
  target: DataSystem
}

const DEFAULTS: State = { unit: 'GB', value: 1, target: 'binario' }

const SYSTEMS: { system: DataSystem; title: string; hint: string }[] = [
  { system: 'bit', title: 'Bits', hint: 'Velocidades: 1 byte = 8 bits.' },
  { system: 'decimal', title: 'Bytes decimales (SI)', hint: 'Fabricantes y planes: 1 GB = 1000 MB.' },
  { system: 'binario', title: 'Bytes binarios (IEC)', hint: 'Sistema operativo: 1 GiB = 1024 MiB.' },
]

export function DataSizeCard() {
  const [s, setS] = usePersistentState<State>('tools.units.data', DEFAULTS)
  const target = SYSTEMS.find((g) => g.system === s.target) ?? SYSTEMS[2]
  const targetUnits = DATA_UNITS.filter((d) => d.system === s.target)
  const gap = decimalVsBinaryGap('GB', 'GiB')
  // Si la unidad guardada ya no existe, se usa la de por defecto.
  const sourceUnit = DATA_UNITS.some((d) => d.unit === s.unit) ? s.unit : DEFAULTS.unit

  return (
    <div className="glass-card p-4 space-y-4 lg:col-span-2">
      <p className="text-sm font-semibold text-foreground flex items-center gap-2">
        <Binary className="w-4 h-4 text-cyan-400" />
        Unidades de datos
      </p>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="space-y-3">
          <div className="grid grid-cols-[1fr_auto] gap-2 items-end">
            <NumberField label="Cantidad" value={s.value} onChange={(v) => setS((p) => ({ ...p, value: v }))} min={0} />
            <div>
              <label htmlFor="data-unit" className="block text-xs font-medium text-foreground mb-1.5">Unidad</label>
              <select
                id="data-unit"
                value={sourceUnit}
                onChange={(e) => setS((p) => ({ ...p, unit: e.target.value }))}
                className="input-field text-sm w-40"
              >
                {SYSTEMS.map((g) => (
                  <optgroup key={g.system} label={g.title}>
                    {DATA_UNITS.filter((d) => d.system === g.system).map((d) => (
                      <option key={d.unit} value={d.unit}>{d.unit} · {d.name}</option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="data-target" className="block text-xs font-medium text-foreground mb-1.5">Convertir a</label>
            <select
              id="data-target"
              value={s.target}
              onChange={(e) => setS((p) => ({ ...p, target: e.target.value as DataSystem }))}
              className="input-field text-sm w-full"
            >
              {SYSTEMS.map((g) => <option key={g.system} value={g.system}>{g.title}</option>)}
            </select>
            <p className="text-[11px] text-muted-foreground mt-1">{target.hint}</p>
          </div>
        </div>

        <div className="space-y-2">
          <p className="text-xs font-semibold text-foreground">{target.title} · equivalente</p>
          {targetUnits.map((d) => (
            <div key={d.unit} className="flex items-center justify-between gap-3 rounded-lg bg-secondary/30 px-3 py-2">
              <span className="text-xs text-muted-foreground min-w-0">
                <span className="font-mono text-foreground">{d.unit}</span> · {d.name}
              </span>
              <span className="font-mono text-sm font-semibold text-foreground text-right">
                {formatDataNumber(convertData(s.value, sourceUnit, d.unit), 6)}
              </span>
            </div>
          ))}
        </div>
      </div>

      <p className="text-[11px] text-muted-foreground">
        1 GB (decimal) = {formatDataNumber(gap, 4)} GiB (binario): por eso un disco de 1 TB se ve como unos{' '}
        {formatDataNumber(convertData(1, 'TB', 'GiB'), 0)} GiB en el sistema operativo.
      </p>
    </div>
  )
}
