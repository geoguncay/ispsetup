import { apiDetail } from '@/lib/apiError'
/**
 * LoadBalancerProfilePage — Ficha del balanceador: conexión y ubicación,
 * balanceo configurado (solo lectura; se cambia con el asistente), estadísticas, tráfico, topología e historial.
 */
import React, { useState } from 'react'
import { useParams, useNavigate, useSearchParams } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import {
  ArrowLeft, Shuffle, Settings2, Edit2, RefreshCw, AlertCircle, History, Server, Waypoints, BarChart3, Activity,
} from 'lucide-react'
import api from '@/services/api'
import { LoadBalancerFormDialog } from '@/pages/devices/load-balancers/LoadBalancerFormDialog'
import { RouterStatusBadge } from '@/pages/devices/shared/RouterStatusBadge'
import { useAuthStore } from '@/stores/authStore'
import type { LoadBalancer, LbInterface, LbProfileTab, ScriptRun } from './types'
import { hasPendingChanges } from './pendingChanges'
import { DeactivateDeviceDialog } from '@/pages/devices/shared/DeactivateDeviceDialog'
import { ScriptRunDetailDialog } from './ScriptRunDetailDialog'
import { InfoTab } from './tabs/InfoTab'
import { BalancingTab } from './tabs/BalancingTab'
import { StatisticsTab } from './tabs/StatisticsTab'
import { TrafficTab } from './tabs/TrafficTab'
import { TopologyTab } from './tabs/TopologyTab'
import { HistoryTab } from './tabs/HistoryTab'
import { BalanceWizard } from './wizard/BalanceWizard'
import { useLbLiveInterfaces } from './useLbLiveInterfaces'

