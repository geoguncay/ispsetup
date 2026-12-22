/**
 * AppLayout — Layout principal con sidebar y header.
 */
import React, { useState, useEffect, useCallback, useRef } from 'react'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { LayoutDashboard, Router, Users, UsersRound, LogOut, Menu, X, ChevronDown, Settings, Network, Zap, PlugZap, Building, Receipt, DollarSign, Package, Boxes, Toolbox, Truck, Bell, SlidersHorizontal, TrendingUp, Shuffle, MapPin, Radio, Cable, Globe, BadgePercent, Wrench, Calculator, ChartNoAxesCombined, Cog } from 'lucide-react'
import { useAuthStore } from '@/stores/authStore'
import api from '@/services/api'
import {
  EVENT_CATEGORY_META,
  getAlertFeed,
  getMyBellPreferences,
  markAlertFeedRead,
  updateMyBellPreferences,
  type EventCategory,
} from '@/services/alerts'
import { getDeviceModulesSettings } from '@/services/systemSettings'
import { getLogoUrl, formatDateTime } from '@/lib/utils'
import { usePageBranding } from '@/hooks/usePageBranding'
import { useDateFormat, useTimeFormat } from '@/hooks/useDateFormat'
import { cn } from '@/lib/utils'

interface NavLinkItem {
  to: string
  icon: React.ComponentType<any>
  label: string
}

interface NavGroupItem {
  label: string
  icon: React.ComponentType<any>
  roles?: string[]
  items: NavLinkItem[]
}

type NavItem = (NavLinkItem & { roles?: string[] }) | NavGroupItem

const navItems: NavItem[] = [
  { to: '/', icon: LayoutDashboard, label: 'Dashboard' },
  {
    label: 'Dispositivos',
    icon: Network,
    roles: ['admin', 'technician'],
    items: [
      { to: '/routers', icon: Router, label: 'Routers' },
    ]
  },
  {
    label: 'Suscriptores',
    icon: UsersRound,
    roles: ['admin', 'technician'],
    items: [
      { to: '/clients', icon: Users, label: 'Clientes' },
    ]
  },

  {
    label: 'Facturación',
    icon: Receipt,
    roles: ['admin', 'technician'],
    items: [
      { to: '/payments', icon: DollarSign, label: 'Pagos' },
      { to: '/invoices', icon: Receipt, label: 'Facturas' },
    ]
  },
    {
    label: 'Reportes',
    icon: ChartNoAxesCombined,
    roles: ['admin', 'technician'],
    items: [
      { to: '/reports', icon: TrendingUp, label: 'Reportes' },
    ]
  },
  {
    label: 'Mapas',
    icon: MapPin,
    roles: ['admin', 'technician'],
    items: [
      { to: '/maps/radio', icon: Radio, label: 'Radio' },
      { to: '/maps/fiber', icon: Cable, label: 'Fibra' },
      { to: '/maps/connections', icon: Globe, label: 'Conexiones' },
    ]
  },
  {
    label: 'Servicios',
    icon: PlugZap,
    roles: ['admin', 'technician'],
    items: [
      { to: '/plans', icon: Zap, label: 'Planes' },
      { to: '/promotions', icon: BadgePercent, label: 'Promociones' },
      { to: '/installation-types', icon: Wrench, label: 'Instalaciones' },
      { to: '/custom-services', icon: Cog, label: 'Servicios' },
    ]
  },
  {
    label: 'Inventario',
    icon: Boxes,
    roles: ['admin', 'technician'],
    items: [
      { to: '/inventory', icon: Package, label: 'Stock' },
      { to: '/providers', icon: Truck, label: 'Proveedores' },
    ]
  },
  {
    label: 'Herramientas',
    icon: Toolbox,
    roles: ['admin', 'technician'],
    items: [
      { to: '/tools', icon: Calculator, label: 'Tools' },
    ]
  },
  {
    to: '/settings',
    icon: Settings,
    label: 'Ajustes',
    roles: ['admin']
  },
]

interface Company {
  name: string
  logo_url?: string | null
}

interface SidebarProps {
  mobile?: boolean
  setSidebarOpen: (open: boolean) => void
  company: Company | undefined
  visibleNavItems: NavItem[]
}

