/**
 * LoginPage — Página de inicio de sesión premium con diseño dark.
 */
import { useState, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { Wifi, Eye, EyeOff, Loader2 } from 'lucide-react'
import { useAuthStore } from '@/stores/authStore'
import { getLogoUrl } from '@/lib/utils'
import { usePageBranding } from '@/hooks/usePageBranding'
import { useDepsChanged } from '@/lib/useDepsChanged'
import axios from 'axios'

const BASE_URL = '/api'

interface CompanyPublic {
  name: string
  logo_url: string | null
  use_logo_on_login: boolean
  login_bg_url: string | null
  use_login_bg: boolean
}

const loginSchema = z.object({
  email: z.string().email('Email inválido'),
  password: z.string().min(6, 'Mínimo 6 caracteres'),
})
type LoginForm = z.infer<typeof loginSchema>

// Perfil base inspirado en ráfagas reales de captura RX/TX (alternando piso, flujos medios y picos)
const BASE_BAR_PROFILE = [
  12, 86, 14, 48, 13, 84, 24, 38, 22, 42, 16, 88, 46, 24, 12, 26, 20, 18, 10, 28,
  16, 80, 36, 12, 14, 80, 76, 68, 82, 18, 24, 30, 16, 42, 88, 56, 22, 16, 44, 68,
  66, 90, 12, 28, 14, 92, 14, 54, 94, 78, 70, 86, 15, 62, 88, 92, 82, 24, 36, 74,
]
const ACCENT_BAR_INDICES = new Set([4, 9, 15, 21, 27, 32, 39, 45, 51, 56])

/** Gráfico decorativo de barras animadas simulando captura de tráfico en tiempo real. */
function LiveTrafficBars({ compact = false }: { compact?: boolean }) {
  const barCount = compact ? 36 : BASE_BAR_PROFILE.length
  const [heights, setHeights] = useState<number[]>(() => BASE_BAR_PROFILE.slice(0, barCount))

  // Al cambiar el número de barras se reinicia el perfil (ajuste durante el render).
  const resetBars = useDepsChanged([barCount])
  if (resetBars) setHeights(BASE_BAR_PROFILE.slice(0, barCount))

  useEffect(() => {
    if (typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return
    }

    let tick = 0
    const interval = window.setInterval(() => {
      if (document.hidden) return
      tick += 1

      setHeights((prev) =>
        prev.map((current, idx) => {
          const base = BASE_BAR_PROFILE[(idx + Math.floor(tick / 3)) % BASE_BAR_PROFILE.length]
          const wave = Math.sin(tick * 0.45 - idx * 0.55) * 16 + Math.cos(tick * 0.28 + idx * 0.9) * 10
          const burst = Math.random() > 0.84 ? (Math.random() * 34 + 12) : (Math.random() - 0.5) * 18
          const target = Math.max(10, Math.min(98, base * 0.62 + current * 0.22 + 14 + wave * 0.45 + burst * 0.4))
          return Math.round(target)
        }),
      )
    }, 220)

    return () => window.clearInterval(interval)
  }, [barCount])

  return (
    <div
      aria-hidden="true"
      className={`w-full overflow-hidden select-none pointer-events-none ${compact ? '' : 'max-w-2xl relative z-10'}`}
    >
      <div className={`flex items-end w-full ${compact ? 'gap-[3px] sm:gap-1 h-16 sm:h-20' : 'gap-1 h-32 xl:h-40'}`}>
        {heights.map((h, idx) => {
          const isAccent = ACCENT_BAR_INDICES.has(idx)
          const isPeak = h >= 72
          return (
            <span
              key={idx}
              style={{
                height: `${h}%`,
                opacity: h < 18 ? 0.72 : 0.96,
              }}
              className={`flex-1 min-w-0 rounded-t-[3px] rounded-b-[1px] transition-[height,opacity] duration-200 ease-out ${isAccent
                ? 'bg-gradient-to-b from-pink-300 via-rose-500/85 to-rose-600/20 shadow-[0_0_10px_rgba(244,63,94,0.22)]'
                : isPeak
                  ? 'bg-gradient-to-b from-sky-300 via-brand-400/90 to-brand-600/20 shadow-[0_0_10px_rgba(96,165,250,0.22)]'
                  : 'bg-gradient-to-b from-sky-300/95 via-brand-400/80 to-brand-700/15'
                }`}
            />
          )
        })}
      </div>
    </div>
  )
}

export function LoginPage() {
  const navigate = useNavigate()
  const { login, isLoading } = useAuthStore()
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [company, setCompany] = useState<CompanyPublic | null>(null)

  useEffect(() => {
    axios.get<CompanyPublic>(`${BASE_URL}/company/public`).then(({ data }) => {
      setCompany(data)
    }).catch(() => {
      // falla silenciosa — se usa diseño por defecto
    })
  }, [])

  usePageBranding(company)

  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<LoginForm>({ resolver: zodResolver(loginSchema) })

  const onSubmit = async (data: LoginForm) => {
    setError(null)
    try {
      await login(data.email, data.password)
      navigate('/dashboard', { replace: true })
    } catch (err: unknown) {
      const axiosErr = err as { response?: { data?: { detail?: string } } }
      setError(axiosErr?.response?.data?.detail ?? 'Error al iniciar sesión')
    }
  }

  const showLogo = company?.use_logo_on_login && company?.logo_url
  const showBg = company?.use_login_bg && company?.login_bg_url
  const companyName = company?.name && company.name !== 'Mi ISP' && company.name !== 'Mi WISP'
    ? company.name
    : 'ISP SETUP'

  return (
    <div className="min-h-screen flex bg-surface-200">
      {/* ── Panel izquierdo — branding (60%) ── */}
      <div
        className="hidden lg:flex flex-col justify-between flex-1 p-12 relative overflow-hidden border-r border-border"
        style={showBg
          ? {
            backgroundImage: `url(${getLogoUrl(company!.login_bg_url)})`,
            backgroundSize: 'cover',
            backgroundPosition: 'center',
          }
          : undefined
        }
      >
        {/* Overlay degradado cuando hay imagen de fondo */}
        {showBg && (
          <div className="absolute inset-0 bg-gradient-to-br from-surface-50/80 via-surface-200/60 to-surface-200/80 pointer-events-none" />
        )}

        {/* Degradado por defecto cuando no hay imagen */}
        {!showBg && (
          <div className="absolute inset-0 bg-gradient-to-br from-brand-900/80 via-surface-50 to-surface-200 pointer-events-none" />
        )}

        {/* Glow decorativo */}
        <div className="absolute top-0 left-0 w-96 h-96 bg-brand-600/20 rounded-full blur-3xl -translate-x-1/2 -translate-y-1/2 pointer-events-none" />
        <div className="absolute bottom-0 right-0 w-64 h-64 bg-brand-500/10 rounded-full blur-3xl translate-x-1/4 translate-y-1/4 pointer-events-none" />

        {/* Logo */}
        <div className="flex items-center gap-3 relative z-10">
          <div className="w-10 h-10 bg-brand-600 rounded-xl flex items-center justify-center shadow-lg shadow-brand-600/30 overflow-hidden">
            {showLogo ? (
              <img
                src={getLogoUrl(company!.logo_url)}
                className="w-full h-full object-cover"
                alt="Logo"
              />
            ) : (
              <Wifi className="w-5 h-5 text-white" strokeWidth={2.5} />
            )}
          </div>
          <div>
            <p className="font-bold text-foreground">{companyName}</p>
            <p className="text-xs text-white text-muted-foreground">ISP<span className="font-bold text-red-500">SETUP</span></p>
          </div>
        </div>

        {/* Contenido principal */}
        <div className="relative z-10 space-y-6">
          <div>
            <h1 className="text-4xl font-bold text-foreground leading-tight">
              Gestión centralizada<br />
              <span className="text-brand-400">para tu red ISP</span>
            </h1>
            <p className="mt-4 text-muted-foreground text-sm">
              Administra tu red, clientes y servicios desde un solo lugar.
            </p>
          </div>
        </div>

        {/* Trafico de barras */}
        <LiveTrafficBars />

        <div className="relative z-10 space-y-5">
          <p className="text-xs text-muted-foreground">
            © 2026 {companyName} — Ecuador
          </p>
        </div>
      </div>

      {/* ── Panel derecho — formulario (40%) ── */}
      <div className="w-full lg:w-[40%] flex-shrink-0 flex items-center justify-center px-5 py-8 sm:p-8">
        <div className="w-full max-w-md animate-fade-in">
          {/* Mobile header + tráfico animado */}
          <div className="mb-7 lg:hidden rounded-2xl border border-border/60 bg-gradient-to-br from-brand-950/90 via-surface-50/90 to-surface-200 p-5 space-y-5 relative overflow-hidden">
            <div className="absolute -top-12 -left-12 w-40 h-40 bg-brand-600/20 rounded-full blur-2xl pointer-events-none" />
            <div className="flex items-center gap-3 relative z-10">
              <div className="w-9 h-9 bg-brand-600 rounded-xl flex items-center justify-center shadow-md shadow-brand-600/30 overflow-hidden shrink-0">
                {showLogo ? (
                  <img src={getLogoUrl(company!.logo_url)} className="w-full h-full object-cover" alt="Logo" />
                ) : (
                  <Wifi className="w-4 h-4 text-white" />
                )}
              </div>
              <div className="min-w-0">
                <p className="font-bold text-foreground truncate">{companyName}</p>
                <p className="text-xs text-muted-foreground">ISP<span className="font-bold text-red-500">SETUP</span></p>
              </div>
            </div>

            <div className="relative z-10">
              <LiveTrafficBars compact />
            </div>
          </div>

          <h2 className="text-2xl font-bold text-foreground mb-1">Iniciar sesión</h2>
          <p className="text-muted-foreground text-sm mb-8">
            Ingresa tus credenciales para acceder al panel
          </p>

          <form onSubmit={handleSubmit(onSubmit)} className="space-y-5" id="login-form">
            {/* Email */}
            <div>
              <label htmlFor="email" className="block text-sm font-medium text-foreground mb-1.5">
                Email
              </label>
              <input
                id="email"
                type="email"
                autoComplete="email"
                placeholder="admin@isp.local"
                {...register('email')}
                className="input-field"
              />
              {errors.email && (
                <p className="mt-1.5 text-xs text-destructive">{errors.email.message}</p>
              )}
            </div>

            {/* Password */}
            <div>
              <label htmlFor="password" className="block text-sm font-medium text-foreground mb-1.5">
                Contraseña
              </label>
              <div className="relative">
                <input
                  id="password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  placeholder="••••••••"
                  {...register('password')}
                  className="input-field pr-11"
                />
                <button
                  type="button"
                  id="toggle-password"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
              {errors.password && (
                <p className="mt-1.5 text-xs text-destructive">{errors.password.message}</p>
              )}
            </div>

            {/* Error general */}
            {error && (
              <div className="rounded-lg bg-destructive/10 border border-destructive/30 px-4 py-3">
                <p className="text-sm text-destructive">{error}</p>
              </div>
            )}

            <button
              type="submit"
              id="login-submit"
              disabled={isLoading}
              className="btn-primary w-full justify-center py-3"
            >
              {isLoading && <Loader2 className="w-4 h-4 animate-spin" />}
              {isLoading ? 'Autenticando...' : 'Iniciar sesión'}
            </button>
          </form>
        </div>
      </div>
    </div>
  )
}
