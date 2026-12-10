import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { AlertCircle, Loader2, RefreshCw } from 'lucide-react'
import api from '@/services/api'
import { TrafficTab } from '../tabs/TrafficTab'
import type { ClientStats, StatsRange } from './types'
import { SummarySection } from './SummarySection'
import { AlertsSection } from './AlertsSection'
import { AvailabilitySection } from './AvailabilitySection'
import { QualitySection } from './QualitySection'
import { RadioSection } from './RadioSection'
import { UsageSection } from './UsageSection'
import { BillingSupportSection } from './BillingSupportSection'
import { Section } from './chartKit'

const RANGES: Array<{ id: StatsRange; label: string }> = [
  { id: '7d', label: '7 días' },
  { id: '30d', label: '30 días' },
  { id: '90d', label: '90 días' },
  { id: '12m', label: '12 meses' },
]

interface StatsTabProps {
  clientId: string
  routerId: string
  planDownMbps: number | null
  planUpMbps: number | null
}

/** Pestaña Estadísticas: salud, disponibilidad, calidad, radio, uso, pagos y soporte del cliente. */
export function StatsTab({ clientId, routerId, planDownMbps, planUpMbps }: StatsTabProps) {
  const [range, setRange] = useState<StatsRange>('30d')
  const { data, isLoading, isError, isFetching, refetch } = useQuery<ClientStats>({
    queryKey: ['client-stats', clientId, range],
    queryFn: async () => (await api.get(`/clients/${clientId}/stats`, { params: { range } })).data,
    refetchInterval: 5 * 60_000,
    placeholderData: (prev) => prev,
  })

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-lg border border-border p-0.5" role="radiogroup" aria-label="Periodo">
          {RANGES.map((r) => (
            <button
              key={r.id}
              type="button"
              role="radio"
              aria-checked={range === r.id}
              onClick={() => setRange(r.id)}
              className={`rounded-md px-3 py-1 text-xs font-semibold transition-colors ${range === r.id
                ? 'bg-brand-500/20 text-brand-300'
                : 'text-muted-foreground hover:text-foreground'}`}
            >
              {r.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => refetch()}
          className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? 'animate-spin' : ''}`} /> Actualizar
        </button>
      </div>

      {isLoading ? (
        <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
      ) : isError || !data ? (
        <div className="glass-card flex items-center gap-2 p-5 text-sm text-rose-400">
          <AlertCircle className="h-4 w-4" /> No se pudieron cargar las estadísticas del cliente.
        </div>
      ) : (
        <div className={`space-y-4 transition-opacity ${isFetching ? 'opacity-70' : ''}`}>
          <AlertsSection alerts={data.alerts} />
          <SummarySection stats={data} />
          <AvailabilitySection stats={data} />
          <QualitySection stats={data} />
          <RadioSection stats={data} />
          <UsageSection stats={data} />
          <BillingSupportSection stats={data} />
        </div>
      )}

      <Section title="Tráfico detallado" subtitle="Tráfico en vivo e historial con su propio selector de periodo.">
        <TrafficTab clientId={clientId} routerId={routerId} planDownMbps={planDownMbps} planUpMbps={planUpMbps} />
      </Section>
    </div>
  )
}
