/**
 * SetupPage — Sign-up del primer arranque: crea el administrador inicial.
 * Solo accesible mientras el sistema no tenga usuarios.
 */
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { Wifi, Eye, EyeOff, Loader2 } from 'lucide-react'
import axios from 'axios'
import { useAuthStore } from '@/stores/authStore'

const setupSchema = z
  .object({
    company_name: z.string().max(120).optional(),
    name: z.string().min(2, 'Mínimo 2 caracteres'),
    email: z.string().email('Email inválido'),
    password: z.string().min(8, 'Mínimo 8 caracteres'),
    confirm: z.string(),
  })
  .refine((d) => d.password === d.confirm, {
    path: ['confirm'],
    message: 'Las contraseñas no coinciden',
  })
type SetupForm = z.infer<typeof setupSchema>

export function SetupPage() {
  const navigate = useNavigate()
  const { completeFirstRun } = useAuthStore()
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<SetupForm>({ resolver: zodResolver(setupSchema) })

  const onSubmit = async (data: SetupForm) => {
    setError(null)
    setSubmitting(true)
    try {
      const { data: tokens } = await axios.post('/api/auth/first-run', {
        name: data.name,
        email: data.email,
        password: data.password,
        company_name: data.company_name || undefined,
      })
      await completeFirstRun(tokens.access_token, tokens.refresh_token)
      navigate('/dashboard', { replace: true })
    } catch (err: unknown) {
      const e = err as { response?: { status?: number; data?: { detail?: unknown } } }
      if (e?.response?.status === 409) {
        navigate('/login', { replace: true })
        return
      }
      const detail = e?.response?.data?.detail
      setError(typeof detail === 'string' ? detail : 'No se pudo crear la cuenta')
    } finally {
      setSubmitting(false)
    }
  }

  const field = (id: keyof SetupForm, label: string, type = 'text', autoComplete?: string) => (
    <div>
      <label htmlFor={id} className="block text-sm font-medium text-foreground mb-1.5">
        {label}
      </label>
      <input
        id={id}
        type={id === 'password' || id === 'confirm' ? (showPassword ? 'text' : 'password') : type}
        autoComplete={autoComplete}
        className="input-field"
        {...register(id)}
      />
      {errors[id] && <p className="mt-1.5 text-xs text-destructive">{errors[id]?.message}</p>}
    </div>
  )

  return (
    <div className="min-h-screen flex items-center justify-center bg-surface-200 p-8">
      <div className="w-full max-w-md animate-fade-in">
        <div className="flex items-center gap-3 mb-8">
          <div className="w-10 h-10 bg-brand-600 rounded-xl flex items-center justify-center shadow-lg shadow-brand-600/30">
            <Wifi className="w-5 h-5 text-white" strokeWidth={2.5} />
          </div>
          <p className="font-bold text-foreground">
            ISP<span className="font-bold text-red-500">SETUP</span>
          </p>
        </div>

        <h2 className="text-2xl font-bold text-foreground mb-1">Configuración inicial</h2>
        <p className="text-muted-foreground text-sm mb-8">
          Crea la cuenta de administrador para empezar a usar el sistema.
        </p>

        <form onSubmit={handleSubmit(onSubmit)} className="space-y-5" id="setup-form">
          {field('company_name', 'Nombre del ISP (opcional)')}
          {field('name', 'Tu nombre', 'text', 'name')}
          {field('email', 'Email', 'email', 'email')}
          {field('password', 'Contraseña', 'password', 'new-password')}
          {field('confirm', 'Confirmar contraseña', 'password', 'new-password')}

          <button
            type="button"
            onClick={() => setShowPassword((v) => !v)}
            className="flex items-center gap-2 text-xs text-muted-foreground hover:text-foreground"
          >
            {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            {showPassword ? 'Ocultar contraseñas' : 'Mostrar contraseñas'}
          </button>

          {error && <p className="text-sm text-destructive">{error}</p>}

          <button type="submit" disabled={submitting} className="btn-primary w-full justify-center py-3">
            {submitting ? <Loader2 className="w-4 h-4 animate-spin mx-auto" /> : 'Crear administrador'}
          </button>
        </form>
      </div>
    </div>
  )
}