function SidebarContent({
  mobile = false,
  setSidebarOpen,
  company,
  visibleNavItems,
}: SidebarProps) {
  return (
    <aside
      className={`
        ${mobile ? 'fixed left-0 top-0 z-50 flex h-dvh w-64 shadow-2xl' : 'hidden lg:flex w-60'}
        flex-col bg-surface-50 border-r border-border
      `}
    >
      {/* Logo */}
      <div className="flex items-center gap-3 px-5 py-5 border-b border-border">
        {company && company.name !== "Mi ISP" ? (
          <>
            <div className="w-8 h-8 rounded-lg flex items-center justify-center overflow-hidden bg-brand-600 shadow-lg shadow-brand-600/30 flex-shrink-0">
              {company.logo_url ? (
                <img src={getLogoUrl(company.logo_url)} className="w-full h-full object-cover" alt="Logo" />
              ) : (
                <Building className="w-4 h-4 text-white" strokeWidth={2.5} />
              )}
            </div>
            <div className="flex-1 min-w-0">
              <p className="font-bold text-foreground text-sm truncate">{company.name}</p>
            </div>
          </>
        ) : (
          <>
            <div className="w-8 h-8 bg-brand-600 rounded-lg flex items-center justify-center shadow-lg shadow-brand-600/30 flex-shrink-0">
              <Network className="w-4 h-4 text-white" strokeWidth={2.5} />
            </div>
            <div className="flex-1 min-w-0">
              <p className="font-bold text-foreground text-sm truncate">ISP SETUP</p>
            </div>
          </>
        )}
        {mobile && (
          <button
            onClick={() => setSidebarOpen(false)}
            className="text-muted-foreground hover:text-foreground"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Navigation — lista plana con encabezados de sección (sin desplegables) */}
      <nav className="min-h-0 flex-1 p-3 space-y-0.5 overflow-y-auto overscroll-contain">
        {visibleNavItems
          .filter(item => 'items' in item || item.label !== 'Ajustes')
          .map((item) => {
            if ('items' in item) {
              const Icon = item.icon
              return (
                <div key={item.label} className="pt-3 first:pt-0">
                  <p className="flex items-center gap-2 px-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground/70 select-none">
                    <Icon className="w-3.5 h-3.5 flex-shrink-0" />
                    <span>{item.label}</span>
                  </p>
                  <div className="space-y-0.5">
                    {item.items.map((sub) => (
                      <NavLink
                        key={sub.to}
                        to={sub.to}
                        end={sub.to === '/maps'}
                        id={`nav-${sub.label.toLowerCase()}`}
                        onClick={() => setSidebarOpen(false)}
                        className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}
                      >
                        <sub.icon className="w-4 h-4 flex-shrink-0" />
                        <span>{sub.label}</span>
                      </NavLink>
                    ))}
                  </div>
                </div>
              )
            }

            const Icon = item.icon
            return (
              <NavLink
                key={item.to}
                to={item.to}
                id={`nav-${item.label.toLowerCase()}`}
                onClick={() => setSidebarOpen(false)}
                className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}
              >
                <Icon className="w-4 h-4 flex-shrink-0" />
                <span>{item.label}</span>
              </NavLink>
            )
          })}
      </nav>

      {/* Ajustes pinned at bottom */}
      {visibleNavItems.some(item => !('items' in item) && item.label === 'Ajustes') && (
        <div className="p-3 border-t border-border">
          <NavLink
            to="/settings"
            id="nav-ajustes"
            onClick={() => setSidebarOpen(false)}
            className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}
          >
            <Settings className="w-4 h-4 flex-shrink-0" />
            <span>Ajustes</span>
          </NavLink>
        </div>
      )}
    </aside>
  )
}

