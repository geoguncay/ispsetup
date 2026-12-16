/**
 * CustomServicesPage — Servicios adicionales (antes "Personalizado"): adicionales mensuales, cargos
 * únicos y alquiler de equipos, con impuesto propio y código de producto para el SRI.
 *
 * La instalación tiene su propio catálogo (Servicios → Instalaciones).
 */
import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { RefreshCw, Trash2, Edit2, Package, PlusCircle, Users, Wrench } from 'lucide-react'
import { Link } from 'react-router-dom'
import { useForm, type Resolver } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import api from '@/services/api'
import { useAuthStore } from '@/stores/authStore'
import { getFiscalSettings } from '@/services/systemSettings'
import { computePriceBreakdown } from '@/lib/pricing'
import { effectiveTaxRate } from '@/lib/plans'
import { Badge, Checkbox, ConfirmDelete, ErrorBox, Field, FilterChips, FormActions, Modal, type BadgeTone } from '../shared'
import { apiError } from '../format'
import { ApplyChangeDialog } from '../changes/ApplyChangeDialog'
import { OpenChangeNote } from '../changes/OpenChangeNote'
import { invalidateChanges, scheduledChanges, useCancelChange, useOpenChanges, type ApplyOptions } from '../changes/changes'

type Category = 'addon' | 'one_time' | 'equipment_rental'

interface CustomService {
  id: string
  name: string
  price: number
  price_includes_tax?: boolean
  description?: string | null
  category: Category
  recurring: boolean
  tax_rate: number | null
  sri_code: string | null
  active: boolean
  clients_count: number
}

const CATEGORY_LABELS: Record<Category, string> = {
  addon: 'Adicional mensual',
  one_time: 'Cargo único',
  equipment_rental: 'Alquiler de equipo',
}
const CATEGORY_HINTS: Record<Category, string> = {
  addon: 'Se cobra cada mes junto al plan (IP fija, TV, extensor).',
  one_time: 'Se cobra una sola vez en la próxima factura (visita técnica, cambio de equipo).',
  equipment_rental: 'Se cobra cada mes mientras el cliente tenga el equipo.',
}
const CATEGORY_TONES: Record<Category, BadgeTone> = { addon: 'blue', one_time: 'purple', equipment_rental: 'amber' }

const emptyToNull = (value: unknown) => (value === '' || value == null ? null : value)

const serviceSchema = z.object({
  name: z.string().min(2, 'Mínimo 2 caracteres').max(120),
  description: z.string().max(255).optional().or(z.literal('')),
  price: z.coerce.number().min(0.01, 'Mínimo $0.01'),
  price_includes_tax: z.boolean().default(true),
  category: z.enum(['addon', 'one_time', 'equipment_rental']),
  tax_rate: z.preprocess(
    (v) => (v === '' || v == null || Number.isNaN(Number(v)) ? null : Number(v)),
    z.number().min(0, 'Entre 0 y 100').max(100, 'Entre 0 y 100').nullable(),
  ),
  sri_code: z.preprocess(emptyToNull, z.string().max(25).nullable()),
  active: z.boolean().default(true),
})

type ServiceFormData = z.infer<typeof serviceSchema>
type Filter = 'all' | Category

