/**
 * Paso 1 del asistente: cuenta del administrador principal.
 */
import { Dispatch, SetStateAction } from 'react'
import { UseFormRegister, FieldErrors } from 'react-hook-form'
import { Eye, EyeOff } from 'lucide-react'
import type { SetupForm } from './setupSchema'
import type { PasswordStrength } from './setupHelpers'
interface StepAdminProps {
  register: UseFormRegister<SetupForm>
  errors: FieldErrors<SetupForm>
  showPassword: boolean
  setShowPassword: Dispatch<SetStateAction<boolean>>
  strength: PasswordStrength
  passwordValue: string
}

export function StepAdmin({ register, errors, showPassword, setShowPassword, strength, passwordValue }: StepAdminProps) {
  return (
      <div className="glass-card p-6 space-y-5 animate-fade-in">
        <div>
          <label htmlFor="name" className="block text-sm font-medium text-foreground mb-1.5">
            Tu nombre completo
          </label>
          <input
            id="name"
            type="text"
            autoComplete="name"
            placeholder="Ej. Carlos Mendoza"
            className="input-field"
            {...register('name')}
          />
          {errors.name && <p className="mt-1.5 text-xs text-destructive">{errors.name.message}</p>}
        </div>

        <div>
          <label htmlFor="email" className="block text-sm font-medium text-foreground mb-1.5">
            Email de acceso
          </label>
          <input
            id="email"
            type="email"
            autoComplete="email"
            placeholder="admin@tu-isp.com"
            className="input-field"
            {...register('email')}
          />
          {errors.email && <p className="mt-1.5 text-xs text-destructive">{errors.email.message}</p>}
        </div>

        <div>
          <label htmlFor="password" className="block text-sm font-medium text-foreground mb-1.5">
            Contraseña
          </label>
          <div className="relative">
            <input
              id="password"
              type={showPassword ? 'text' : 'password'}
              autoComplete="new-password"
              placeholder="Mínimo 8 caracteres"
              className="input-field pr-11"
              {...register('password')}
            />
            <button
              type="button"
              onClick={() => setShowPassword((v) => !v)}
              aria-label={showPassword ? 'Ocultar contraseñas' : 'Mostrar contraseñas'}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors"
            >
              {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>
          {passwordValue && (
            <div className="mt-2 space-y-1">
              <div className="grid grid-cols-4 gap-1.5">
                {[1, 2, 3, 4].map((lvl) => (
                  <div
                    key={lvl}
                    className={`h-1 rounded-full transition-colors ${strength.level >= lvl ? strength.color : 'bg-secondary'
                      }`}
                  />
                ))}
              </div>
              <p className="text-[11px] text-muted-foreground">
                Seguridad: <span className="font-medium text-foreground">{strength.label}</span>
              </p>
            </div>
          )}
          {errors.password && <p className="mt-1.5 text-xs text-destructive">{errors.password.message}</p>}
        </div>

        <div>
          <label htmlFor="confirm" className="block text-sm font-medium text-foreground mb-1.5">
            Confirmar contraseña
          </label>
          <input
            id="confirm"
            type={showPassword ? 'text' : 'password'}
            autoComplete="new-password"
            placeholder="Repite tu contraseña"
            className="input-field"
            {...register('confirm')}
          />
          {errors.confirm && <p className="mt-1.5 text-xs text-destructive">{errors.confirm.message}</p>}
        </div>
      </div>
  )
}
