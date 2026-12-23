import { apiDetail, errorMessage } from '@/lib/apiError'
/**
 * InvoiceCreateDialog — Modal premium para emitir facturas manuales a clientes.
 */
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { X, Loader2, Receipt, User, AlertCircle, CheckCircle2, RefreshCw } from 'lucide-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import api from '@/services/api'
import { getBillingDueDateSettings } from '@/services/systemSettings'
import { computeSuggestedDueDate, formatDateInput, resolveDueTimeSuffix } from '@/lib/dueDate'
import { useDepsChanged } from '@/lib/useDepsChanged'

interface InvoiceCreateDialogProps {
  isOpen: boolean
  onClose: () => void
  initialTab?: 'manual' | 'mensual'
  preselectedClientId?: string
  preselectedClientName?: string
  preselectedClientCedula?: string
  onSuccess?: () => void
}

interface FormPlan {
  id: string
  name: string
  price: number
}

interface FormCustomService {
  id: string
  name: string
  price: number
  active: boolean
}

export function InvoiceCreateDialog({
  isOpen,
  onClose,
  initialTab = 'manual',
  preselectedClientId,
  preselectedClientName,
  preselectedClientCedula,
  onSuccess,
}: InvoiceCreateDialogProps) {
  const queryClient = useQueryClient()

  // Tab state
  const [activeTab, setActiveTab] = useState<'manual' | 'mensual'>(initialTab)

  // Form states
  const [clientId, setClientId] = useState('')
  const [clientSearch, setClientSearch] = useState('')
  const [selectedPlanId, setSelectedPlanId] = useState('')
  const [baseSelection, setBaseSelection] = useState('') // "" | `plan:<id>` | `service:<id>`
  const [amount, setAmount] = useState('')
  const [concept, setConcept] = useState('')
  const [period, setPeriod] = useState('')
  const [dueDate, setDueDate] = useState('')
  const [dueDateTouched, setDueDateTouched] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [showDropdown, setShowDropdown] = useState(false)

  // Monthly Billing Trigger states
  const [generating, setGenerating] = useState(false)
  const [genSuccessMsg, setGenSuccessMsg] = useState<string | null>(null)

  const todayStr = formatDateInput(new Date())

  // Cargar mes/año actual por defecto y resetear estados
  const syncOnOpen = useDepsChanged([isOpen, initialTab, preselectedClientId, preselectedClientName])
  if (syncOnOpen && isOpen) {
    setErrorMsg(null)
    setGenSuccessMsg(null)
    setGenerating(false)
    setActiveTab(initialTab)
    setSelectedPlanId('')
    setBaseSelection('')
    setAmount('')
    setConcept('')
    setDueDateTouched(false)

    const today = new Date()
    const mm = String(today.getMonth() + 1).padStart(2, '0')
    const yyyy = today.getFullYear()
    setPeriod(`${mm}/${yyyy}`)

    if (preselectedClientId) {
      setClientId(preselectedClientId)
      setClientSearch(preselectedClientName || '')
    } else {
      setClientId('')
      setClientSearch('')
    }
  }

  // Reglas de vencimiento configuradas en Ajustes > Facturación (mismas que usa la facturación automática)
  const { data: dueDateSettings } = useQuery({
    queryKey: ['billing-due-date-settings'],
    queryFn: getBillingDueDateSettings,
    enabled: isOpen,
    staleTime: 5 * 60 * 1000,
  })

  // Día de corte del cliente seleccionado, solo necesario si el modo de vencimiento es "cutoff_date"
  const { data: selectedClientDetail } = useQuery({
    queryKey: ['invoice-create-client-detail', clientId],
    queryFn: async () => {
      const { data } = await api.get(`/clients/${clientId}`)
      return data
    },
    enabled: isOpen && !!clientId && dueDateSettings?.billing_due_mode === 'cutoff_date',
  })

  // Sugiere el vencimiento (config real de Ajustes) mientras el usuario no lo haya editado a mano.
  const syncDueDate = useDepsChanged([isOpen, dueDateTouched, dueDateSettings, selectedClientDetail])
  if (syncDueDate && isOpen && !dueDateTouched) {
    const suggested = computeSuggestedDueDate(
      new Date(),
      selectedClientDetail?.billing_period_start_day ?? null,
      dueDateSettings
    )
    setDueDate(formatDateInput(suggested))
  }

  // Obtener Planes
  const { data: plans = [] } = useQuery<FormPlan[]>({
    queryKey: ['plans-invoice-create'],
    queryFn: async () => {
      const { data } = await api.get('/plans')
      return data
    },
    enabled: isOpen,
  })

  // Obtener Servicios Personalizados
  const { data: customServices = [] } = useQuery<FormCustomService[]>({
    queryKey: ['custom-services-invoice-create'],
    queryFn: async () => {
      const { data } = await api.get('/custom-services')
      return data.filter((cs: FormCustomService) => cs.active)
    },
    enabled: isOpen,
  })

  // Obtener Clientes (Búsqueda)
  const { data: searchedClients = [], isLoading: searchLoading } = useQuery({
    queryKey: ['clients-invoice-search', clientSearch],
    queryFn: async () => {
      if (!clientSearch.trim()) return []
      const { data } = await api.get('/clients', {
        params: { search: clientSearch, limit: 10 }
      })
      return data.items
    },
    enabled: isOpen && !preselectedClientId && clientSearch.length >= 2,
  })

  // Al elegir un plan o servicio, autocompleta monto y concepto (el concepto se
  // puede seguir editando libremente después — esto es solo un punto de partida).
  const handleBaseSelectionChange = (value: string) => {
    setBaseSelection(value)
    if (value.startsWith('plan:')) {
      const planId = value.slice('plan:'.length)
      setSelectedPlanId(planId)
      const plan = plans.find(p => p.id === planId)
      if (plan) {
        setAmount(plan.price.toString())
        setConcept(`Plan de Internet: ${plan.name}`)
      }
    } else if (value.startsWith('service:')) {
      const serviceId = value.slice('service:'.length)
      setSelectedPlanId('')
      const service = customServices.find(s => s.id === serviceId)
      if (service) {
        setAmount(service.price.toString())
        setConcept(`Valor Agregado: ${service.name}`)
      }
    } else {
      setSelectedPlanId('')
      setAmount('')
      setConcept('')
    }
  }

  const createMutation = useMutation({
    mutationFn: async () => {
      if (!clientId) {
        throw new Error('Debe seleccionar un cliente.')
      }

      const payload = {
        client_id: clientId,
        plan_id: selectedPlanId || null,
        period: period.trim(),
        amount: parseFloat(amount),
        concept: concept.trim() || null,
        due_date: `${dueDate}${resolveDueTimeSuffix(dueDateSettings)}`,
      }

      const { data } = await api.post('/invoices', payload)
      return data
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['invoices'] })
      queryClient.invalidateQueries({ queryKey: ['client-invoices'] })
      if (onSuccess) onSuccess()
      onClose()
    },
    onError: (err: unknown) => {
      const msg = apiDetail(err) ?? errorMessage(err) ?? 'Fallo al registrar la factura'
      setErrorMsg(msg)
    }
  })

  const generateMutation = useMutation({
    mutationFn: async () => {
      setGenerating(true)
      setGenSuccessMsg(null)
      setErrorMsg(null)
      const { data } = await api.post('/invoices/generate-monthly')
      return data
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ['invoices'] })
      queryClient.invalidateQueries({ queryKey: ['client-invoices'] })
      setGenSuccessMsg(`Se generaron exitosamente ${data.invoices_created} facturas para el mes actual.`)
      setGenerating(false)
      if (onSuccess) onSuccess()
      // Cerrar tras 3 segundos para que vean el mensaje
      setTimeout(() => {
        setGenSuccessMsg(null)
        onClose()
      }, 3000)
    },
    onError: (err: unknown) => {
      setGenerating(false)
      setErrorMsg(apiDetail(err) ?? 'Error al disparar facturación mensual')
    }
  })

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    setErrorMsg(null)

    if (!clientId) {
      setErrorMsg('Debe buscar y seleccionar un cliente de la lista.')
      return
    }

    const parsedAmount = parseFloat(amount)
    if (isNaN(parsedAmount) || parsedAmount <= 0) {
      setErrorMsg('El monto debe ser un número mayor a 0.')
      return
    }

    const periodPattern = /^(0[1-9]|1[0-2])\/\d{4}$/
    if (!periodPattern.test(period)) {
      setErrorMsg('El periodo debe tener el formato MM/AAAA (ej. 06/2026).')
      return
    }

    if (dueDate < todayStr) {
      setErrorMsg('La fecha de vencimiento no puede ser anterior a la fecha de emisión (hoy).')
      return
    }

    createMutation.mutate()
  }

  if (!isOpen) return null

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 overflow-y-auto">
      <div className="glass-card w-full max-w-md shadow-2xl relative flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="flex items-center justify-between p-5 border-b border-border">
          <h3 className="text-lg font-bold text-foreground flex items-center gap-2">
            <Receipt className="w-5 h-5 text-brand-400" />
            <span>{preselectedClientId ? 'Emitir Factura Manual' : 'Generar Factura'}</span>
          </h3>
          <button
            onClick={onClose}
            className="p-1 text-muted-foreground hover:text-foreground hover:bg-secondary/50 rounded-lg transition-all cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tab Selector (only when no preselected client) */}
        {!preselectedClientId && (
          <div className="flex border-b border-border bg-secondary/10 shrink-0">
            <button
              type="button"
              onClick={() => {
                setActiveTab('manual')
                setErrorMsg(null)
              }}
              className={`flex-1 py-3 text-sm font-semibold border-b-2 transition-all cursor-pointer text-center ${
                activeTab === 'manual'
                  ? 'border-brand-500 text-brand-400 bg-secondary/20'
                  : 'border-transparent text-muted-foreground hover:text-foreground'
              }`}
            >
              Factura Manual
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab('mensual')
                setErrorMsg(null)
              }}
              className={`flex-1 py-3 text-sm font-semibold border-b-2 transition-all cursor-pointer text-center ${
                activeTab === 'mensual'
                  ? 'border-brand-500 text-brand-400 bg-secondary/20'
                  : 'border-transparent text-muted-foreground hover:text-foreground'
              }`}
            >
              Facturación Mensual
            </button>
          </div>
        )}

        {/* Content */}
        {activeTab === 'manual' ? (
          <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-6 space-y-4">
            {errorMsg && (
              <div className="p-3 bg-red-500/10 border border-red-500/25 rounded-lg text-red-400 text-xs font-semibold">
                {errorMsg}
              </div>
            )}

            {/* Selector de Cliente */}
            <div className="space-y-1.5 relative">
              <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider block">
                Cliente *
              </label>
              {preselectedClientId ? (
                <div className="p-3 bg-secondary/40 border border-border/60 rounded-lg flex items-center gap-3">
                  <User className="w-4 h-4 text-brand-400" />
                  <div>
                    <span className="text-sm font-semibold text-foreground block">{preselectedClientName}</span>
                    <span className="text-xs text-muted-foreground font-mono">{preselectedClientCedula}</span>
                  </div>
                </div>
              ) : (
                <>
                  <div className="relative">
                    <input
                      type="text"
                      value={clientSearch}
                      onChange={(e) => {
                        setClientSearch(e.target.value)
                        setClientId('')
                        setShowDropdown(true)
                      }}
                      onFocus={() => setShowDropdown(true)}
                      placeholder="Escriba nombre o cédula para buscar..."
                      className="input-field"
                    />
                    {searchLoading && (
                      <Loader2 className="w-4 h-4 animate-spin text-brand-400 absolute right-3 top-3" />
                    )}
                  </div>

                  {/* Dropdown de Clientes */}
                  {showDropdown && clientSearch.length >= 2 && (
                    <div className="absolute z-20 top-full left-0 right-0 mt-1 bg-secondary border border-border rounded-lg shadow-xl max-h-48 overflow-y-auto">
                      {searchedClients.length === 0 ? (
                        <div className="p-3 text-xs text-muted-foreground italic text-center">
                          No se encontraron clientes
                        </div>
                      ) : (
                        searchedClients.map((c: any) => (
                          <button
                            key={c.id}
                            type="button"
                            onClick={() => {
                              setClientId(c.id)
                              setClientSearch(c.full_name)
                              setShowDropdown(false)
                            }}
                            className="w-full text-left px-4 py-2.5 hover:bg-secondary-hover border-b border-border/30 last:border-b-0 flex flex-col text-xs"
                          >
                            <span className="font-semibold text-foreground">{c.full_name}</span>
                            <span className="text-[10px] text-muted-foreground font-mono">{c.cedula}</span>
                          </button>
                        ))
                      )}
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Selector de Plan / Servicio Base (autocompleta monto y concepto, ambos editables después) */}
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider block">
                Plan o Servicio Base <span className="text-[10px] lowercase text-muted-foreground">(opcional, solo para autocompletar)</span>
              </label>
              <select
                value={baseSelection}
                onChange={(e) => handleBaseSelectionChange(e.target.value)}
                className="input-field cursor-pointer"
              >
                <option value="">-- Monto y concepto personalizados --</option>
                {plans.length > 0 && (
                  <optgroup label="Planes de Internet">
                    {plans.map((p) => (
                      <option key={p.id} value={`plan:${p.id}`}>
                        {p.name} (${Number(p.price).toFixed(2)})
                      </option>
                    ))}
                  </optgroup>
                )}
                {customServices.length > 0 && (
                  <optgroup label="Servicios Personalizados">
                    {customServices.map((s) => (
                      <option key={s.id} value={`service:${s.id}`}>
                        {s.name} (${Number(s.price).toFixed(2)})
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
            </div>

            {/* Campo Concepto (siempre editable, libre) */}
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider block">
                Concepto <span className="text-[10px] lowercase text-muted-foreground">(opcional, se puede escribir a preferencia)</span>
              </label>
              <input
                type="text"
                value={concept}
                onChange={(e) => setConcept(e.target.value)}
                placeholder="Descripción de la factura..."
                className="input-field"
                maxLength={255}
              />
            </div>

            {/* Campo Monto */}
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider block">
                Monto Facturado ($) *
              </label>
              <div className="relative">
                <span className="absolute left-3 top-2.5 text-muted-foreground text-sm font-semibold">$</span>
                <input
                  type="number"
                  step="0.01"
                  required
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  placeholder="0.00"
                  className="input-field pl-7 font-mono font-bold text-brand-300"
                />
              </div>
            </div>

            {/* Fila Periodo y Vencimiento */}
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider block">
                  Periodo (MM/AAAA) *
                </label>
                <input
                  type="text"
                  required
                  value={period}
                  onChange={(e) => setPeriod(e.target.value)}
                  placeholder="06/2026"
                  className="input-field font-mono"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider block">
                  Vence *
                </label>
                <input
                  type="date"
                  required
                  min={todayStr}
                  value={dueDate}
                  onChange={(e) => { setDueDate(e.target.value); setDueDateTouched(true) }}
                  className="input-field font-mono cursor-pointer"
                />
                <p className="text-[10px] text-muted-foreground">
                  Sugerido según Ajustes → Facturación; se puede elegir otra fecha (nunca antes de hoy).
                </p>
              </div>
            </div>

            {/* Actions */}
            <div className="flex gap-3 pt-4 border-t border-border mt-2">
              <button
                type="button"
                onClick={onClose}
                className="flex-1 bg-secondary/40 text-foreground border border-border hover:bg-secondary/70 px-4 py-2.5 rounded-lg text-sm font-semibold transition-all cursor-pointer text-center"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={createMutation.isPending}
                className="flex-1 bg-brand-600 hover:bg-brand-700 text-white px-4 py-2.5 rounded-lg text-sm font-semibold transition-all cursor-pointer flex items-center justify-center gap-2 shadow-lg shadow-brand-600/20 disabled:opacity-50"
              >
                {createMutation.isPending ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" /> Creando...
                  </>
                ) : (
                  <>
                    <Receipt className="w-4 h-4" /> Emitir Factura
                  </>
                )}
              </button>
            </div>
          </form>
        ) : (
          <div className="flex-1 overflow-y-auto p-6 space-y-5 flex flex-col justify-between">
            <div className="space-y-4">
              {errorMsg && (
                <div className="p-3 bg-red-500/10 border border-red-500/25 rounded-lg text-red-400 text-xs font-semibold flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 flex-shrink-0" />
                  <span>{errorMsg}</span>
                </div>
              )}

              {genSuccessMsg && (
                <div className="p-4 bg-emerald-500/10 border border-emerald-500/25 rounded-xl text-emerald-400 text-xs font-semibold flex items-center gap-2.5">
                  <CheckCircle2 className="w-5 h-5 flex-shrink-0 text-emerald-400" />
                  <span>{genSuccessMsg}</span>
                </div>
              )}

              <div className="bg-brand-500/5 border border-brand-500/15 rounded-xl p-4 space-y-2">
                <h4 className="text-xs font-bold text-brand-300 uppercase tracking-wider flex items-center gap-1.5">
                  <RefreshCw className="w-4 h-4 text-brand-400" />
                  <span>Facturación Masiva en Lote</span>
                </h4>
                <p className="text-xs text-muted-foreground leading-relaxed font-medium">
                  Genera de manera automática las facturas para todos los clientes activos del ISP que tengan un plan contratado vigente.
                </p>
                <p className="text-[11px] text-brand-400/80 leading-normal italic bg-brand-500/10 p-2 rounded-lg">
                  * El sistema omitirá de manera inteligente la facturación para aquellos clientes que ya tengan una factura emitida para el mes actual.
                </p>
              </div>

              {/* Confirmation card integrated into the modal */}
              <div className="bg-amber-500/10 border border-amber-500/20 rounded-xl p-4 space-y-1.5">
                <p className="text-xs font-bold text-amber-400 flex items-center gap-1.5">
                  <AlertCircle className="w-4 h-4 text-amber-500" />
                  <span>¿Desea generar las facturas de todos los clientes activos para el periodo mensual actual?</span>
                </p>
                <p className="text-[11px] text-muted-foreground">
                  Al confirmar, se iniciará el proceso en lote. Esto no duplicará facturas existentes para el periodo.
                </p>
              </div>
            </div>

            {/* Actions */}
            <div className="flex gap-3 pt-4 border-t border-border mt-auto">
              <button
                type="button"
                onClick={onClose}
                className="flex-1 bg-secondary/40 text-foreground border border-border hover:bg-secondary/70 px-4 py-2.5 rounded-lg text-sm font-semibold transition-all cursor-pointer text-center"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={generating}
                onClick={() => {
                  generateMutation.mutate()
                }}
                className="flex-1 bg-brand-600 hover:bg-brand-700 text-white px-4 py-2.5 rounded-lg text-sm font-semibold transition-all cursor-pointer flex items-center justify-center gap-2 shadow-lg shadow-brand-600/20 disabled:opacity-50"
              >
                {generating ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" /> Procesando...
                  </>
                ) : (
                  <>
                    <Receipt className="w-4 h-4" /> Generar Facturas del Mes
                  </>
                )}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body
  )
}
