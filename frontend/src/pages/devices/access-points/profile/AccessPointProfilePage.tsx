/**
 * AccessPointProfilePage — Ficha de control y monitoreo de un AP (PtP o PtMP).
 */
import React, { useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertCircle, ArrowLeft, BarChart2, ClipboardList, RefreshCw, Server, Users } from 'lucide-react'
import { useAuthStore } from '@/stores/authStore'
import { apWebUrl, deleteAccessPoint, getAccessPoint, getAccessPointHistory, linkAllMatchingStations, linkStationClient, listAccessPoints, pollAccessPoint, type AccessPointDevice, type AccessPointDeviceDetail } from '@/services/accessPoints'
import { type AuditLogRecord } from '@/components/auditLogMeta'
import { VENDOR_LABELS } from '@/pages/clients/snmpFormat'
import { useAlertHistoryRows } from '@/pages/devices/shared/deviceHistory'
import { ApTab } from './apProfileTypes'
import { ApProfileHeaderSection } from './sections/ApProfileHeaderSection'
import { ApProfileTabsSection } from './sections/ApProfileTabsSection'
import { ApInfoTabSection } from './sections/ApInfoTabSection'
import { ApStationsTabSection } from './sections/ApStationsTabSection'
import { ApStatsHistorySection } from './sections/ApStatsHistorySection'
import { ApEditModalSection } from './sections/ApEditModalSection'
export function AccessPointProfilePage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { user } = useAuthStore()
  const isAdmin = user?.role === 'admin'

  const [searchParams, setSearchParams] = useSearchParams()
  const activeTab = (searchParams.get('tab') ?? 'info') as ApTab
  const setActiveTab = (tab: ApTab) => setSearchParams({ tab }, { replace: true })

  const [editOpen, setEditOpen] = useState(false)
  const [confirmDeactivate, setConfirmDeactivate] = useState(false)
  const [stationSearch, setStationSearch] = useState('')
  const [pollError, setPollError] = useState<string | null>(null)
  const [linkingClientId, setLinkingClientId] = useState<string | null>(null)
  const [linkFeedback, setLinkFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null)

  const anyModalOpen = editOpen || confirmDeactivate

  const { data: ap, isLoading, isError } = useQuery<AccessPointDeviceDetail>({
    queryKey: ['access-point', id],
    queryFn: () => getAccessPoint(id!),
    enabled: Boolean(id),
    refetchInterval: anyModalOpen ? false : 15_000,
  })

  const { data: allAps = [] } = useQuery<AccessPointDevice[]>({
    queryKey: ['access-points'],
    queryFn: () => listAccessPoints(),
    enabled: editOpen,
  })

  const alertHistory = useAlertHistoryRows('AccessPoint', id, activeTab === 'history', anyModalOpen)
  const { data: history = [], isLoading: loadingHistory } = useQuery<AuditLogRecord[]>({
    queryKey: ['ap-history', id],
    queryFn: () => getAccessPointHistory(id!),
    enabled: Boolean(id) && activeTab === 'history',
    refetchInterval: anyModalOpen ? false : 30_000,
  })

  const pollMutation = useMutation({
    mutationFn: () => pollAccessPoint(id!),
    onSuccess: (updated) => {
      setPollError(null)
      queryClient.setQueryData(['access-point', id], updated)
      queryClient.invalidateQueries({ queryKey: ['access-points'] })
      queryClient.invalidateQueries({ queryKey: ['ap-stats', id] })
      queryClient.invalidateQueries({ queryKey: ['ap-history', id] })
    },
    onError: (err: unknown) => {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail
      setPollError(detail || 'No se pudo consultar el AP por SNMP.')
    },
  })

  const deactivateMutation = useMutation({
    mutationFn: () => deleteAccessPoint(id!),
    onSuccess: () => {
      for (const key of ['access-points', 'map-access-points', 'map-links', 'settings-devices']) {
        queryClient.invalidateQueries({ queryKey: [key] })
      }
      navigate('/access-points')
    },
  })

  const invalidateAfterLink = (updated: AccessPointDeviceDetail, clientIds: string[]) => {
    queryClient.setQueryData(['access-point', id], updated)
    for (const key of ['access-points', 'ap-history', 'map-links', 'clients']) {
      queryClient.invalidateQueries({ queryKey: [key] })
    }
    for (const cid of clientIds) {
      queryClient.invalidateQueries({ queryKey: ['client', cid] })
    }
  }

  const linkOneMutation = useMutation({
    mutationFn: (vars: { clientId: string; clientName: string; stationIp: string }) => {
      setLinkingClientId(vars.clientId)
      return linkStationClient(id!, { client_id: vars.clientId, station_ip: vars.stationIp })
    },
    onSuccess: (updated, vars) => {
      setLinkingClientId(null)
      setLinkFeedback({ type: 'success', text: `Cliente «${vars.clientName}» vinculado a este AP.` })
      invalidateAfterLink(updated, [vars.clientId])
    },
    onError: (err: unknown) => {
      setLinkingClientId(null)
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail
      setLinkFeedback({ type: 'error', text: detail || 'No se pudo vincular el cliente.' })
    },
  })

  const linkAllMutation = useMutation({
    mutationFn: () => linkAllMatchingStations(id!),
    onSuccess: (res) => {
      setLinkFeedback({
        type: 'success',
        text:
          res.linked_count === 1
            ? '1 cliente vinculado automáticamente por coincidencia de IP.'
            : `${res.linked_count} clientes vinculados automáticamente por coincidencia de IP.`,
      })
      invalidateAfterLink(res.detail, res.linked_client_ids)
    },
    onError: (err: unknown) => {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail
      setLinkFeedback({ type: 'error', text: detail || 'No se pudieron vincular los clientes.' })
    },
  })

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="flex items-center gap-3 text-muted-foreground">
          <RefreshCw className="w-5 h-5 animate-spin" />
          <span>Cargando perfil del AP...</span>
        </div>
      </div>
    )
  }

  if (isError || !ap) {
    return (
      <div className="glass-card p-12 text-center max-w-lg mx-auto mt-12">
        <AlertCircle className="w-12 h-12 text-destructive mx-auto mb-4" />
        <h3 className="text-lg font-semibold text-foreground mb-2">AP no encontrado</h3>
        <p className="text-muted-foreground text-sm mb-6">
          El punto de acceso solicitado no existe o fue eliminado.
        </p>
        <button onClick={() => navigate('/access-points')} className="btn-secondary mx-auto">
          <ArrowLeft className="w-4 h-4" />
          Volver a APs
        </button>
      </div>
    )
  }

  const m = ap.monitoring
  const webUrl = apWebUrl(ap)
  const hasCoords = ap.latitude != null && ap.longitude != null
  const freq = m?.frequency_mhz ?? ap.frequency_mhz
  const width = m?.channel_width_mhz ?? ap.channel_width_mhz
  const ssid = m?.ssid_detected ?? ap.ssid
  const mac = m?.mac_detected ?? ap.mac_address
  const vendorLabel = ap.vendor
    ? (VENDOR_LABELS[ap.vendor] ?? ap.vendor)
    : (m?.vendor_detected ? (VENDOR_LABELS[m.vendor_detected] ?? m.vendor_detected) : '—')

  const tabs: Array<{ id: ApTab; label: string; icon: React.ComponentType<{ className?: string }>; badge?: number }> = [
    { id: 'info', label: 'Información', icon: Server },
    { id: 'stations', label: 'Estaciones', icon: Users, badge: ap.stations.length || undefined },
    { id: 'stats', label: 'Estadísticas', icon: BarChart2 },
    { id: 'history', label: 'Historial', icon: ClipboardList },
  ]
  const effectiveTab: ApTab = tabs.some((t) => t.id === activeTab) ? activeTab : 'info'

  const filteredStations = ap.stations.filter((st) => {
    const q = stationSearch.trim().toLowerCase()
    if (!q) return true
    return [st.name, st.mac, st.ip, st.matched_client?.full_name, st.matched_client?.cedula]
      .filter(Boolean)
      .join(' ')
      .toLowerCase()
      .includes(q)
  })
  const linkableCount = ap.stations.filter((st) => st.link_status === 'linkable' && st.matched_client).length

  return (
    <div className="space-y-6 animate-fade-in">
      <ApProfileHeaderSection
        ap={ap}
        navigate={navigate}
        hasCoords={hasCoords}
        pollMutation={pollMutation}
        setEditOpen={setEditOpen}
        webUrl={webUrl}
      />

      <ApProfileTabsSection
        pollError={pollError}
        effectiveTab={effectiveTab}
        setActiveTab={setActiveTab}
        tabs={tabs}
      />

      <ApInfoTabSection
        ap={ap}
        effectiveTab={effectiveTab}
        freq={freq}
        width={width}
        ssid={ssid}
        mac={mac}
        vendorLabel={vendorLabel}
        m={m}
        hasCoords={hasCoords}
        setEditOpen={setEditOpen}
        navigate={navigate}
      />

      <ApStationsTabSection
        ap={ap}
        effectiveTab={effectiveTab}
        filteredStations={filteredStations}
        linkAllMutation={linkAllMutation}
        linkOneMutation={linkOneMutation}
        linkableCount={linkableCount}
        linkingClientId={linkingClientId}
        linkFeedback={linkFeedback}
        setLinkFeedback={setLinkFeedback}
        stationSearch={stationSearch}
        setStationSearch={setStationSearch}
        navigate={navigate}
        pollMutation={pollMutation}
      />

      <ApStatsHistorySection
        ap={ap}
        effectiveTab={effectiveTab}
        anyModalOpen={anyModalOpen}
        alertHistory={alertHistory}
        history={history}
        loadingHistory={loadingHistory}
      />

      <ApEditModalSection
        ap={ap}
        allAps={allAps}
        confirmDeactivate={confirmDeactivate}
        setConfirmDeactivate={setConfirmDeactivate}
        deactivateMutation={deactivateMutation}
        editOpen={editOpen}
        setEditOpen={setEditOpen}
        isAdmin={isAdmin}
        queryClient={queryClient}
        id={id}
      />
    </div>
  )
}