export function LoadBalancerProfilePage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { user } = useAuthStore()
  const isAdmin = user?.role === 'admin'

  // La pestaña vive en la URL (?tab=) para conservarla al navegar a un router conectado y regresar.
  const [searchParams, setSearchParams] = useSearchParams()
  const activeTab = (searchParams.get('tab') ?? 'info') as LbProfileTab
  const setActiveTab = (tab: LbProfileTab) => setSearchParams({ tab }, { replace: true })
  const [editOpen, setEditOpen] = useState(false)
  const [editTab, setEditTab] = useState<'info' | 'credentials' | 'topology'>('info')
  const openEditModal = (tab: 'info' | 'credentials' | 'topology' = 'info') => {
    setEditTab(tab)
    setEditOpen(true)
  }
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [selectedRun, setSelectedRun] = useState<ScriptRun | null>(null)
  const [wizardOpen, setWizardOpen] = useState(false)

  const anyModalOpen = editOpen || confirmDeleteOpen || !!selectedRun || wizardOpen

  const { data: lb, isLoading: isLoadingLb, isError: isErrorLb } = useQuery<LoadBalancer>({
    queryKey: ['load-balancer', id],
    queryFn: async () => {
      const { data } = await api.get(`/load-balancers/${id}`)
      return data
    },
    refetchInterval: anyModalOpen ? false : 15_000,
  })

  // En vivo por WebSocket; si el canal no está conectado, la pantalla sondea cada 5 s por HTTP.
  const liveConnected = useLbLiveInterfaces(id, anyModalOpen)
  const { data: interfaces = [] } = useQuery<LbInterface[]>({
    queryKey: ['load-balancer-interfaces', id],
    queryFn: async () => {
      const { data } = await api.get(`/load-balancers/${id}/interfaces`)
      return data
    },
    refetchInterval: anyModalOpen || liveConnected ? false : 5_000,
  })

  // ── Eliminar balanceador ──
  const deleteMutation = useMutation({
    mutationFn: async () => {
      await api.delete(`/load-balancers/${id}`)
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['load-balancers'] })
      navigate('/load-balancers')
    },
    onError: (err: unknown) => {
      setDeleteError(apiDetail(err) || 'Error al eliminar el balanceador')
    },
  })

  if (isLoadingLb) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="flex items-center gap-3 text-muted-foreground">
          <RefreshCw className="w-5 h-5 animate-spin" />
          <span>Cargando perfil del balanceador...</span>
        </div>
      </div>
    )
  }

  if (isErrorLb || !lb) {
    return (
      <div className="glass-card p-12 text-center max-w-lg mx-auto mt-12">
        <AlertCircle className="w-12 h-12 text-destructive mx-auto mb-4" />
        <h3 className="text-lg font-semibold text-foreground mb-2">Error al cargar el balanceador</h3>
        <p className="text-muted-foreground text-sm mb-6">
          El balanceador solicitado no existe o ha sido eliminado.
        </p>
        <button onClick={() => navigate('/load-balancers')} className="btn-secondary mx-auto">
          <ArrowLeft className="w-4 h-4" />
          Volver a Balanceadores
        </button>
      </div>
    )
  }

  const tabs: Array<{ id: LbProfileTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'info', label: 'Información', icon: Server },
    { id: 'balanceo', label: 'Balanceo', icon: Shuffle },
    { id: 'estadisticas', label: 'Estadísticas', icon: BarChart3 },
    { id: 'trafico', label: 'Tráfico', icon: Activity },
    { id: 'topologia', label: 'Topología', icon: Waypoints },
    { id: 'historial', label: 'Historial', icon: History },
  ]

  // Si la pestaña activa deja de existir, se vuelve a Información.
  const visibleTab = tabs.some((tab) => tab.id === activeTab) ? activeTab : 'info'

  return (
    <div className="space-y-6 animate-fade-in">
      {/* ── Breadcrumb & Header ── */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <button
            onClick={() => navigate('/load-balancers')}
            className="w-10 h-10 rounded-lg bg-secondary/50 border border-border flex items-center justify-center hover:bg-secondary transition-colors"
          >
            <ArrowLeft className="w-5 h-5 text-foreground" />
          </button>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-bold text-foreground">{lb.name}</h1>
              <RouterStatusBadge status={lb.status ?? 'unknown'} size="sm" />
            </div>
            {lb.hw_model && <p className="text-xs text-muted-foreground mt-0.5">{lb.hw_model}</p>}
          </div>
        </div>

        {isAdmin && (
          <div className="flex items-center gap-2">
            <button onClick={() => setWizardOpen(true)} className="btn-primary">
              <Settings2 className="w-4 h-4" />
              Ajustes
            </button>
            <button onClick={() => openEditModal('info')} className="btn-primary">
              <Edit2 className="w-4 h-4" />
              Editar
            </button>

          </div>
        )}
      </div>

      {/* ── Navegación de Tabs ── */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-1 border-b border-border" role="tablist" aria-label="Secciones del balanceador">
        {tabs.map((tab) => {
          const Icon = tab.icon
          const isActive = visibleTab === tab.id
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

      {visibleTab === 'info' && (
        <InfoTab
          lb={lb}
          interfaces={interfaces}
          pollingPaused={anyModalOpen}
          isAdmin={isAdmin}
          onEditLocation={() => openEditModal('info')}
          onEditTopology={() => openEditModal('topology')}
          onSelectTab={setActiveTab}
        />
      )}

      {visibleTab === 'balanceo' && (
        <div className="space-y-5">
          <BalancingTab
            id={id}
            algorithm={lb.algorithm || 'pcc'}
            wanLinks={lb.wan_links ?? []}
            lanLinks={lb.lan_links ?? []}
            config={lb.network_config ?? null}
            interfaces={interfaces}
            pollingPaused={anyModalOpen}
            pendingApply={hasPendingChanges(lb)}
          />
          {/* <LanTab
            loadBalancerId={id}
            lanLinks={lb.lan_links ?? []}
            config={lb.network_config ?? null}
            interfaces={interfaces}
            pollingPaused={anyModalOpen}
          /> */}
        </div>
      )}

      {visibleTab === 'topologia' && <TopologyTab lb={lb} interfaces={interfaces} />}

      {visibleTab === 'estadisticas' && (
        <StatisticsTab
          loadBalancerId={id}
          lb={lb}
          interfaces={interfaces}
          pollingPaused={anyModalOpen}
        />
      )}

      {visibleTab === 'trafico' && (
        <TrafficTab
          loadBalancerId={id}
          lb={lb}
          interfaces={interfaces}
          pollingPaused={anyModalOpen}
        />
      )}

      {visibleTab === 'historial' && (
        <HistoryTab loadBalancerId={id} pollingPaused={anyModalOpen} showLogs={lb.api_debug === true} onSelectRun={setSelectedRun} />
      )}

      {/* ── Dialog de edición ── */}
      <LoadBalancerFormDialog
        open={editOpen}
        onClose={() => setEditOpen(false)}
        loadBalancer={lb}
        initialTab={editTab}
        interfaces={interfaces}
        onSuccess={() => {
          queryClient.invalidateQueries({ queryKey: ['load-balancer', id] })
          queryClient.invalidateQueries({ queryKey: ['load-balancers'] })
          setEditOpen(false)
        }}
        onDelete={() => { setEditOpen(false); setConfirmDeleteOpen(true) }}
      />

      {wizardOpen && (
        <BalanceWizard
          lb={lb}
          onClose={() => setWizardOpen(false)}
        />
      )}

      <DeactivateDeviceDialog
        open={confirmDeleteOpen}
        kind="balanceador"
        error={deleteError}
        isPending={deleteMutation.isPending}
        onCancel={() => { setConfirmDeleteOpen(false); setDeleteError(null) }}
        onConfirm={() => deleteMutation.mutate()}
      />

      <ScriptRunDetailDialog run={selectedRun} onClose={() => setSelectedRun(null)} />
    </div>
  )
}
