/**
 * Simulación de la ráfaga (burst) de una cola de MikroTik.
 *
 * RouterOS calcula el consumo promedio de los últimos `burst-time` segundos, muestreado en 16
 * sub-intervalos de `burst-time / 16`. Mientras ese promedio esté por debajo de `burst-threshold`
 * la cola deja pasar hasta `burst-limit`; si no, hasta `max-limit` (la velocidad del plan).
 *
 * Todas las velocidades en kbps y los tiempos en segundos.
 */

export interface BurstParams {
  rate: number
  limit: number
  threshold: number
  time: number
}

export type UsageProfile = 'continuous' | 'speedtest' | 'browsing' | 'streaming' | 'gaming'

export const PROFILE_LABELS: Record<UsageProfile, { label: string; hint: string }> = {
  continuous: { label: 'Descarga continua', hint: 'Descarga un archivo grande sin parar: siempre pide más de lo que hay.' },
  speedtest: { label: 'Test de velocidad', hint: 'Unos 12 s al máximo, como Speedtest o Fast.com, y luego nada.' },
  browsing: { label: 'Navegación web', hint: 'Abre una página cada 15 s: picos cortos de 3 s con pausas.' },
  streaming: { label: 'Video (streaming)', hint: 'Descarga un segmento de video de 4 s cada 10 s.' },
  gaming: { label: 'Llamada / juego', hint: 'Consumo bajo y constante (30 % del plan) con picos esporádicos.' },
}

/** Demanda del cliente (kbps) en el instante t para un perfil de uso. */
export function demandAt(profile: UsageProfile, t: number, p: BurstParams): number {
  const greedy = Math.max(p.limit, p.rate) * 1.5
  switch (profile) {
    case 'continuous':
      return t >= 2 ? greedy : 0
    case 'speedtest':
      return t >= 2 && t < 14 ? greedy : 0
    case 'browsing':
      return t % 15 >= 2 && t % 15 < 5 ? greedy : 0
    case 'streaming':
      return t % 10 >= 1 && t % 10 < 5 ? greedy : 0
    case 'gaming':
      return p.rate * 0.3 + (t % 20 >= 8 && t % 20 < 9 ? greedy : 0)
  }
}

export interface SimSample {
  t: number
  demand: number
  delivered: number
  average: number
  bursting: boolean
}

export interface SimResult {
  samples: SimSample[]
  step: number
  /** Segundos que duró la primera ráfaga con demanda. */
  firstBurst: number
  /** Cantidad de ráfagas distintas usadas. */
  burstCount: number
  /** MB transferidos con y sin ráfaga. */
  mbWithBurst: number
  mbWithoutBurst: number
}

/** Duración teórica de la ráfaga con demanda continua: threshold × time ÷ limit. */
export function theoreticalBurst(p: BurstParams): number {
  return p.limit > 0 ? Math.min((p.threshold * p.time) / p.limit, p.time) : 0
}

export function simulate(p: BurstParams, profile: UsageProfile, duration: number): SimResult {
  const step = p.time / 16
  const window: number[] = new Array(16).fill(0)
  const samples: SimSample[] = []
  let mbWith = 0
  let mbWithout = 0
  let burstCount = 0
  let firstBurst = 0
  let firstBurstDone = false
  let prevBursting = false

  for (let i = 0; i * step <= duration; i++) {
    const t = i * step
    const average = window.reduce((a, b) => a + b, 0) / 16
    const allowBurst = average < p.threshold
    const cap = allowBurst ? p.limit : p.rate
    const demand = demandAt(profile, t, p)
    const delivered = Math.min(demand, cap)
    const bursting = delivered > p.rate

    if (bursting && !prevBursting) burstCount++
    if (bursting && !firstBurstDone) firstBurst += step
    if (!bursting && prevBursting) firstBurstDone = true
    prevBursting = bursting

    window.shift()
    window.push(delivered)
    mbWith += (delivered * step) / 8000
    mbWithout += (Math.min(demand, p.rate) * step) / 8000
    samples.push({ t, demand, delivered, average, bursting })
  }

  return { samples, step, firstBurst, burstCount, mbWithBurst: mbWith, mbWithoutBurst: mbWithout }
}
