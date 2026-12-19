/**
 * RouterProfilePage — Ficha del router, listado de clientes asociados, ubicación geográfica y configuración del router.
 */
import React, { useState } from 'react'
import { useParams, useNavigate, useSearchParams } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import {
  ArrowLeft, RefreshCw, Wifi, Edit2, Settings2,
  AlertCircle, Users, Network, ClipboardList, Server, Waypoints, Activity,
} from 'lucide-react'
import api from '@/services/api'
import { RouterStatusBadge } from '@/pages/devices/shared/RouterStatusBadge'
import { RouterFormDialog } from '@/pages/devices/routers/RouterFormDialog'
import { RouterServicesDialog } from '@/pages/devices/routers/RouterServicesDialog'
import { DeactivateDeviceDialog } from '@/pages/devices/shared/DeactivateDeviceDialog'
import { useAuthStore } from '@/stores/authStore'
import type { Client, RouterProfileTab } from './types'
import { useRouterLiveTraffic } from './useRouterLiveTraffic'
import { ClientImportDialog } from '@/pages/clients/ClientImportDialog'
import { StatsTab } from './tabs/StatsTab'
import { TrafficTab } from './tabs/TrafficTab'
import { ClientsTab } from './tabs/ClientsTab'
import { PppoeTab } from './tabs/PppoeTab'
import { HistoryTab } from './tabs/HistoryTab'
import { InfoTab } from './tabs/InfoTab'
import { TopologyTab } from './tabs/TopologyTab'

