/**
 * App.tsx — Router principal de la aplicación.
 */
import { useEffect, useState } from 'react'
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useAuthStore } from '@/stores/authStore'
import { useDepsChanged } from '@/lib/useDepsChanged'
import { ProtectedRoute } from '@/components/ProtectedRoute'
import { AppLayout } from '@/components/AppLayout'
import { LoginPage } from '@/pages/LoginPage'
import { SetupPage } from '@/pages/SetupPage'
import axios from 'axios'
import { DashboardPage } from '@/pages/dashboard/DashboardPage'
import { Router } from '@/pages/devices/routers/RouterPage'
import { LoadBalancerPage } from '@/pages/devices/load-balancers/LoadBalancerPage'
import { LoadBalancerProfilePage } from '@/pages/devices/load-balancers/profile/LoadBalancerProfilePage'
import { AccessPointsPage } from '@/pages/devices/access-points/AccessPointsPage'
import { AccessPointProfilePage } from '@/pages/devices/access-points/profile/AccessPointProfilePage'
import { ProfilePage } from '@/pages/ProfilePage'
import { ClientsPage } from '@/pages/clients/ClientsPage'
import { ClientProfilePage } from '@/pages/clients/profile/ClientProfilePage'
import { PlansPage } from '@/pages/services/plans/PlansPage'
import { RouterProfilePage } from '@/pages/devices/routers/profile/RouterProfilePage'
import { CustomServicesPage } from '@/pages/services/custom-services/CustomServicesPage'
import { PromotionsPage } from '@/pages/services/promotions/PromotionsPage'
import { InstallationTypesPage } from '@/pages/services/installations/InstallationTypesPage'
import { InvoicesPage } from '@/pages/billing/invoices/InvoicesPage'
import { PaymentsPage } from '@/pages/billing/payments/PaymentsPage'
import { ReportsIndexPage } from '@/pages/reports/ReportsIndexPage'
import { RevenueReportPage } from '@/pages/reports/RevenueReportPage'
import { ClientsReportPage } from '@/pages/reports/ClientsReportPage'
import { ContractsReportPage } from '@/pages/reports/ContractsReportPage'
import { ConsumptionReportPage } from '@/pages/reports/ConsumptionReportPage'
import { OverdueReportPage } from '@/pages/reports/OverdueReportPage'
import { NetworkHealthReportPage } from '@/pages/reports/NetworkHealthReportPage'
import { ConnectionsMapPage } from '@/pages/maps/connections/ConnectionsMapPage'
import { NetworkMapWorkspace } from '@/pages/maps/NetworkMapWorkspace'
import { InventoryPage } from '@/pages/inventory/InventoryPage'
import { ProvidersPage } from '@/pages/inventory/ProvidersPage'
import { SettingsPage } from '@/pages/settings/SettingsPage'
import { NotificationsPage } from '@/pages/notifications/NotificationsPage'
import { ToolsIndexPage } from '@/pages/tools/ToolsIndexPage'
import { BurstSimulatorPage } from '@/pages/tools/burst/BurstSimulatorPage'
import { SplitterCalculatorPage } from '@/pages/tools/splitter/SplitterCalculatorPage'
import { UnitConverterPage } from '@/pages/tools/units/UnitConverterPage'
import { Ipv4CalculatorPage } from '@/pages/tools/ipv4/Ipv4CalculatorPage'
import { ScriptGeneratorPage } from '@/pages/tools/scripts/ScriptGeneratorPage'
import { PtpLinkPage } from '@/pages/tools/ptp/PtpLinkPage'
import { OverbookingPage } from '@/pages/tools/overbooking/OverbookingPage'
import { ProrationPage } from '@/pages/tools/proration/ProrationPage'
import { DiagnosticsPage } from '@/pages/tools/diagnostics/DiagnosticsPage'
import { TerrainProfilePage } from '@/pages/tools/terrain/TerrainProfilePage'
import { PcqSimulatorPage } from '@/pages/tools/pcq/PcqSimulatorPage'
import { SpeedTestPage } from '@/pages/tools/speedtest/SpeedTestPage'



const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: 1,
    },
  },
})


