/** Niveles del puntaje de salud del cliente (perfil, lista de clientes y alertas). */
import { AlertTriangle, CheckCircle2, HelpCircle, XCircle } from 'lucide-react'
import { STATUS } from './profile/stats/chartTheme'

export type HealthLevel = 'good' | 'fair' | 'poor' | 'unknown'

export const HEALTH_LEVELS = {
  good: { label: 'Saludable', color: STATUS.good, Icon: CheckCircle2 },
  fair: { label: 'Atención', color: STATUS.warning, Icon: AlertTriangle },
  poor: { label: 'En riesgo', color: STATUS.critical, Icon: XCircle },
  unknown: { label: 'Sin datos de red', color: STATUS.unknown, Icon: HelpCircle },
} as const satisfies Record<HealthLevel, unknown>

export interface ClientHealthSummary {
  day: string
  score: number
  level: HealthLevel
  alert_count: number
}