export function RouterProfilePage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { user } = useAuthStore()
  const isAdmin = user?.role === 'admin'

  // La pestaña vive en la URL (?tab=) para volver a ella desde el perfil de un cliente.
  const [searchParams, setSearchParams] = useSearchParams()
  const activeTab = (searchParams.get('tab') ?? 'info') as RouterProfileTab
  const setActiveTab = (tab: RouterProfileTab) => setSearchParams({ tab }, { replace: true })
  const [editOpen, setEditOpen] = useState(false)
  const [servicesOpen, setServicesOpen] = useState(false)
  const [servicesTab, setServicesTab] = useState<'services' | 'topology'>('services')
  const openSettingsModal = (tab: 'services' | 'topology' = 'services') => {
    setServicesTab(tab)
    setServicesOpen(true)
  }
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false)
  const [importingOpen, setImportingOpen] = useState(false)

  // Consultar información del Router — se refresca automáticamente cada 15 s
  const anyModalOpen = editOpen || servicesOpen || importingOpen || confirmDeleteOpen
  const { data: router, isLoading: isLoadingRouter, isError: isErrorRouter, refetch: refetchRouter } = useQuery({
    queryKey: ['router', id],
    queryFn: async () => {
      const { data } = await api.get(`/routers/${id}`)
      return data
    },
    refetchInterval: anyModalOpen ? false : 15_000,
  })

  // Ranking en vivo de clientes por consumo total
  const { liveClients, bridgeBytes, interfaceRates, interfaceHistory } = useRouterLiveTraffic(id, router?.settings_configured, router?.traffic_accounting)

  // Todos los clientes del router (para estadísticas y mapa de cobertura)
  const { data: allClients = [] } = useQuery<Client[]>({
    queryKey: ['router-clients-all', id],
    queryFn: async () => {
      const { data } = await api.get(`/clients`, {
        params: { router_id: id, limit: 1000 }
      })
      return data.items || []
    },
    enabled: router?.settings_configured === true,
  })

  // Mutación para eliminar router
  const deleteMutation = useMutation({
    mutationFn: async () => {
      await api.delete(`/routers/${id}`)
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['routers'] })
      navigate('/routers')
    },
    onError: (err: any) => {
      const msg = err?.response?.data?.detail || 'Error al eliminar el router'
      alert(msg)
    }
  })

  if (isLoadingRouter) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="flex items-center gap-3 text-muted-foreground">
          <RefreshCw className="w-5 h-5 animate-spin" />
          <span>Cargando perfil del router...</span>
        </div>
      </div>
    )
  }

  if (isErrorRouter || !router) {
    return (
      <div className="glass-card p-12 text-center max-w-lg mx-auto mt-12">
        <AlertCircle className="w-12 h-12 text-destructive mx-auto mb-4" />
        <h3 className="text-lg font-semibold text-foreground mb-2">Error al cargar el router</h3>
        <p className="text-muted-foreground text-sm mb-6">
          El router solicitado no existe o ha sido desactivado permanentemente.
        </p>
        <button onClick={() => navigate('/routers')} className="btn-secondary mx-auto">
          <ArrowLeft className="w-4 h-4" />
          Volver a Routers
        </button>
      </div>
    )
  }

  const hasServiceConfig = router.settings_configured === true
  const debugEnabled = router.api_debug === true
  const usesPpp = router.security_mode === 'ppp_api' || router.security_mode === 'ppp_static_api'

  const routerTabs: Array<{
    id: RouterProfileTab
    label: string
    icon: React.ComponentType<{ className?: string }>
  }> = [
    { id: 'info', label: 'Información', icon: Server },
    ...(hasServiceConfig ? [{ id: 'clients' as const, label: 'Clientes', icon: Users }] : []),
    ...(hasServiceConfig ? [{ id: 'stats' as const, label: 'Estadísticas', icon: Network }] : []),
    ...(hasServiceConfig ? [{ id: 'traffic' as const, label: 'Tráfico', icon: Activity }] : []),
    ...(hasServiceConfig && usesPpp ? [{ id: 'pppoe' as const, label: 'Sesiones PPPoE', icon: Wifi }] : []),
    ...(hasServiceConfig ? [{ id: 'topologia' as const, label: 'Topología', icon: Waypoints }] : []),
    { id: 'historial', label: 'Historial', icon: ClipboardList },
  ]
  const effectiveActiveTab = routerTabs.some((tab) => tab.id === activeTab) ? activeTab : 'info'

  return (
    <div className="space-y-6 animate-fade-in">
      {/* ── Breadcrumb & Header ── */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <button
            onClick={() => navigate('/routers')}
            className="w-10 h-10 rounded-lg bg-secondary/50 border border-border flex items-center justify-center hover:bg-secondary transition-colors"
          >
            <ArrowLeft className="w-5 h-5 text-foreground" />
          </button>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-xl font-bold text-foreground">{router.name}</h1>
              <RouterStatusBadge status={router.status ?? 'unknown'} />
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {isAdmin && (
            <>
              <button
                onClick={() => openSettingsModal('services')}
                className="btn-secondary"
              >
                <Settings2 className="w-4 h-4" />
                Ajustes
              </button>
              <button
                onClick={() => setEditOpen(true)}
                className="btn-primary"
              >
                <Edit2 className="w-4 h-4" />
                Editar
              </button>
            </>
          )}
        </div>
      </div>


      <div className="space-y-6">
          {/* Navegación de Tabs */}
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 border-b border-border" role="tablist" aria-label="Secciones del router">
            {routerTabs.map((tab) => {
              const Icon = tab.icon
              const isActive = effectiveActiveTab === tab.id
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => setActiveTab(tab.id)}
                  className={`flex shrink-0 items-center gap-2 border-b-2 px-3 py-3 text-sm font-semibold transition-all ${isActive
                    ? 'border-brand-500 text-brand-400'
                    : 'border-transparent text-muted-foreground hover:text-foreground'
                    }`}
                >
                  <Icon className="w-4 h-4" />
                  {tab.label}
                </button>
              )
            })}
          </div>

          {effectiveActiveTab === 'info' && (
            <InfoTab
              routerId={id ?? ''}
              router={router}
              pollingPaused={anyModalOpen}
              onSelectTab={setActiveTab}
              allClients={allClients}
              isAdmin={isAdmin}
              onEditLocation={() => setEditOpen(true)}
              onOpenSettings={openSettingsModal}
            />
          )}

          {effectiveActiveTab === 'stats' && (
            <StatsTab
              routerId={id}
              router={router}
              allClients={allClients}
              pollingPaused={anyModalOpen}
            />
          )}

          {effectiveActiveTab === 'traffic' && (
            <TrafficTab
              routerId={id}
              liveClients={liveClients}
              bridgeBytes={bridgeBytes}
              interfaceRates={interfaceRates}
              interfaceHistory={interfaceHistory}
              pollingPaused={anyModalOpen}
              trafficAccounting={router?.traffic_accounting}
            />
          )}

          {effectiveActiveTab === 'topologia' && router && (
            <TopologyTab routerId={id} router={router} interfaceRates={interfaceRates} pollingPaused={anyModalOpen} isAdmin={isAdmin} />
          )}

          {effectiveActiveTab === 'clients' && (
            <ClientsTab
              routerId={id}
              router={router}
              isAdmin={isAdmin}
              onImportClick={() => setImportingOpen(true)}
              liveClients={liveClients}
              pollingPaused={anyModalOpen}
            />
          )}

          {effectiveActiveTab === 'pppoe' && (
            <PppoeTab
              routerId={id}
              router={router}
              isAdmin={isAdmin}
              pollingPaused={anyModalOpen}
              onProfilesSynced={() => refetchRouter()}
            />
          )}

          {effectiveActiveTab === 'historial' && (
            <HistoryTab routerId={id} pollingPaused={anyModalOpen} showLogs={hasServiceConfig && debugEnabled} />
          )}
      </div>

      {/* ── Dialog Seguridad, Tráfico, Velocidad, Ficha y Topología ── */}
      {servicesOpen && (
        <RouterServicesDialog
          open={servicesOpen}
          onClose={() => setServicesOpen(false)}
          initialTab={servicesTab}
          interfaceRates={interfaceRates}
          router={router}
          onSuccess={() => {
            queryClient.invalidateQueries({ queryKey: ['router', id] })
            queryClient.invalidateQueries({ queryKey: ['router-queues', id] })
            setActiveTab('stats')
          }}
        />
      )}

      {/* ── Dialog Crear/Editar Router ── */}
      {editOpen && (
        <RouterFormDialog
          open={editOpen}
          onClose={() => setEditOpen(false)}
          router={router}
          onSuccess={() => {
            queryClient.invalidateQueries({ queryKey: ['router', id] })
            queryClient.invalidateQueries({ queryKey: ['routers'] })
            queryClient.invalidateQueries({ queryKey: ['router-queues', id] })
            setEditOpen(false)
          }}
          onDelete={() => {
            setEditOpen(false)
            setConfirmDeleteOpen(true)
          }}
        />
      )}

      <DeactivateDeviceDialog
        open={confirmDeleteOpen}
        kind="router"
        isPending={deleteMutation.isPending}
        onCancel={() => setConfirmDeleteOpen(false)}
        onConfirm={() => deleteMutation.mutate()}
      />


      <ClientImportDialog
        isOpen={importingOpen}
        fixedRouterId={id}
        onClose={() => setImportingOpen(false)}
        onSuccess={() => {
          queryClient.invalidateQueries({ queryKey: ['router-clients-paginated', id] })
          queryClient.invalidateQueries({ queryKey: ['router-clients-all', id] })
          queryClient.invalidateQueries({ queryKey: ['clients'] })
        }}
      />
    </div>
  )
}
