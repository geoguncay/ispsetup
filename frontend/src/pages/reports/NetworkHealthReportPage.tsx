import { useMemo, useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { HeartPulse, Loader2 } from 'lucide-react'
import api from '@/services/api'
import { ExportButtons, ReportHeader, formatShortDate, useReportCatalogs, NetworkHealthReport } from '@/pages/reports/shared'
import { NhrFiltersSection } from './sections/networkHealth/NhrFiltersSection'
import { NhrKpisSection } from './sections/networkHealth/NhrKpisSection'
import { NhrHealthSection } from './sections/networkHealth/NhrHealthSection'
import { NhrChartsSection } from './sections/networkHealth/NhrChartsSection'
import { NhrRoutersSection } from './sections/networkHealth/NhrRoutersSection'
import { NhrOutagesSection } from './sections/networkHealth/NhrOutagesSection'
import { NhrAffectedSection } from './sections/networkHealth/NhrAffectedSection'
export function NetworkHealthReportPage() {
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [siteId, setSiteId] = useState('')
  const [routerId, setRouterId] = useState('')
  const [planId, setPlanId] = useState('')
  const [healthLevel, setHealthLevel] = useState('')
  const [affectedPage, setAffectedPage] = useState(1)
  const [affectedPageSize, setAffectedPageSize] = useState(10)
  const [outagesPage, setOutagesPage] = useState(1)
  const [outagesPageSize, setOutagesPageSize] = useState(10)
  const [rightChart, setRightChart] = useState<'quality' | 'outages'>('quality')

  const { sites, routers, plans } = useReportCatalogs()
  const filteredRouters = useMemo(
    () => (siteId ? routers.filter((r) => r.site_id === siteId) : routers),
    [routers, siteId],
  )

  const tzOffsetMinutes = useMemo(() => -new Date().getTimezoneOffset(), [])
  const invalidRange = Boolean(dateFrom && dateTo && dateFrom > dateTo)

  const baseParams = useMemo(() => {
    const p: Record<string, string> = {
      tz_offset_minutes: String(tzOffsetMinutes),
    }
    if (dateFrom) p.date_from = dateFrom
    if (dateTo) p.date_to = dateTo
    if (siteId) p.site_id = siteId
    if (routerId) p.router_id = routerId
    if (planId) p.plan_id = planId
    if (healthLevel) p.health_level = healthLevel
    return p
  }, [dateFrom, dateTo, siteId, routerId, planId, healthLevel, tzOffsetMinutes])

  const queryParams = useMemo(() => ({
    ...baseParams,
    affected_page: String(affectedPage),
    affected_page_size: String(affectedPageSize),
    outages_page: String(outagesPage),
    outages_page_size: String(outagesPageSize),
  }), [baseParams, affectedPage, affectedPageSize, outagesPage, outagesPageSize])

  const exportParams = useMemo(() => ({
    ...baseParams,
    limit: '100',
  }), [baseParams])

  const hasExtraFilters = Boolean(siteId || routerId || planId || healthLevel)

  const { data, isLoading, isPlaceholderData } = useQuery<NetworkHealthReport>({
    queryKey: ['reports-network-health', queryParams],
    queryFn: async () => (await api.get('/reports/network-health', { params: queryParams })).data,
    enabled: !invalidRange,
    placeholderData: keepPreviousData,
  })

  const totalAffected = data?.affected_clients_total ?? 0
  const totalPages = Math.max(1, Math.ceil(totalAffected / affectedPageSize))
  const rangeStart = totalAffected === 0 ? 0 : (affectedPage - 1) * affectedPageSize + 1
  const rangeEnd = Math.min(affectedPage * affectedPageSize, totalAffected)

  const totalOutages = data?.recent_outages_total ?? 0
  const outagesTotalPages = Math.max(1, Math.ceil(totalOutages / outagesPageSize))
  const outagesRangeStart = totalOutages === 0 ? 0 : (outagesPage - 1) * outagesPageSize + 1
  const outagesRangeEnd = Math.min(outagesPage * outagesPageSize, totalOutages)

  const resetPages = () => { setAffectedPage(1); setOutagesPage(1) }
  const updateDateFrom = (v: string) => { setDateFrom(v); resetPages() }
  const updateDateTo = (v: string) => { setDateTo(v); resetPages() }
  const updateSiteId = (v: string) => { setSiteId(v); setRouterId(''); resetPages() }
  const updateRouterId = (v: string) => { setRouterId(v); resetPages() }
  const updatePlanId = (v: string) => { setPlanId(v); resetPages() }
  const updateHealthLevel = (v: string) => { setHealthLevel(v); resetPages() }

  const periodLabel = data
    ? `${formatShortDate(data.date_from)} — ${formatShortDate(data.date_to)}`
    : undefined

  return (
    <div className="space-y-4">
      <ReportHeader
        title="Salud de Red y Disponibilidad"
        description="Disponibilidad de routers y clientes, calidad de enlace (latencia/pérdida), cortes, recursos de CPU/RAM y alertas activas."
        icon={HeartPulse}
        periodLabel={periodLabel}
        actions={<ExportButtons reportType="network-health" params={exportParams} disabled={invalidRange} />}
      />

      <NhrFiltersSection
        dateFrom={dateFrom}
        dateTo={dateTo}
        filteredRouters={filteredRouters}
        hasExtraFilters={hasExtraFilters}
        healthLevel={healthLevel}
        planId={planId}
        plans={plans}
        resetPages={resetPages}
        routerId={routerId}
        setHealthLevel={setHealthLevel}
        setPlanId={setPlanId}
        setRouterId={setRouterId}
        setSiteId={setSiteId}
        siteId={siteId}
        sites={sites}
        updateDateFrom={updateDateFrom}
        updateDateTo={updateDateTo}
        updateHealthLevel={updateHealthLevel}
        updatePlanId={updatePlanId}
        updateRouterId={updateRouterId}
        updateSiteId={updateSiteId}
      />

      {isLoading || !data ? (
        <div className="glass-card p-12 flex justify-center">
          <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
        </div>
      ) : (
        <>
          <NhrKpisSection
            data={data}
          />

          <NhrHealthSection
            data={data}
            healthLevel={healthLevel}
            updateHealthLevel={updateHealthLevel}
          />

          <NhrChartsSection
            data={data}
            rightChart={rightChart}
            setRightChart={setRightChart}
          />

          <NhrRoutersSection
            data={data}
          />
          <NhrOutagesSection
            data={data}
            isPlaceholderData={isPlaceholderData}
            outagesPage={outagesPage}
            outagesPageSize={outagesPageSize}
            outagesRangeEnd={outagesRangeEnd}
            outagesRangeStart={outagesRangeStart}
            outagesTotalPages={outagesTotalPages}
            setOutagesPage={setOutagesPage}
            setOutagesPageSize={setOutagesPageSize}
            totalOutages={totalOutages}
          />


          <NhrAffectedSection
            affectedPage={affectedPage}
            affectedPageSize={affectedPageSize}
            data={data}
            isPlaceholderData={isPlaceholderData}
            rangeEnd={rangeEnd}
            rangeStart={rangeStart}
            setAffectedPage={setAffectedPage}
            setAffectedPageSize={setAffectedPageSize}
            totalAffected={totalAffected}
            totalPages={totalPages}
          />


        </>
      )}
    </div>
  )
}
