/**
 * Cálculo de potencia óptica en una cascada de splitters desbalanceados (tap) de una red PON.
 *
 * Cada etapa recibe la potencia que sale por el puerto pasante de la anterior, menos la fibra,
 * los empalmes y los conectores del tramo. El puerto de derivación (el % pequeño) alimenta un
 * splitter balanceado (NAP) y de ahí la acometida hasta el ONT del cliente.
 *
 * Potencias en dBm, pérdidas en dB, distancias en km.
 */

export interface UnbalancedRatio {
  id: string
  tapPct: number
  tapLoss: number
  passLoss: number
}

/** Pérdidas típicas de splitters desbalanceados FBT (incluyen pérdida en exceso). */
export const UNBALANCED: UnbalancedRatio[] = [
  { id: '1/99', tapPct: 1, tapLoss: 21.0, passLoss: 0.25 },
  { id: '2/98', tapPct: 2, tapLoss: 17.5, passLoss: 0.35 },
  { id: '3/97', tapPct: 3, tapLoss: 15.7, passLoss: 0.4 },
  { id: '5/95', tapPct: 5, tapLoss: 13.7, passLoss: 0.45 },
  { id: '10/90', tapPct: 10, tapLoss: 10.6, passLoss: 0.7 },
  { id: '15/85', tapPct: 15, tapLoss: 8.6, passLoss: 1.0 },
  { id: '20/80', tapPct: 20, tapLoss: 7.4, passLoss: 1.2 },
  { id: '25/75', tapPct: 25, tapLoss: 6.4, passLoss: 1.5 },
  { id: '30/70', tapPct: 30, tapLoss: 5.7, passLoss: 1.8 },
  { id: '35/65', tapPct: 35, tapLoss: 4.9, passLoss: 2.2 },
  { id: '40/60', tapPct: 40, tapLoss: 4.3, passLoss: 2.6 },
  { id: '45/55', tapPct: 45, tapLoss: 3.8, passLoss: 3.0 },
  { id: '50/50', tapPct: 50, tapLoss: 3.4, passLoss: 3.4 },
]

/** Sin desbalanceado: toda la potencia que llega va a la NAP (última etapa). */
export const TERMINAL = 'terminal'

/** Pérdidas típicas de splitters balanceados PLC 1×N. */
export const BALANCED: Record<number, number> = { 0: 0, 2: 3.7, 4: 7.2, 8: 10.5, 16: 13.8, 32: 17.2, 64: 21.0 }

export const WAVELENGTHS = [
  { id: '1310', label: '1310 nm', dbPerKm: 0.35 },
  { id: '1490', label: '1490 nm (GPON bajada)', dbPerKm: 0.25 },
  { id: '1550', label: '1550 nm', dbPerKm: 0.22 },
]

export interface NetworkParams {
  oltPower: number
  dbPerKm: number
  connectorLoss: number
  spliceLoss: number
  /** Sensibilidad del ONT: potencia mínima con la que funciona. */
  ontMin: number
  /** Saturación del ONT: potencia máxima. */
  ontMax: number
  /** Margen de seguridad sobre la sensibilidad (envejecimiento, empalmes de reparación). */
  margin: number
}

export const PRESETS: Record<string, { label: string; values: Partial<NetworkParams> }> = {
  bplus: { label: 'GPON clase B+', values: { oltPower: 3, ontMin: -27, ontMax: -8 } },
  cplus: { label: 'GPON clase C+', values: { oltPower: 5, ontMin: -30, ontMax: -8 } },
  epon: { label: 'EPON PX20+', values: { oltPower: 4, ontMin: -27, ontMax: -3 } },
}

export interface Stage {
  id: string
  /** Fibra desde la etapa anterior (o desde la OLT). */
  distanceKm: number
  splices: number
  connectors: number
  ratio: string
  /** Puertos del splitter balanceado en la derivación (0 = sin NAP). */
  napPorts: number
  /** Largo de la acometida desde la NAP hasta el cliente. */
  dropKm: number
}

export type PowerStatus = 'ok' | 'low-margin' | 'below' | 'overload'

export interface StageResult {
  stage: Stage
  ratio: UnbalancedRatio | null
  lineLoss: number
  input: number
  tap: number
  client: number
  clientLoss: number
  through: number | null
  status: PowerStatus
}

export function statusOf(power: number, p: NetworkParams): PowerStatus {
  if (power > p.ontMax) return 'overload'
  if (power < p.ontMin) return 'below'
  if (power < p.ontMin + p.margin) return 'low-margin'
  return 'ok'
}

function stageResult(stage: Stage, input: number, p: NetworkParams): StageResult {
  const ratio = UNBALANCED.find((r) => r.id === stage.ratio) ?? null
  const tap = ratio ? input - ratio.tapLoss : input
  // Del lado del cliente: NAP + acometida + conector de la NAP y del ONT.
  const clientLoss = (BALANCED[stage.napPorts] ?? 0) + stage.dropKm * p.dbPerKm + 2 * p.connectorLoss
  const client = tap - clientLoss
  return {
    stage,
    ratio,
    lineLoss: 0,
    input,
    tap,
    client,
    clientLoss,
    through: ratio ? input - ratio.passLoss : null,
    status: statusOf(client, p),
  }
}

const lineLossOf = (stage: Stage, p: NetworkParams) =>
  stage.distanceKm * p.dbPerKm + stage.splices * p.spliceLoss + stage.connectors * p.connectorLoss

export function calculate(stages: Stage[], p: NetworkParams): StageResult[] {
  const results: StageResult[] = []
  let power = p.oltPower
  for (const stage of stages) {
    const lineLoss = lineLossOf(stage, p)
    const result = { ...stageResult(stage, power - lineLoss, p), lineLoss }
    results.push(result)
    if (result.through === null) break
    power = result.through
  }
  return results
}

/**
 * Elige en cada etapa (menos la terminal) el menor % de derivación que deja al cliente con la
 * sensibilidad + margen, para que siga pasando la mayor potencia posible a las siguientes.
 */
export function autoAdjust(stages: Stage[], p: NetworkParams): Stage[] {
  const out: Stage[] = []
  let power = p.oltPower
  for (const [i, stage] of stages.entries()) {
    if (stage.ratio === TERMINAL) {
      out.push(...stages.slice(i))
      break
    }
    const input = power - lineLossOf(stage, p)
    const target = p.ontMin + p.margin
    const pick = UNBALANCED.find((r) => stageResult({ ...stage, ratio: r.id }, input, p).client >= target)
      ?? UNBALANCED[UNBALANCED.length - 1]
    out.push({ ...stage, ratio: pick.id })
    power = input - pick.passLoss
  }
  return out
}
