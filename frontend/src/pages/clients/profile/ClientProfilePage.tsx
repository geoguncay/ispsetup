import { apiDetail } from '@/lib/apiError'
/**
 * ClientProfilePage — Ficha del cliente, historial de planes, acciones de red y mapa de ubicación GPS.
 */
import { useEffect, useState } from 'react'
import { useParams, useNavigate, useSearchParams } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, RefreshCw, AlertCircle, User, Network, BarChart3, Activity, CreditCard, History, LifeBuoy, Package } from 'lucide-react'
import api from '@/services/api'
import { ToastContainer } from '@/components/Toast'
import { useToast } from '@/hooks/useToast'
import { ClientFormDialog } from '@/pages/clients/ClientFormDialog'
import { InvoiceCreateDialog } from '@/pages/billing/invoices/InvoiceCreateDialog'
import type { ClientProfileTab } from './types'
import { useClientSuspension } from './useClientSuspension'
import { useClientStateChangeToasts } from './useClientStateChangeToasts'
import { useClientPppoeSession } from './useClientPppoeSession'
import { ClientTitleBar } from './ClientTitleBar'
import { ClientKpiStrip } from './ClientKpiStrip'
import { ClientStatusBanners } from './ClientStatusBanners'
import { ChangePlanDialog } from './ChangePlanDialog'
import { CreateTicketDialog } from './CreateTicketDialog'
import { DeleteClientDialog } from './DeleteClientDialog'
import { TerminateDialog } from './TerminateDialog'
import { DisconnectSessionDialog } from './DisconnectSessionDialog'
import { SuspensionDialogs } from './SuspensionDialogs'
import { ReconnectionDialog } from './ReconnectionDialog'
import { InfoTab } from './tabs/InfoTab'
import { ServiceTab } from './tabs/ServiceTab'
import { StatsTab } from './stats/StatsTab'
import { TrafficTab } from './tabs/TrafficTab'
import { BillingSection } from './tabs/BillingSection'
import { EquipmentTab } from './tabs/EquipmentTab'
import { HistoryTab } from './tabs/HistoryTab'
import { SupportTab } from './tabs/SupportTab'

const PROFILE_TABS: Array<{ id: ClientProfileTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'info', label: 'Información', icon: User },
  { id: 'service', label: 'Servicio y red', icon: Network },
  { id: 'stats', label: 'Estadísticas', icon: BarChart3 },
  { id: 'traffic', label: 'Tráfico', icon: Activity },
  { id: 'billing', label: 'Facturación', icon: CreditCard },
  { id: 'equipment', label: 'Equipos', icon: Package },
  { id: 'history', label: 'Historial', icon: History },
  { id: 'support', label: 'Tickets y documentos', icon: LifeBuoy },
]

