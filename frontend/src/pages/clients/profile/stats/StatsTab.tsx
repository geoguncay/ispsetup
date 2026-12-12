import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { AlertCircle, FileSpreadsheet, FileText, Loader2, RefreshCw } from 'lucide-react'
import api from '@/services/api'
import { TrafficTab } from '../tabs/TrafficTab'
import type { ClientCompare, ClientStats, StatsRange } from './types'
import { CompareSection } from './CompareSection'
import { downloadStats, recentMonths } from './exportStats'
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
  // Un mes local concreto (AAAA-MM) manda sobre el rango; útil para responder reclamos.
  const [month, setMonth] = useState('')
  const months = useMemo(() => recentMonths(12), [])
  const params: Record<string, string> = month ? { month } : { range }
  const { data, isLoading, isError, isFetching, refetch } = useQuery<ClientStats>({
    queryKey: ['client-stats', clientId, params],
    queryFn: async () => (await api.get(`/clients/${clientId}/stats`, { params })).data,
    refetchInterval: 5 * 60_000,
    placeholderData: (prev) => prev,
  })
  const compare = useQuery<ClientCompare>({
    queryKey: ['client-stats-compare', clientId, params],
    queryFn: async () => (await api.get(`/clients/${clientId}/stats/compare`, { params })).data,
    refetchInterval: 5 * 60_000,
    placeholderData: (prev) => prev,
  })
  const [exporting, setExporting] = useState<'pdf' | 'xlsx' | null>(null)
  const [exportError, setExportError] = useState(false)
  const exportAs = async (format: 'pdf' | 'xlsx') => {
    setExporting(format)
    setExportError(false)
    try {
      await downloadStats(clientId, params, format)
    } catch {
      setExportError(true)
    } finally {
      setExporting(null)
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="inline-flex rounded-lg border border-border p-0.5" role="radiogroup" aria-label="Periodo">
          {RANGES.map((r) => (
            <button
              key={r.id}
              type="button"
              role="radio"
              aria-checked={!month && range === r.id}
              onClick={() => { setRange(r.id); setMonth('') }}
              className={`rounded-md px-3 py-1 text-xs font-semibold transition-colors ${!month && range === r.id
                ? 'bg-brand-500/20 text-brand-300'
                : 'text-muted-foreground hover:text-foreground'}`}
            >
              {r.label}
            </button>
          ))}
        </div>
        <select
          value={month}
          onChange={(e) => setMonth(e.target.value)}
          aria-label="Mes"
          className={`input-field !w-auto !py-1 text-xs ${month ? 'border-brand-500/60 text-brand-300' : ''}`}
        >
          <option value="">Mes concreto…</option>
          {months.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
        </select>
        <div className="ml-auto flex items-center gap-3">
          {exportError && <span className="text-xs text-rose-400">No se pudo exportar.</span>}
          <button
            type="button"
            onClick={() => exportAs('pdf')}
            disabled={exporting != null}
            className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
          >
            {exporting === 'pdf' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileText className="h-3.5 w-3.5" />} PDF
          </button>
          <button
            type="button"
            onClick={() => exportAs('xlsx')}
            disabled={exporting != null}
            className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
          >
            {exporting === 'xlsx' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileSpreadsheet className="h-3.5 w-3.5" />} Excel
          </button>
          <button
            type="button"
            onClick={() => { refetch(); compare.refetch() }}
            className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? 'animate-spin' : ''}`} /> Actualizar
          </button>
        </div>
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
          <Section title="Tráfico detallado" subtitle="Tráfico en vivo e historial con su propio selector de periodo.">
            <TrafficTab clientId={clientId} routerId={routerId} planDownMbps={planDownMbps} planUpMbps={planUpMbps} />
          </Section>
          <CompareSection compare={compare.data} />
        </div>
      )}
    </div>
  )
}