export function AppLayout() {
  const { user, logout } = useAuthStore()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const location = useLocation()
  const isFullBleed = location.pathname === '/maps' || location.pathname.startsWith('/maps/')
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [profileOpen, setProfileOpen] = useState(false)
  const [notificationsOpen, setNotificationsOpen] = useState(false)
  const [bellFilterOpen, setBellFilterOpen] = useState(false)
  const profileRef = useRef<HTMLDivElement>(null)
  const notificationsRef = useRef<HTMLDivElement>(null)

  const { data: bellPrefs } = useQuery({
    queryKey: ['my-bell-preferences'],
    queryFn: getMyBellPreferences,
    enabled: notificationsOpen,
  })

  const updateBellPrefsMutation = useMutation({
    mutationFn: updateMyBellPreferences,
    onSuccess: (updated) => {
      queryClient.setQueryData(['my-bell-preferences'], updated)
      queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] })
    },
  })

  const toggleBellCategory = (cat: EventCategory) => {
    const current = bellPrefs?.muted_categories ?? []
    const muted = current.includes(cat) ? current.filter((c) => c !== cat) : [...current, cat]
    updateBellPrefsMutation.mutate({
      muted_categories: muted,
      muted_events: bellPrefs?.muted_events ?? [],
    })
  }

  // Feed de la campana: eventos visibles para el usuario; el contador son los no leídos.
  const { data: feed } = useQuery({
    queryKey: ['alert-feed', 8],
    queryFn: () => getAlertFeed(8),
    refetchInterval: 30_000,
  })
  const feedItems = feed?.items ?? []
  const unreadCount = feed?.unread_count ?? 0
  const dateFormat = useDateFormat()
  const timeFormat = useTimeFormat()
  // Qué estaba no leído al abrir la campana (para resaltarlo durante esa apertura).
  const [bellUnread, setBellUnread] = useState<Set<string>>(new Set())
  const markReadMutation = useMutation({
    mutationFn: markAlertFeedRead,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['alert-feed'] }),
  })
  const toggleBell = () => {
    if (notificationsOpen) {
      setNotificationsOpen(false)
      return
    }
    setBellUnread(new Set(feedItems.filter((a) => a.unread).map((a) => a.id)))
    setNotificationsOpen(true)
    if (unreadCount > 0) markReadMutation.mutate()
  }

  // Bloquea el scroll del documento mientras el shell está montado (ver body.app-shell en index.css).
  useEffect(() => {
    document.body.classList.add('app-shell')
    return () => document.body.classList.remove('app-shell')
  }, [])

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (profileRef.current && !profileRef.current.contains(e.target as Node)) {
        setProfileOpen(false)
      }
      if (notificationsRef.current && !notificationsRef.current.contains(e.target as Node)) {
        setNotificationsOpen(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  const { data: company } = useQuery({
    queryKey: ['company'],
    queryFn: async () => {
      const { data } = await api.get('/company')
      return data
    },
    staleTime: 5 * 60 * 1000,
  })

  const { data: deviceModules } = useQuery({
    queryKey: ['device-modules-settings'],
    queryFn: getDeviceModulesSettings,
    staleTime: 60 * 1000,
  })

  usePageBranding(company)

  const handleLogout = useCallback(async () => {
    await logout()
    navigate('/login')
  }, [logout, navigate])

  useEffect(() => {
    if (!user || !user.inactivity_timeout || user.inactivity_timeout <= 0) {
      return
    }

    const timeoutMs = user.inactivity_timeout * 60 * 1000
    let timerId: ReturnType<typeof setTimeout> | undefined

    const resetTimer = () => {
      if (timerId) clearTimeout(timerId)
      timerId = setTimeout(() => {
        handleLogout()
      }, timeoutMs)
    }

    resetTimer()

    const events = ['mousedown', 'keydown', 'scroll', 'touchstart', 'mousemove']
    events.forEach((event) => {
      window.addEventListener(event, resetTimer)
    })

    return () => {
      if (timerId) clearTimeout(timerId)
      events.forEach((event) => {
        window.removeEventListener(event, resetTimer)
      })
    }
  }, [user, handleLogout])

  const visibleNavItems = navItems
    .filter((item) => !item.roles || (user && item.roles.includes(user.role)))
    .map((item) => {
      if ('items' in item && item.label === 'Dispositivos') {
        const dynamicItems = [...item.items]
        if (deviceModules?.devices_load_balancers_enabled) {
          dynamicItems.push({ to: '/load-balancers', icon: Shuffle, label: 'Balanceadores' })
        }
        if (deviceModules?.devices_aps_enabled) {
          dynamicItems.push({ to: '/access-points', icon: Radio, label: 'APs' })
        }
        return { ...item, items: dynamicItems }
      }
      return item
    })

  const sidebarProps: Omit<SidebarProps, 'mobile'> = {
    setSidebarOpen,
    company,
    visibleNavItems,
  }

  return (
    <div className="flex h-dvh w-full overflow-hidden overscroll-none">
      {/* Sidebar desktop */}
      <SidebarContent {...sidebarProps} />

      {/* Sidebar mobile overlay */}
      {sidebarOpen && (
        <>
          <div
            className="fixed inset-0 z-40 bg-black/60 backdrop-blur-sm lg:hidden"
            onClick={() => setSidebarOpen(false)}
          />
          <SidebarContent mobile {...sidebarProps} />
        </>
      )}

      {/* Main content */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Header */}
        <header
          className="flex w-full min-w-0 items-center gap-4 border-b border-border bg-surface-100 py-3"
          style={{
            paddingLeft: 'max(1rem, env(safe-area-inset-left))',
            paddingRight: 'max(1rem, env(safe-area-inset-right))',
          }}
        >
          <button
            id="sidebar-toggle"
            onClick={() => setSidebarOpen(true)}
            className="text-muted-foreground hover:text-foreground lg:hidden"
          >
            <Menu className="w-5 h-5" />
          </button>

          <div className="flex-1" />

          <div className="flex items-center gap-1">
            {/* Notifications bell */}
            <div ref={notificationsRef} className="relative">
              <button
                type="button"
                onClick={toggleBell}
                className="p-2 rounded-lg text-muted-foreground hover:text-foreground hover:bg-secondary/40 transition-colors"
                title="Notificaciones"
              >
                <Bell className="w-4 h-4" />
                {unreadCount > 0 && (
                  <span className="absolute -top-0.5 -right-0.5 min-w-4 h-4 px-1 rounded-full bg-red-500 text-white text-[10px] font-bold flex items-center justify-center">
                    {unreadCount > 9 ? '9+' : unreadCount}
                  </span>
                )}
              </button>
              {notificationsOpen && (
                <div className="absolute right-0 top-full mt-1 w-80 max-w-[calc(100vw-2rem)] bg-surface-50 border border-border rounded-xl shadow-lg z-50">
                  <div className="p-3 border-b border-border flex items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-foreground">
                      {bellFilterOpen ? 'Qué mostrar en mi campana' : 'Notificaciones'}
                    </h3>
                    <button
                      type="button"
                      onClick={() => setBellFilterOpen((v) => !v)}
                      className={cn(
                        'p-1.5 rounded-lg text-xs transition-colors',
                        bellFilterOpen
                          ? 'bg-brand-500/15 text-brand-400'
                          : 'text-muted-foreground hover:text-foreground hover:bg-secondary/50',
                      )}
                      title="Filtrar categorías en mi campana"
                    >
                      <SlidersHorizontal className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {bellFilterOpen ? (
                    <div className="p-3 space-y-2">
                      <p className="text-[11px] text-muted-foreground">
                        Activa o silencia las categorías visibles en tu campana personal de ISPSETUP:
                      </p>
                      {(Object.keys(EVENT_CATEGORY_META) as EventCategory[]).map((cat) => {
                        const active = !(bellPrefs?.muted_categories ?? []).includes(cat)
                        return (
                          <button
                            key={cat}
                            type="button"
                            onClick={() => toggleBellCategory(cat)}
                            className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg border border-border/50 bg-secondary/20 hover:bg-secondary/40 text-left transition-colors"
                          >
                            <span className="text-xs font-medium text-foreground">
                              {EVENT_CATEGORY_META[cat].label}
                            </span>
                            <span
                              className={cn(
                                'text-[10px] font-semibold px-2 py-0.5 rounded-full',
                                active ? 'bg-emerald-500/15 text-emerald-400' : 'bg-secondary text-muted-foreground',
                              )}
                            >
                              {active ? 'Activa' : 'Silenciada'}
                            </span>
                          </button>
                        )
                      })}
                    </div>
                  ) : feedItems.length === 0 ? (
                    <div className="py-8 text-sm text-muted-foreground text-center">
                      No hay notificaciones
                    </div>
                  ) : (
                    <ul className="max-h-80 overflow-y-auto py-1">
                      {feedItems.map((a) => {
                        const fresh = bellUnread.has(a.id)
                        return (
                          <li key={a.id}>
                            <button
                              type="button"
                              onClick={() => {
                                setNotificationsOpen(false)
                                navigate('/notificaciones')
                              }}
                              className={cn(
                                'w-full flex items-start gap-3 px-3 py-2.5 text-left hover:bg-secondary/40 transition-colors',
                                fresh && 'bg-brand-500/5',
                              )}
                            >
                              <span
                                className={cn(
                                  'mt-1.5 w-2 h-2 rounded-full flex-shrink-0',
                                  a.resolved_at && 'bg-emerald-500',
                                  !a.resolved_at && a.severity === 'critical' && 'bg-red-500',
                                  !a.resolved_at && a.severity === 'warning' && 'bg-amber-500',
                                  !a.resolved_at && a.severity === 'info' && 'bg-sky-500',
                                )}
                              />
                              <span className="min-w-0 flex-1">
                                <span className={cn('block text-sm text-foreground', fresh && 'font-semibold')}>{a.title}</span>
                                <span className="block text-xs text-muted-foreground truncate">
                                  {a.entity_name} · {a.resolved_at ? 'recuperado' : 'activa'}
                                </span>
                              </span>
                              <span className="text-[10px] text-muted-foreground whitespace-nowrap">
                                {formatDateTime(a.started_at, dateFormat, timeFormat)}
                              </span>
                            </button>
                          </li>
                        )
                      })}
                    </ul>
                  )}

                  <div className="border-t border-border flex divide-x divide-border">
                    {(user?.role === 'admin' || user?.role === 'technician') && (
                      <button
                        type="button"
                        onClick={() => {
                          setNotificationsOpen(false)
                          setBellFilterOpen(false)
                          navigate('/notificaciones')
                        }}
                        className="flex-1 px-3 py-2.5 text-xs font-medium text-brand-400 hover:bg-secondary/40 transition-colors rounded-bl-xl last:rounded-br-xl"
                      >
                        Centro de notificaciones
                      </button>
                    )}
                    {user?.role === 'admin' && (
                      <button
                        type="button"
                        onClick={() => {
                          setNotificationsOpen(false)
                          setBellFilterOpen(false)
                          navigate('/settings?tab=notifications_alerts')
                        }}
                        className="flex-1 px-3 py-2.5 text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-secondary/40 transition-colors rounded-br-xl"
                      >
                        Eventos y canales
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
            {/* Separator */}
            <div className="w-px h-6 bg-border bg-gray-600" />

            {/* Profile dropdown */}
            <div ref={profileRef} className="relative">
              <button
                type="button"
                id="profile-btn"
                onClick={() => setProfileOpen(prev => !prev)}
                className="flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-secondary/40 transition-colors"
              >
                <div className="w-7 h-7 rounded-full flex-shrink-0 overflow-hidden">
                  {user?.avatar_url ? (
                    <img
                      src={getLogoUrl(user.avatar_url)}
                      className="w-full h-full object-cover"
                      alt="Avatar"
                    />
                  ) : (
                    <div className={`w-full h-full flex items-center justify-center ${user?.role === 'admin' ? 'bg-brand-700' : user?.role === 'technician' ? 'bg-emerald-600' : 'bg-slate-600'}`}>
                      <span className="text-xs font-bold text-white uppercase">
                        {user?.name?.[0] ?? '?'}
                      </span>
                    </div>
                  )}
                </div>
                <ChevronDown className={`w-3.5 h-3.5 text-muted-foreground transition-transform duration-200 ${profileOpen ? 'rotate-180' : ''}`} />
              </button>
              {profileOpen && (
                <div className="absolute right-0 top-full mt-1 w-52 bg-surface-50 border border-border rounded-xl shadow-lg z-50">
                  <div className="p-1.5 space-y-0.5">
                    <NavLink
                      to="/profile"
                      onClick={() => setProfileOpen(false)}
                      className={({ isActive }) => `flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm text-muted-foreground hover:text-foreground hover:bg-secondary/40 transition-colors ${isActive ? 'text-primary bg-primary/10' : ''}`}
                    >
                      <Settings className="w-3.5 h-3.5" />
                      <span>Perfil</span>
                    </NavLink>
                    <button
                      type="button"
                      id="logout-btn"
                      onClick={() => { setProfileOpen(false); handleLogout() }}
                      className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm text-muted-foreground hover:text-destructive hover:bg-destructive/5 transition-colors"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      <span>Cerrar sesión</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </header>

        {/* Page content */}
        <main className={isFullBleed ? 'flex-1 min-h-0 overflow-hidden p-0' : 'flex-1 overflow-x-hidden overflow-y-auto overscroll-contain p-6'}>
          {isFullBleed ? (
            <div className="h-full w-full min-h-0 min-w-0">
              <Outlet />
            </div>
          ) : (
            <div className="w-full max-w-screen-2xl min-w-0 mx-auto overflow-x-hidden">
              <Outlet />
            </div>
          )}
        </main>
      </div>
    </div>
  )
}
