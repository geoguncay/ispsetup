import { useQuery } from '@tanstack/react-query'
import { Wallet, CalendarClock, Activity, Wifi } from 'lucide-react'
import type { ComponentType } from 'react'
import api from '@/services/api'
import { useDateFormat } from '@/hooks/useDateFormat'
import { formatDate } from '@/lib/utils'
import { formatVolume } from '@/lib/traffic'
import type { ClientProfileTab } from './types'
import { connectionState, CONNECTION_LABELS, formatJitter, formatLatency, timeAgo } from '../connectionStatus'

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

  // Clave bajo ['client-invoices', id]: cobrar, editar o anular en Facturación invalida ese prefijo
  // y refresca también este resumen.
  const { data: billing } = useQuery<any>({
    queryKey: ['client-invoices', id, 'billing-summary'],
    queryFn: async () => (await api.get(`/clients/${id}/billing/summary`)).data,
  })

  const { data: monthTraffic } = useQuery({
    queryKey: ['client-traffic-month', id],
    queryFn: async () =>
      (await api.get(`/traffic/client/${id}`, { params: { range: '30d', period_mode: 'calendar' } })).data,
    staleTime: 60_000,
  })

  const debt = Number(billing?.open_balance ?? 0)
  const openCount = Number(billing?.open_invoices ?? 0)
  const credit = Number(billing?.credit_balance ?? 0)
  const hasOverdue = Number(billing?.overdue_invoices ?? 0) > 0
  const nextDue: string | undefined = billing?.next_due_date ?? undefined
  const debtHint = [
    openCount ? `${openCount} factura${openCount > 1 ? 's' : ''} con saldo` : 'Al día',
    hasOverdue ? `${billing.oldest_overdue_days} d de mora` : null,
    credit > 0 ? `a favor $${credit.toFixed(2)}` : null,
  ].filter(Boolean).join(' · ')

  const isPppoe = client.access_method === 'pppoe'

  // Estado medido desde el router (PPP activo, ARP, ping). Sin él, se cae a la sesión PPPoE.
  const status = client.connection_status
  const state = status ? connectionState(status) : null
  const ip = status?.ip_detected ?? activeSession?.ip_address ?? client.static_ip?.ip ?? client.pppoe_secret?.ppp_username
  const connection = state
    ? {
        value: CONNECTION_LABELS[state],
        hint:
          state === 'online'
            ? [
                ip,
                status.packet_loss != null ? formatLatency(status) : null,
                status.jitter_ms != null ? `jitter ${formatJitter(status.jitter_ms)}` : null,
              ].filter(Boolean).join(' · ')
            : state === 'offline'
              ? status.last_seen_at ? `Visto ${timeAgo(status.last_seen_at)}` : 'Nunca visto desde el router'
              : 'Sin datos recientes del router',
        tone: (state === 'online' ? (status.packet_loss ? 'warn' : 'good') : state === 'offline' ? 'bad' : 'default') as KpiProps['tone'],
      }
    : {
        value: isPppoe ? (activeSession ? 'Conectado' : 'Desconectado') : 'IP estática',
        hint: isPppoe ? (activeSession?.ip_address ?? client.pppoe_secret?.ppp_username) : client.static_ip?.ip,
        tone: (isPppoe && activeSession ? 'good' : 'default') as KpiProps['tone'],
      }

  return (
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
      <Kpi
        icon={Wallet}
        label="Deuda pendiente"
        value={billing ? `$${debt.toFixed(2)}` : '—'}
        hint={billing ? debtHint : undefined}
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
        value={connection.value}
        hint={connection.hint}
        tone={connection.tone}
        onClick={() => onSelectTab('service')}
      />
    </div>
  )
}