export function ClientProfilePage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  // Vuelve a la pantalla de la que se llegó (router, estadísticas, lista…); sin historial, a Clientes.
  const goBack = () => (window.history.state?.idx > 0 ? navigate(-1) : navigate('/clients'))
  const queryClient = useQueryClient()
  const { toasts, addToast, removeToast } = useToast()

  // La pestaña vive en la URL (?tab=) para poder volver a ella.
  const [searchParams, setSearchParams] = useSearchParams()
  const requestedTab = searchParams.get('tab') as ClientProfileTab | null
  const activeTab: ClientProfileTab = PROFILE_TABS.some((t) => t.id === requestedTab) ? requestedTab! : 'info'
  const setActiveTab = (tab: ClientProfileTab) => setSearchParams({ tab }, { replace: true })
  const [changePlanOpen, setChangePlanOpen] = useState(false)
  const [createTicketOpen, setCreateTicketOpen] = useState(false)
  const [manualInvoiceOpen, setManualInvoiceOpen] = useState(false)
  // Acciones pedidas desde el mapa (inspector del cliente) abren su diálogo al entrar
  const [editOpen, setEditOpen] = useState(() => searchParams.get('accion') === 'editar')
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(() => searchParams.get('accion') === 'eliminar')
  const [terminateOpen, setTerminateOpen] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [confirmDisconnectSessionOpen, setConfirmDisconnectSessionOpen] = useState(false)

  // Limpia el parámetro "accion" una vez usado, para que recargar la página no reabra el diálogo
  useEffect(() => {
    if (!searchParams.get('accion')) return
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev)
      next.delete('accion')
      return next
    }, { replace: true })
  }, [searchParams, setSearchParams])

  const suspension = useClientSuspension(id, addToast)

  const anyModalOpen = editOpen || confirmDeleteOpen || terminateOpen || changePlanOpen || suspension.anyDialogOpen ||
    confirmDisconnectSessionOpen || manualInvoiceOpen || createTicketOpen

  // Consultar Cliente
  // refetchInterval: detecta suspensiones/reactivaciones programadas que el worker
  // de Celery aplica en segundo plano, sin que el usuario tenga que recargar la página.
  const { data: client, isLoading, isError, refetch } = useQuery({
    queryKey: ['client', id],
    queryFn: async () => {
      const { data } = await api.get(`/clients/${id}`)
      return data
    },
    refetchInterval: anyModalOpen ? false : 30_000,
  })

  useClientStateChangeToasts(client, addToast, suspension.suppressAutoToastRef)
  const { activeSession, disconnectSessionMutation } = useClientPppoeSession(client, anyModalOpen, addToast)

  // Eliminar cliente
  const deleteClientMutation = useMutation({
    mutationFn: async () => {
      await api.delete(`/clients/${id}`)
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['clients'] })
      navigate('/clients', {
        state: { toast: { type: 'success', message: `Cliente "${client?.full_name}" eliminado correctamente.` } }
      })
    },
    onError: (err: unknown) => {
      setDeleteError(apiDetail(err) || 'Error al eliminar el cliente de la base de datos')
    }
  })

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="flex items-center gap-3 text-muted-foreground">
          <RefreshCw className="w-5 h-5 animate-spin" />
          <span>Cargando ficha del cliente...</span>
        </div>
      </div>
    )
  }

  if (isError || !client) {
    return (
      <div className="glass-card p-12 text-center max-w-lg mx-auto mt-12">
        <AlertCircle className="w-12 h-12 text-destructive mx-auto mb-4" />
        <h3 className="text-lg font-semibold text-foreground mb-2">Error al cargar el cliente</h3>
        <p className="text-muted-foreground text-sm mb-6">
          El cliente que intentas consultar no existe o no tienes permisos de acceso.
        </p>
        <button onClick={() => navigate('/clients')} className="btn-primary mx-auto">
          <ArrowLeft className="w-4 h-4" />
        </button>
      </div>
    )
  }

  const { activeSuspension } = suspension

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Encabezado: identidad, acciones de estado y avisos */}
      <div className="glass-card p-6 space-y-4">
        <ClientTitleBar
          client={client}
          allowDeferral={suspension.allowDeferral}
          isSuspending={suspension.suspendClientMutation.isPending}
          isReactivating={suspension.reactivateClientMutation.isPending}
          onDefer={() => suspension.setDeferOpen(true)}
          onSuspend={() => suspension.setSuspendOpen(true)}
          onDeferReactivation={() => suspension.setDeferReactivationOpen(true)}
          onReactivate={suspension.requestReactivate}
          onBack={goBack}
          onEdit={() => setEditOpen(true)}
          onTerminate={() => setTerminateOpen(true)}
        />
        <p className="text-xs text-muted-foreground">
          {[
            client.plan_activo
              ? `${client.plan_activo.name} · ${client.plan_activo.speed_down_mbps}/${client.plan_activo.speed_up_mbps} Mbps`
              : 'Sin plan',
            client.router_name,
            client.site_name,
          ].filter(Boolean).join(' · ')}
        </p>

        <ClientStatusBanners
          client={client}
          activeSuspension={activeSuspension}
          isReactivating={suspension.reactivateClientMutation.isPending}
          cancelDeferPending={suspension.cancelDeferMutation.isPending}
          cancelReactivationPending={suspension.cancelScheduledReactivationMutation.isPending}
          onCancelDefer={() => suspension.setConfirmCancelDeferOpen(true)}
          onCancelReactivation={() => suspension.setConfirmCancelReactivationOpen(true)}
          onReactivate={suspension.requestReactivate}
        />
      </div>

      {/* Navegación de pestañas */}
      <div
        className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-8 border-b border-border"
        role="tablist"
        aria-label="Secciones del cliente"
      >
        {PROFILE_TABS.map((tab) => {
          const Icon = tab.icon
          const isActive = activeTab === tab.id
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

      {activeTab === 'info' && (
        <div className="space-y-6">
          {/* Franja de KPIs: solo en Información */}
          <ClientKpiStrip clientId={id} client={client} activeSession={activeSession} onSelectTab={setActiveTab} />
          <InfoTab client={client} />
        </div>
      )}

      {activeTab === 'service' && (
        <ServiceTab
          clientId={id}
          client={client}
          addToast={addToast}
          activeSession={activeSession}
          isDisconnecting={disconnectSessionMutation.isPending}
          onChangePlan={() => setChangePlanOpen(true)}
          onDisconnect={() => setConfirmDisconnectSessionOpen(true)}
        />
      )}

      {activeTab === 'stats' && <StatsTab clientId={id} />}

      {activeTab === 'traffic' && (
        <TrafficTab
          clientId={id}
          routerId={client.router_id}
          planDownMbps={client.plan_activo?.speed_down_mbps ?? null}
          planUpMbps={client.plan_activo?.speed_up_mbps ?? null}
        />
      )}

      {activeTab === 'billing' && (
        <BillingSection
          clientId={id}
          client={client}
          addToast={addToast}
          onNewInvoice={() => setManualInvoiceOpen(true)}
          onClientChanged={() => refetch()}
        />
      )}

      {activeTab === 'equipment' && <EquipmentTab client={client} />}

      {activeTab === 'history' && (
        <div className="glass-card p-5">
          <HistoryTab
            clientId={id}
            suspensionHistory={suspension.suspensionHistory}
            isLoadingSuspensions={suspension.isLoadingSuspensions}
          />
        </div>
      )}

      {activeTab === 'support' && (
        <div className="glass-card p-5">
          <SupportTab clientId={id} addToast={addToast} onCreateTicket={() => setCreateTicketOpen(true)} />
        </div>
      )}

      {changePlanOpen && (
        <ChangePlanDialog
          clientId={id}
          client={client}
          addToast={addToast}
          onClose={() => setChangePlanOpen(false)}
        />
      )}

      {createTicketOpen && (
        <CreateTicketDialog
          clientId={id}
          addToast={addToast}
          onClose={() => setCreateTicketOpen(false)}
        />
      )}

      {/* Dialog para Editar Cliente */}
      <ClientFormDialog
        open={editOpen}
        onClose={() => setEditOpen(false)}
        client={client}
        onSuccess={() => {
          queryClient.invalidateQueries({ queryKey: ['client', id] })
          queryClient.invalidateQueries({ queryKey: ['clients'] })
          queryClient.invalidateQueries({ queryKey: ['client-plans', id] })
          setEditOpen(false)
        }}
      />

      {terminateOpen && id && (
        <TerminateDialog clientId={id} clientName={client.full_name} addToast={addToast} onClose={() => setTerminateOpen(false)} />
      )}

      {confirmDeleteOpen && (
        <DeleteClientDialog
          clientName={client.full_name}
          error={deleteError}
          isPending={deleteClientMutation.isPending}
          onCancel={() => { setConfirmDeleteOpen(false); setDeleteError(null) }}
          onConfirm={() => deleteClientMutation.mutate()}
        />
      )}

      <SuspensionDialogs client={client} suspension={suspension} />
      {suspension.reconnectionFee !== null && (
        <ReconnectionDialog
          amount={suspension.reconnectionFee}
          pending={suspension.reactivateClientMutation.isPending}
          onClose={() => suspension.setReconnectionFee(null)}
          onConfirm={(waive) => suspension.reactivateClientMutation.mutate(waive)}
        />
      )}

      {confirmDisconnectSessionOpen && (
        <DisconnectSessionDialog
          username={client.pppoe_secret?.ppp_username}
          isPending={disconnectSessionMutation.isPending}
          onCancel={() => setConfirmDisconnectSessionOpen(false)}
          onConfirm={() => {
            disconnectSessionMutation.mutate(undefined, { onSuccess: () => setConfirmDisconnectSessionOpen(false) })
          }}
        />
      )}

      {/* Modal Crear Factura Manual */}
      <InvoiceCreateDialog
        isOpen={manualInvoiceOpen}
        onClose={() => setManualInvoiceOpen(false)}
        preselectedClientId={client.id}
        preselectedClientName={client.full_name}
        preselectedClientCedula={client.cedula}
        onSuccess={() => {
          refetch()
          queryClient.invalidateQueries({ queryKey: ['client-invoices', id] })
        }}
      />

      <ToastContainer toasts={toasts} onClose={removeToast} />
    </div>
  )
}
