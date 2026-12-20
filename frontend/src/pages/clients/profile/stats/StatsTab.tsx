import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { AlertCircle, FileSpreadsheet, FileText, Loader2, RefreshCw } from 'lucide-react'
import api from '@/services/api'
import type { ClientCompare, ClientStats, StatsRange } from './types'
import { CompareSection } from './CompareSection'
import { downloadStats } from './exportStats'
import { SummarySection } from './SummarySection'
import { AlertsSection } from './AlertsSection'
import { AvailabilitySection } from './AvailabilitySection'
import { QualitySection } from './QualitySection'
import { RadioSection } from './RadioSection'
import { UsageSection } from './UsageSection'
import { BillingSupportSection } from './BillingSupportSection'

// Mismos periodos que los routers.
const RANGES: Array<{ id: StatsRange; label: string }> = [
  { id: '1h', label: '1 hora' },
  { id: '24h', label: '24 horas' },
  { id: '7d', label: '7 días' },
  { id: '30d', label: '30 días' },
]

interface StatsTabProps {
  clientId: string
}

/** Pestaña Estadísticas: salud, disponibilidad, calidad, radio, uso, pagos y soporte del cliente. El tráfico tiene su pestaña. */
export function StatsTab({ clientId }: StatsTabProps) {
  const [range, setRange] = useState<StatsRange>('24h')
  const params: Record<string, string> = { range }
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
        <div className="inline-flex rounded-lg border border-border bg-secondary/30 p-0.5" role="tablist" aria-label="Periodo">
          {RANGES.map((r) => (
            <button
              key={r.id}
              type="button"
              role="tab"
              aria-selected={range === r.id}
              onClick={() => setRange(r.id)}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${range === r.id
                ? 'bg-brand-500/20 text-brand-400'
                : 'text-muted-foreground hover:text-foreground'}`}
            >
              {r.label}
            </button>
          ))}
        </div>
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
          <CompareSection compare={compare.data} />
        </div>
      )}
    </div>
  )
}
