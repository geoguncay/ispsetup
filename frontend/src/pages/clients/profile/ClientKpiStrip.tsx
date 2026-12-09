import { useQuery } from '@tanstack/react-query'
import { Wallet, CalendarClock, Activity, Wifi } from 'lucide-react'
import type { ComponentType } from 'react'
import api from '@/services/api'
import { useDateFormat } from '@/hooks/useDateFormat'
import { formatDate } from '@/lib/utils'
import { formatVolume } from '@/lib/traffic'
import type { ClientProfileTab } from './types'

interface KpiProps {
  icon: ComponentType<{ className?: string }>
  label: string
  value: string
  hint?: string
  tone?: 'default' | 'good' | 'warn' | 'bad'
  onClick: () => void
}

const TONES = {
  default: 'text-foreground',
  good: 'text-emerald-400',
  warn: 'text-amber-400',
  bad: 'text-rose-400',
}

function Kpi({ icon: Icon, label, value, hint, tone = 'default', onClick }: KpiProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="glass-card p-4 text-left transition-all hover:border-brand-500/30 active:scale-[0.99]"
    >
      <div className="flex items-center justify-between">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">{label}</span>
        <Icon className="w-4 h-4 text-brand-400" />
      </div>
      <p className={`mt-2 font-mono text-lg font-bold ${TONES[tone]}`}>{value}</p>
      {hint && <p className="mt-0.5 text-[11px] text-muted-foreground">{hint}</p>}
    </button>
  )
}

interface ClientKpiStripProps {
  clientId: string | undefined
  client: any
  /** Sesión PPPoE activa (undefined si no hay). */
  activeSession: any
  onSelectTab: (tab: ClientProfileTab) => void
}

/** Franja de indicadores: deuda, próximo vencimiento, consumo del mes y estado de la conexión. */
export function ClientKpiStrip({ clientId: id, client, activeSession, onSelectTab }: ClientKpiStripProps) {
  const dateFormat = useDateFormat()

  // Misma clave que BillingTab: comparten caché.
  const { data: invoices = [] } = useQuery<any[]>({
    queryKey: ['client-invoices', id],
    queryFn: async () => (await api.get(`/clients/${id}/invoices`)).data,
  })

  const { data: monthTraffic } = useQuery({
    queryKey: ['client-traffic-month', id],
    queryFn: async () =>
      (await api.get(`/traffic/client/${id}`, { params: { range: '30d', period_mode: 'calendar' } })).data,
    staleTime: 60_000,
  })

  const unpaid = invoices.filter((i) => i.status === 'pending' || i.status === 'overdue')
  const debt = unpaid.reduce((acc, i) => acc + Number(i.amount), 0)
  const hasOverdue = unpaid.some((i) => i.status === 'overdue' || new Date(i.due_date) < new Date())
  const nextDue = unpaid
    .map((i) => i.due_date as string)
    .sort((a, b) => new Date(a).getTime() - new Date(b).getTime())[0]

  const isPppoe = client.access_method === 'pppoe'

  return (
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
      <Kpi
        icon={Wallet}
        label="Deuda pendiente"
        value={`$${debt.toFixed(2)}`}
        hint={unpaid.length ? `${unpaid.length} factura${unpaid.length > 1 ? 's' : ''} sin pagar` : 'Al día'}
        tone={debt === 0 ? 'good' : hasOverdue ? 'bad' : 'warn'}
        onClick={() => onSelectTab('billing')}
      />
      <Kpi
        icon={CalendarClock}
        label="Próximo vencimiento"
        value={nextDue ? formatDate(nextDue, dateFormat) : '—'}
        hint={nextDue ? undefined : 'Sin facturas pendientes'}
        tone={nextDue && new Date(nextDue) < new Date() ? 'bad' : 'default'}
        onClick={() => onSelectTab('billing')}
      />
      <Kpi
        icon={Activity}
        label="Consumo del mes"
        value={monthTraffic?.totals ? formatVolume(monthTraffic.totals.total_bytes) : '—'}
        hint={
          monthTraffic?.totals
            ? `↓ ${formatVolume(monthTraffic.totals.download_bytes)} · ↑ ${formatVolume(monthTraffic.totals.upload_bytes)}`
            : 'Sin datos del colector'
        }
        onClick={() => onSelectTab('stats')}
      />
      <Kpi
        icon={Wifi}
        label="Conexión"
        value={isPppoe ? (activeSession ? 'Conectado' : 'Desconectado') : 'IP estática'}
        hint={isPppoe ? (activeSession?.ip_address ?? client.pppoe_secret?.ppp_username) : client.static_ip?.ip}
        tone={isPppoe ? (activeSession ? 'good' : 'default') : 'default'}
        onClick={() => onSelectTab('service')}
      />
    </div>
  )
}