function AppContent() {
  const { isAuthenticated } = useAuthStore()
  const location = useLocation()
  // null = consultando; true = sin usuarios (primer arranque)
  const [needsSetup, setNeedsSetup] = useState<boolean | null>(isAuthenticated ? false : null)

  // Al cambiar la sesión, el estado de primer arranque se ajusta durante el render.
  const authChanged = useDepsChanged([isAuthenticated])
  if (authChanged && isAuthenticated) setNeedsSetup(false)

  useEffect(() => {
    if (isAuthenticated) return
    axios
      .get<{ needs_setup: boolean }>('/api/auth/setup-status')
      .then(({ data }) => setNeedsSetup(data.needs_setup))
      .catch(() => setNeedsSetup(false))
  }, [isAuthenticated])

  useEffect(() => {
    // Carga el perfil del usuario si hay token al iniciar la app (solo al montar).
    // Se lee el store aquí, no desde el render, para no re-ejecutar al iniciar sesión.
    const { isAuthenticated: hasSession, fetchMe: loadProfile } = useAuthStore.getState()
    if (hasSession) {
      loadProfile()
    }
  }, [])

  if (needsSetup === null) return null
  if (needsSetup && location.pathname !== '/setup') return <Navigate to="/setup" replace />

  return (
    <Routes>
      {/* Rutas públicas */}
      <Route path="/login" element={<LoginPage />} />
      <Route path="/setup" element={needsSetup ? <SetupPage /> : <Navigate to="/login" replace />} />

      {/* Rutas protegidas */}
      <Route element={<ProtectedRoute />}>
        <Route element={<AppLayout />}>
          <Route path="/" element={<DashboardPage />} />
          {/* Dispositivos */}
          <Route path="/routers" element={<Router />} />
          <Route path="/routers/:id" element={<RouterProfilePage />} />
          <Route path="/load-balancers" element={<LoadBalancerPage />} />
          <Route path="/load-balancers/:id" element={<LoadBalancerProfilePage />} />
          <Route path="/access-points" element={<AccessPointsPage />} />
          <Route path="/access-points/:id" element={<AccessPointProfilePage />} />
          {/* Clientes */}
          <Route path="/clients" element={<ClientsPage />} />
          <Route path="/clients/:id" element={<ClientProfilePage />} />
          {/* Facturación */}
          <Route path="/invoices" element={<InvoicesPage />} />
          <Route path="/payments" element={<PaymentsPage />} />          
          {/* Servicios */}
          <Route path="/plans" element={<PlansPage />} />
          <Route path="/custom-services" element={<CustomServicesPage />} />
          <Route path="/promotions" element={<PromotionsPage />} />
          <Route path="/installation-types" element={<InstallationTypesPage />} />
          {/* Reportes */}
          <Route path="/reports" element={<ReportsIndexPage />} />
          <Route path="/reports/revenue" element={<RevenueReportPage />} />
          <Route path="/reports/clients" element={<ClientsReportPage />} />
          <Route path="/reports/consumption" element={<ConsumptionReportPage />} />
          <Route path="/reports/overdue" element={<OverdueReportPage />} />
          <Route path="/reports/contracts" element={<ContractsReportPage />} />
          <Route path="/reports/network-health" element={<NetworkHealthReportPage />} />
          {/* Mapas */}
          <Route path="/maps/radio" element={<NetworkMapWorkspace initialMedium="radio" initialMode="map" />} />
          <Route path="/maps/fiber" element={<NetworkMapWorkspace initialMedium="fiber" initialMode="map" />} />
          <Route path="/maps/connections" element={<ConnectionsMapPage />} />
          {/* Inventario */}
          <Route path="/inventory" element={<InventoryPage />} />
          <Route path="/providers" element={<ProvidersPage />} />
          {/* Herramientas */}
          <Route path="/tools" element={<ToolsIndexPage />} />
          <Route path="/tools/burst" element={<BurstSimulatorPage />} />
          <Route path="/tools/splitter" element={<SplitterCalculatorPage />} />
          <Route path="/tools/units" element={<UnitConverterPage />} />
          <Route path="/tools/ipv4" element={<Ipv4CalculatorPage />} />
          <Route path="/tools/scripts" element={<ScriptGeneratorPage />} />
          <Route path="/tools/ptp" element={<PtpLinkPage />} />
          <Route path="/tools/overbooking" element={<OverbookingPage />} />
          <Route path="/tools/proration" element={<ProrationPage />} />
          <Route path="/tools/diagnostics" element={<DiagnosticsPage />} />
          <Route path="/tools/terrain" element={<TerrainProfilePage />} />
          <Route path="/tools/pcq" element={<PcqSimulatorPage />} />
          <Route path="/tools/speedtest" element={<SpeedTestPage />} />
          <Route path="/profile" element={<ProfilePage />} />
          <Route path="/notificaciones" element={<NotificationsPage />} />
          <Route path="/alerts" element={<Navigate to="/notificaciones" replace />} />
          <Route path="/settings" element={<SettingsPage />} />
        </Route>
      </Route>

      {/* Redirect raíz */}
      <Route path="/" element={<Navigate to={isAuthenticated ? '/dashboard' : '/login'} replace />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <AppContent />
      </BrowserRouter>
    </QueryClientProvider>
  )
}