export function CustomServicesPage() {
  const isAdmin = useAuthStore((s) => s.user?.role === 'admin')
  const queryClient = useQueryClient()

  const [dialogOpen, setDialogOpen] = useState(false)
  const [editingService, setEditingService] = useState<CustomService | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<CustomService | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [deleteErrorMessage, setDeleteErrorMessage] = useState<string | null>(null)
  const [filter, setFilter] = useState<Filter>('all')
  // Edición del precio de un servicio que tienen clientes: se pregunta cuándo aplicarla.
  const [applyRequest, setApplyRequest] = useState<{ data: ServiceFormData; changes: Record<string, unknown> } | null>(null)
  const [applyError, setApplyError] = useState<string | null>(null)

  const { data: services = [], isLoading } = useQuery<CustomService[]>({
    queryKey: ['custom-services'],
    queryFn: async () => (await api.get('/custom-services')).data,
  })

  const { data: fiscalSettings } = useQuery({ queryKey: ['fiscal-settings'], queryFn: getFiscalSettings })
  const globalRate = fiscalSettings?.fiscal_tax_rate ?? 0
  const taxName = fiscalSettings?.fiscal_tax_name || 'IVA'

  const { register, handleSubmit, reset, watch, formState: { errors } } = useForm<ServiceFormData>({
    resolver: zodResolver(serviceSchema) as unknown as Resolver<ServiceFormData>,
  })

  const watchCategory = (watch('category') ?? 'addon') as Category
  const watchRate = watch('tax_rate') as unknown
  const formRate = watchRate === '' || watchRate == null || Number.isNaN(Number(watchRate)) ? globalRate : Number(watchRate)
  const priceMode = watch('price_includes_tax') === false ? 'excluded' : 'included'
  const priceBreakdown = computePriceBreakdown(Number(watch('price')) || 0, formRate, priceMode)

  const { data: openChanges = [] } = useOpenChanges('service', isAdmin)
  const cancelChange = useCancelChange('service')

  const saveMutation = useMutation({
    mutationFn: async ({ data, options }: { data: ServiceFormData; options?: ApplyOptions }) => {
      if (editingService) await api.put(`/custom-services/${editingService.id}`, { ...data, ...options })
      else await api.post('/custom-services', data)
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['custom-services'] })
      queryClient.invalidateQueries({ queryKey: ['custom-services-form'] })
      invalidateChanges(queryClient, 'service')
      setDialogOpen(false)
      setApplyRequest(null)
      setEditingService(null)
    },
    onError: (err, variables) => {
      const message = apiError(err, 'Error al guardar el servicio')
      if (variables.options) setApplyError(message)
      else setErrorMessage(message)
    },
  })

  const submitService = (data: ServiceFormData) => {
    if (editingService && editingService.clients_count > 0) {
      const changes = scheduledChanges('service', editingService as unknown as Record<string, unknown>, data)
      if (changes) {
        setApplyError(null)
        setApplyRequest({ data, changes })
        return
      }
    }
    saveMutation.mutate({ data })
  }

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => { await api.delete(`/custom-services/${id}`) },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['custom-services'] })
      setConfirmDelete(null)
      setDeleteErrorMessage(null)
    },
    onError: (err) => setDeleteErrorMessage(apiError(err, 'No se puede eliminar este servicio')),
  })

  const openDialog = (service: CustomService | null) => {
    setEditingService(service)
    setErrorMessage(null)
    reset(service ? {
      name: service.name,
      description: service.description || '',
      price: service.price,
      price_includes_tax: service.price_includes_tax !== false,
      category: service.category,
      tax_rate: service.tax_rate,
      sri_code: service.sri_code,
      active: service.active,
    } : {
      name: '', description: '', price: 10.0, price_includes_tax: true, category: 'addon',
      tax_rate: null, sri_code: null, active: true,
    })
    setDialogOpen(true)
  }

  const counts: Record<Filter, number> = {
    all: services.length,
    addon: services.filter((s) => s.category === 'addon').length,
    one_time: services.filter((s) => s.category === 'one_time').length,
    equipment_rental: services.filter((s) => s.category === 'equipment_rental').length,
  }
  const visible = filter === 'all' ? services : services.filter((s) => s.category === filter)
  const looksLikeInstallation = services.some((s) => s.category === 'one_time' && /instal/i.test(s.name))

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-64 gap-3 text-muted-foreground">
        <RefreshCw className="w-5 h-5 animate-spin text-primary" />
        <span>Cargando servicios...</span>
      </div>
    )
  }

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="sm:text-2xl font-bold text-foreground flex items-center gap-2">
            <Package className="w-6 h-6 text-cyan-400" />
            Servicios adicionales
          </h1>
          <p className="text-xs text-muted-foreground mt-1">Lo que se suma al plan: adicionales mensuales, cargos únicos y alquiler de equipos.</p>
        </div>
        {isAdmin && (
          <button onClick={() => openDialog(null)} className="btn-primary w-full sm:w-auto justify-center">
            <PlusCircle className="w-4 h-4" />
            Agregar servicio
          </button>
        )}
      </div>

      {looksLikeInstallation && (
        <div className="flex items-start gap-2 rounded-lg border border-cyan-500/30 bg-cyan-500/10 p-3 text-xs text-cyan-300">
          <Wrench className="w-4 h-4 shrink-0 mt-0.5" />
          <span>
            Hay cargos únicos de instalación en este catálogo. Las instalaciones ahora tienen su propio catálogo, con
            permanencia y cargo por cancelación: <Link to="/installation-types" className="underline">Servicios → Instalaciones</Link>.
            Los existentes se migrarán más adelante; mientras tanto siguen facturándose como hoy.
          </span>
        </div>
      )}

      {services.length > 0 && (
        <FilterChips
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: 'Todos', count: counts.all },
            { value: 'addon', label: 'Adicionales mensuales', count: counts.addon },
            { value: 'one_time', label: 'Cargos únicos', count: counts.one_time },
            { value: 'equipment_rental', label: 'Alquiler de equipos', count: counts.equipment_rental },
          ]}
        />
      )}

      {services.length === 0 ? (
        <div className="glass-card p-12 text-center">
          <Package className="w-12 h-12 text-muted-foreground mx-auto mb-4" />
          <h3 className="text-lg font-semibold text-foreground mb-2">Sin servicios registrados</h3>
          <p className="text-muted-foreground text-sm mb-6">Agrega tu primer servicio (ej: IP fija, alquiler de router, visita técnica).</p>
          {isAdmin && (
            <button onClick={() => openDialog(null)} className="btn-primary mx-auto">
              <PlusCircle className="w-4 h-4" />
              Agregar primer servicio
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {visible.map((service) => {
            const rate = effectiveTaxRate(service, globalRate)
            const mode = service.price_includes_tax === false ? 'excluded' : 'included'
            const b = computePriceBreakdown(service.price, rate, mode)
            return (
              <div key={service.id} className={`glass-card relative overflow-hidden flex flex-col justify-between ${service.active ? '' : 'opacity-60'}`}>
                <div className="h-[3px] w-full bg-gradient-to-r from-purple-500 to-purple-400/40" />
                <div className="p-5">
                  <div className="flex items-start justify-between mb-3">
                    <div className="min-w-0">
                      <h3 className="text-base font-semibold text-foreground truncate leading-tight">{service.name}</h3>
                      <div className="flex flex-wrap items-center gap-1 mt-1">
                        <Badge tone={CATEGORY_TONES[service.category]}>{CATEGORY_LABELS[service.category]}</Badge>
                        {!service.active && <Badge tone="slate">Inactivo</Badge>}
                        {service.sri_code && <Badge tone="slate" title="Código de producto (SRI)">{service.sri_code}</Badge>}
                      </div>
                    </div>
                    <div className="text-right shrink-0 pl-2">
                      <div className="text-xl font-bold text-purple-400 font-mono leading-none">${b.total.toFixed(2)}</div>
                      <div className="text-[10px] text-muted-foreground font-mono mt-1">
                        {mode === 'excluded' ? `$${b.subtotal.toFixed(2)} + ${rate}% ${taxName}` : `${taxName} ${rate}% incluido`}
                      </div>
                      <div className="text-[10px] text-muted-foreground mt-0.5">{service.recurring ? '/mes' : '/pago único'}</div>
                    </div>
                  </div>
                  <p className="text-xs text-muted-foreground line-clamp-2 min-h-[32px]">{service.description || 'Sin descripción.'}</p>
                  <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground mt-2">
                    <Users className="w-3.5 h-3.5" />
                    {service.clients_count ? `${service.clients_count} cliente(s) lo tienen` : 'Ningún cliente lo tiene'}
                  </p>
                  {openChanges.filter((c) => c.custom_service_id === service.id).map((c) => (
                    <div key={c.id} className="mt-3">
                      <OpenChangeNote
                        change={c}
                        canCancel={isAdmin}
                        cancelling={cancelChange.isPending && cancelChange.variables === c.id}
                        onCancel={() => cancelChange.mutate(c.id)}
                      />
                    </div>
                  ))}
                </div>
                {isAdmin && (
                  <div className="flex items-center justify-end gap-2 border-t border-border/50 px-5 py-3">
                    <button onClick={() => openDialog(service)} className="btn-secondary py-1.5 px-3 text-xs"><Edit2 className="w-3.5 h-3.5" />Editar</button>
                    <button onClick={() => { setConfirmDelete(service); setDeleteErrorMessage(null) }} className="btn-destructive py-1.5 px-3 text-xs"><Trash2 className="w-3.5 h-3.5" />Eliminar</button>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {applyRequest && editingService && (
        <ApplyChangeDialog
          target="service"
          targetId={editingService.id}
          targetName={editingService.name}
          oldValues={editingService as unknown as Record<string, unknown>}
          newValues={applyRequest.changes}
          pending={saveMutation.isPending}
          error={applyError}
          onCancel={() => setApplyRequest(null)}
          onConfirm={(options) => saveMutation.mutate({ data: applyRequest.data, options })}
        />
      )}

      {dialogOpen && (
        <Modal title={editingService ? `Editar: ${editingService.name}` : 'Agregar servicio'} onClose={() => setDialogOpen(false)} size="md">
          <form onSubmit={handleSubmit(submitService)} className="p-5 space-y-4">
            <ErrorBox message={errorMessage} />
            <Field label="Nombre del servicio *" error={errors.name?.message}>
              <input type="text" placeholder="IP fija" {...register('name')} className="input-field" />
            </Field>
            <Field label="Descripción" error={errors.description?.message}>
              <textarea {...register('description')} rows={2} className="input-field resize-none py-2 text-sm" />
            </Field>
            <Field label="Categoría" hint={CATEGORY_HINTS[watchCategory]}>
              <select {...register('category')} className="input-field text-sm cursor-pointer">
                <option value="addon">Adicional mensual</option>
                <option value="one_time">Cargo único</option>
                <option value="equipment_rental">Alquiler de equipo</option>
              </select>
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Precio ($ USD) *" error={errors.price?.message}>
                <input type="number" step="0.01" {...register('price')} className="input-field font-mono text-sm" />
                <Checkbox {...register('price_includes_tax')} label="El precio ya incluye el impuesto" />
              </Field>
              <Field label="Precio total">
                <div className="input-field font-mono text-sm flex items-center justify-between bg-secondary/40 cursor-default select-none">
                  <span className="text-foreground">${priceBreakdown.total.toFixed(2)}</span>
                  <span className="text-[10px] text-muted-foreground">{formRate}% {taxName}</span>
                </div>
              </Field>
              <Field label={`Tasa de ${taxName} propia (%)`} error={errors.tax_rate?.message} hint={`Vacío: tasa global (${globalRate}%).`}>
                <input type="number" step="0.01" placeholder={`Global: ${globalRate}`} {...register('tax_rate')} className="input-field font-mono text-sm" />
              </Field>
              <Field label="Código de producto (SRI)" error={errors.sri_code?.message}>
                <input type="text" {...register('sri_code')} className="input-field font-mono text-sm" placeholder="Opcional" />
              </Field>
            </div>
            <Checkbox {...register('active')} label="Activo" hint="Los inactivos no se ofrecen al registrar clientes." />
            <FormActions pending={saveMutation.isPending} submitLabel={editingService ? 'Guardar cambios' : 'Agregar servicio'} onCancel={() => setDialogOpen(false)} />
          </form>
        </Modal>
      )}

      {confirmDelete && (
        <ConfirmDelete
          title="¿Eliminar servicio?"
          message={confirmDelete.clients_count
            ? `Lo tienen ${confirmDelete.clients_count} cliente(s): primero quítalo de esos clientes.`
            : 'Esta acción no se puede deshacer y borrará el servicio del catálogo.'}
          error={deleteErrorMessage}
          pending={deleteMutation.isPending}
          onCancel={() => { setConfirmDelete(null); setDeleteErrorMessage(null) }}
          onConfirm={() => deleteMutation.mutate(confirmDelete.id)}
        />
      )}
    </div>
  )
}
