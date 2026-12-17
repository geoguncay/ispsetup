

import {
  AlertTriangle, BarChart2, DollarSign, FileSignature, HeartPulse, Users,
  type LucideIcon,
} from 'lucide-react'

export interface ReportEntry {
  to: string
  icon: LucideIcon
  title: string
  description: string
}


export const REPORTS: ReportEntry[] = [
  {
    to: '/reports/revenue', icon: DollarSign,
    title: 'Ingresos',
    description: 'Cobros del periodo por plan, sitio, método de pago y cobrador, con comparación contra el periodo anterior.',
  },
  {
    to: '/reports/clients', icon: Users,
    title: 'Clientes',
    description: 'Altas y bajas por mes, distribución por plan y ubicación, y la base activa del ISP.',
  },
  {
    to: '/reports/consumption', icon: BarChart2,
    title: 'Consumo',
    description: 'Consumo diario y por hora pico, principales consumidores y promedio por plan.',
  },
  {
    to: '/reports/overdue', icon: AlertTriangle,
    title: 'Mora',
    description: 'Facturas vencidas por antigüedad, clientes con adeudo y seguimiento de cobranza.',
  },
  {
    to: '/reports/contracts', icon: FileSignature,
    title: 'Contratos',
    description: 'Bajas del periodo, cargos por cancelación, permanencias por vencer y promociones que terminan.',
  },
  {
    to: '/reports/network-health', icon: HeartPulse,
    title: 'Salud de red',
    description: 'Disponibilidad de routers, caídas y clientes afectados por evento.',
  },
]