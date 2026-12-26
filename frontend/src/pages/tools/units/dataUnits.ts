/**
 * Conversiones de unidades de datos: bits y bytes, en sistema decimal (SI: 1 KB = 1000 B)
 * y binario (IEC: 1 KiB = 1024 B). Lógica pura, sin React.
 */

export type DataSystem = 'bit' | 'decimal' | 'binario'

export interface DataUnitDef {
  unit: string
  name: string
  system: DataSystem
  /** Tamaño de la unidad en bytes (un bit = 1/8 de byte). */
  bytes: number
}

export const DATA_UNITS: DataUnitDef[] = [
  { unit: 'b', name: 'bit', system: 'bit', bytes: 1 / 8 },
  { unit: 'kb', name: 'kilobit', system: 'bit', bytes: 1e3 / 8 },
  { unit: 'Mb', name: 'megabit', system: 'bit', bytes: 1e6 / 8 },
  { unit: 'Gb', name: 'gigabit', system: 'bit', bytes: 1e9 / 8 },
  { unit: 'Tb', name: 'terabit', system: 'bit', bytes: 1e12 / 8 },
  { unit: 'B', name: 'byte', system: 'decimal', bytes: 1 },
  { unit: 'KB', name: 'kilobyte', system: 'decimal', bytes: 1e3 },
  { unit: 'MB', name: 'megabyte', system: 'decimal', bytes: 1e6 },
  { unit: 'GB', name: 'gigabyte', system: 'decimal', bytes: 1e9 },
  { unit: 'TB', name: 'terabyte', system: 'decimal', bytes: 1e12 },
  { unit: 'PB', name: 'petabyte', system: 'decimal', bytes: 1e15 },
  { unit: 'KiB', name: 'kibibyte', system: 'binario', bytes: 2 ** 10 },
  { unit: 'MiB', name: 'mebibyte', system: 'binario', bytes: 2 ** 20 },
  { unit: 'GiB', name: 'gibibyte', system: 'binario', bytes: 2 ** 30 },
  { unit: 'TiB', name: 'tebibyte', system: 'binario', bytes: 2 ** 40 },
  { unit: 'PiB', name: 'pebibyte', system: 'binario', bytes: 2 ** 50 },
]

export type DataUnit = (typeof DATA_UNITS)[number]['unit']

const BY_UNIT = new Map(DATA_UNITS.map((d) => [d.unit, d]))

export function dataUnitDef(unit: string): DataUnitDef | undefined {
  return BY_UNIT.get(unit)
}

/** Convierte una cantidad de una unidad a otra. Devuelve NaN si una unidad no existe. */
export function convertData(value: number, from: string, to: string): number {
  const source = BY_UNIT.get(from)
  const target = BY_UNIT.get(to)
  if (!source || !target) return NaN
  return (value * source.bytes) / target.bytes
}

/** Número legible: separador decimal español, sin ceros de más y notación científica si es muy pequeño. */
export function formatDataNumber(value: number, digits = 4): string {
  if (!Number.isFinite(value)) return '—'
  if (value !== 0 && Math.abs(value) < 10 ** -digits) return value.toExponential(2)
  return (+value.toFixed(digits)).toLocaleString('es', { maximumFractionDigits: digits })
}

/**
 * Diferencia entre lo que anuncia un fabricante y lo que muestra el sistema operativo:
 * un «1 TB» decimal se ve como 0,909 TiB en un sistema que usa binario.
 */
export function decimalVsBinaryGap(decimalUnit: string, binaryUnit: string): number {
  return convertData(1, decimalUnit, binaryUnit)
}
