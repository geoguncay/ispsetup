import { apiDetail } from '@/lib/apiError'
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
import { RouterSettingsDialog } from '@/pages/devices/routers/RouterSettingsDialog'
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
  const [editTab, setEditTab] = useState<'device' | 'credentials' | 'topology'>('device')
  const openEditModal = (tab: 'device' | 'credentials' | 'topology' = 'device') => {
    setEditTab(tab)
    setEditOpen(true)
  }
  const [servicesOpen, setServicesOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false)
  const [importingOpen, setImportingOpen] = useState(false)

  // Consultar información del Router — se refresca automáticamente cada 15 s
  const anyModalOpen = editOpen || servicesOpen || settingsOpen || importingOpen || confirmDeleteOpen
  const { data: router, isLoading: isLoadingRouter, isError: isErrorRouter, refetch: refetchRouter } = useQuery({
    queryKey: ['router', id],
    queryFn: async () => {
      const { data } = await api.get(`/routers/${id}`)
      return data
    },
    refetchInterval: anyModalOpen ? false : 15_000,
  })

  // Ranking en vivo de clientes por consumo total
  const { liveClients, bridgeBytes, interfaceRates, interfaceHistory } = useRouterLiveTraffic(id, router?.traffic_accounting)

  // Todos los clientes del router (para estadísticas y mapa de cobertura)
  const { data: allClients = [] } = useQuery<Client[]>({
    queryKey: ['router-clients-all', id],
    queryFn: async () => {
      const { data } = await api.get(`/clients`, {
        params: { router_id: id, limit: 1000 }
      })
      return data.items || []
    },
    enabled: Boolean(id),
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
    onError: (err: unknown) => {
      const msg = apiDetail(err) || 'Error al eliminar el router'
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

  const debugEnabled = router.api_debug === true
  const usesPpp = router.security_mode === 'ppp_api' || router.security_mode === 'ppp_static_api'
  const showPppoeTab = !router.settings_configured || usesPpp || allClients.some((c) => c.access_method === 'pppoe')

  const routerTabs: Array<{
    id: RouterProfileTab
    label: string
    icon: React.ComponentType<{ className?: string }>
  }> = [
      { id: 'info', label: 'Información', icon: Server },
      { id: 'clients', label: 'Clientes', icon: Users },
      { id: 'stats', label: 'Estadísticas', icon: Network },
      { id: 'traffic', label: 'Tráfico', icon: Activity },
      { id: 'topologia', label: 'Topología', icon: Waypoints },
      ...(showPppoeTab ? [{ id: 'pppoe' as const, label: 'Sesiones PPPoE', icon: Wifi }] : []),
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
                onClick={() => setSettingsOpen(true)}
                className="btn-secondary"
              >
                <Settings2 className="w-4 h-4" />
                Ajustes
              </button>
              <button
                onClick={() => openEditModal('device')}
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
        <div
          className={`grid grid-cols-2 md:grid-cols-3 ${showPppoeTab ? 'lg:grid-cols-7' : 'lg:grid-cols-6'} border-b border-border`}
          role="tablist"
          aria-label="Secciones del router"
        >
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
            onEditLocation={() => openEditModal('device')}
            onEditTopology={() => openEditModal('topology')}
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
            router={router}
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
            onOpenServices={() => setServicesOpen(true)}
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
          <HistoryTab routerId={id} pollingPaused={anyModalOpen} showLogs={debugEnabled} />
        )}
      </div>

      {/* ── Dialog Ajustes generales (Notificaciones) ── */}
      {settingsOpen && (
        <RouterSettingsDialog
          open={settingsOpen}
          onClose={() => setSettingsOpen(false)}
          router={router}
        />
      )}

      {/* ── Dialog Servicios: Seguridad, Tráfico y Velocidad ── */}
      {servicesOpen && (
        <RouterServicesDialog
          open={servicesOpen}
          onClose={() => setServicesOpen(false)}
          router={router}
          onSuccess={() => {
            queryClient.invalidateQueries({ queryKey: ['router', id] })
            queryClient.invalidateQueries({ queryKey: ['router-queues', id] })
          }}
        />
      )}

      {/* ── Dialog Crear/Editar Router ── */}
      {editOpen && (
        <RouterFormDialog
          open={editOpen}
          onClose={() => setEditOpen(false)}
          router={router}
          initialTab={editTab}
          interfaceRates={interfaceRates}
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
