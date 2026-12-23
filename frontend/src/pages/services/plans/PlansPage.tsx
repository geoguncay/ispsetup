/**
 * PlansPage — catálogo de planes de internet: datos comerciales (estado, categoría, medio, permanencia,
 * instalación sugerida, reconexión, impuesto), velocidad y ráfaga, y política de uso justo.
 */
import { useMemo, useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { RefreshCw } from 'lucide-react'
import { useForm, type FieldErrors, type Resolver } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import api from '@/services/api'
import { useAuthStore } from '@/stores/authStore'
import { getFiscalSettings } from '@/services/systemSettings'
import { computePriceBreakdown } from '@/lib/pricing'
import { apiError } from '../format'
import { invalidateChanges, scheduledChanges, useCancelChange, useOpenChanges, type ApplyOptions } from '../changes/changes'
import { Plan, InstallationOption, planSchema, PlanFormData, FormTab, TAB_FIELDS, StatusFilter, EMPTY_FORM, planToForm, fetchPlans } from './planModel'
import { PlansHeaderSection } from './sections/PlansHeaderSection'
import { PlansFilterSection } from './sections/PlansFilterSection'
import { PlansListSection } from './sections/PlansListSection'
import { PlansApplyChangeSection } from './sections/PlansApplyChangeSection'
import { PlansFormSection } from './sections/PlansFormSection'
import { PlansAdvancedSection } from './sections/PlansAdvancedSection'
import { PlansDeleteSection } from './sections/PlansDeleteSection'

export function PlansPage() {
  const { user } = useAuthStore()
  const queryClient = useQueryClient()
  const isAdmin = user?.role === 'admin'

  const [dialogOpen, setDialogOpen] = useState(false)
  const [advancedModalOpen, setAdvancedModalOpen] = useState(false)
  const [editingPlan, setEditingPlan] = useState<Plan | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [deleteErrorMessage, setDeleteErrorMessage] = useState<string | null>(null)
  const [tab, setTab] = useState<FormTab>('general')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  // Edición con cambio de precio o velocidad en un plan con clientes: se pregunta cuándo aplicarla.
  const [applyRequest, setApplyRequest] = useState<{ data: PlanFormData; changes: Record<string, unknown> } | null>(null)
  const [applyError, setApplyError] = useState<string | null>(null)

  const { data: plans = [], isLoading } = useQuery({ queryKey: ['plans'], queryFn: fetchPlans })

  const { data: installationTypes = [] } = useQuery<InstallationOption[]>({
    queryKey: ['installation-types'],
    queryFn: async () => (await api.get('/installation-types')).data,
    enabled: isAdmin,
  })

  const { data: fiscalSettings } = useQuery({ queryKey: ['fiscal-settings'], queryFn: getFiscalSettings })
  const globalTaxRate = fiscalSettings?.fiscal_tax_rate ?? 0
  const taxName = fiscalSettings?.fiscal_tax_name || 'IVA'

  const { register, handleSubmit, reset, watch, setValue, formState: { errors } } = useForm<PlanFormData>({
    resolver: zodResolver(planSchema) as unknown as Resolver<PlanFormData>,
  })

  const watchStatus = watch('status')
  const watchDownKbps = watch('speed_down_kbps')
  const watchUpKbps = watch('speed_up_kbps')
  const watchBurst = {
    burst_limit_down_kbps: watch('burst_limit_down_kbps'),
    burst_limit_up_kbps: watch('burst_limit_up_kbps'),
    burst_threshold_down_kbps: watch('burst_threshold_down_kbps'),
    burst_threshold_up_kbps: watch('burst_threshold_up_kbps'),
    burst_time_seconds: watch('burst_time_seconds'),
  }
  const watchFupEnabled = watch('fup_enabled')
  const watchFupReductionType = watch('fup_reduction_type')
  const watchFupReductionPercent = watch('fup_reduction_percent')

  // El impuesto efectivo es la tasa propia del plan o, si no tiene, la global.
  const watchTaxRate = watch('tax_rate') as unknown
  const formTaxRate = watchTaxRate === '' || watchTaxRate == null || Number.isNaN(Number(watchTaxRate))
    ? globalTaxRate : Number(watchTaxRate)
  const priceMode = watch('price_includes_tax') === false ? 'excluded' : 'included'
  const priceBreakdown = computePriceBreakdown(Number(watch('price')) || 0, formTaxRate, priceMode)

  const counts = useMemo(() => {
    const c: Record<StatusFilter, number> = { all: plans.length, active: 0, hidden: 0, discontinued: 0 }
    for (const p of plans) c[p.status ?? 'active'] += 1
    return c
  }, [plans])
  const visiblePlans = statusFilter === 'all' ? plans : plans.filter((p) => (p.status ?? 'active') === statusFilter)

  const tabErrors = (t: FormTab) => TAB_FIELDS[t].some((f) => Boolean((errors as FieldErrors<PlanFormData>)[f]))

  const { data: openChanges = [] } = useOpenChanges('plan', isAdmin)
  const cancelChange = useCancelChange('plan')

  const saveMutation = useMutation({
    mutationFn: async ({ data, options }: { data: PlanFormData; options?: ApplyOptions }) => {
      if (editingPlan) {
        await api.put(`/plans/${editingPlan.id}`, { ...data, ...options })
      } else {
        await api.post('/plans', data)
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['plans'] })
      queryClient.invalidateQueries({ queryKey: ['installation-types'] })
      invalidateChanges(queryClient, 'plan')
      setDialogOpen(false)
      setApplyRequest(null)
      setEditingPlan(null)
      reset()
    },
    onError: (err, variables) => {
      const message = apiError(err, 'Error al guardar el plan')
      if (variables.options) setApplyError(message)
      else setErrorMessage(message)
    },
  })

  const submitPlan = (data: PlanFormData) => {
    if (editingPlan) {
      const changes = scheduledChanges('plan', editingPlan as unknown as Record<string, unknown>, data)
      const clients = (editingPlan.active_clients ?? 0) + (editingPlan.suspended_clients ?? 0)
      if (changes && clients > 0) {
        setApplyError(null)
        setApplyRequest({ data, changes })
        return
      }
    }
    saveMutation.mutate({ data })
  }

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => { await api.delete(`/plans/${id}`) },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['plans'] })
      setConfirmDelete(null)
      setDeleteErrorMessage(null)
    },
    onError: (err) => setDeleteErrorMessage(apiError(err, 'No se puede eliminar este plan')),
  })

  const openDialog = (plan: Plan | null) => {
    setEditingPlan(plan)
    setErrorMessage(null)
    setTab('general')
    reset(plan ? planToForm(plan) : EMPTY_FORM)
    setDialogOpen(true)
  }

  // Al fallar la validación, saltar a la primera pestaña con errores.
  const onInvalid = (formErrors: FieldErrors<PlanFormData>) => {
    const first = (Object.keys(TAB_FIELDS) as FormTab[]).find((t) => TAB_FIELDS[t].some((f) => formErrors[f]))
    if (first) setTab(first)
  }

  const installationOptions = installationTypes.filter(
    (i) => i.active || i.id === editingPlan?.default_installation_type_id,
  )

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="flex items-center gap-3 text-muted-foreground">
          <RefreshCw className="w-5 h-5 animate-spin" />
          <span>Cargando planes...</span>
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-6 animate-fade-in">
      <PlansHeaderSection
        isAdmin={isAdmin}
        openDialog={openDialog}
      />

      <PlansFilterSection
        counts={counts}
        plans={plans}
        setStatusFilter={setStatusFilter}
        statusFilter={statusFilter}
      />
      <PlansListSection
        cancelChange={cancelChange}
        globalTaxRate={globalTaxRate}
        isAdmin={isAdmin}
        openChanges={openChanges}
        openDialog={openDialog}
        plans={plans}
        setConfirmDelete={setConfirmDelete}
        setDeleteErrorMessage={setDeleteErrorMessage}
        taxName={taxName}
        visiblePlans={visiblePlans}
      />

      <PlansApplyChangeSection
        applyError={applyError}
        applyRequest={applyRequest}
        editingPlan={editingPlan}
        saveMutation={saveMutation}
        setApplyRequest={setApplyRequest}
      />
      <PlansFormSection
        dialogOpen={dialogOpen}
        editingPlan={editingPlan}
        errorMessage={errorMessage}
        errors={errors}
        formTaxRate={formTaxRate}
        globalTaxRate={globalTaxRate}
        handleSubmit={handleSubmit}
        installationOptions={installationOptions}
        onInvalid={onInvalid}
        priceBreakdown={priceBreakdown}
        register={register}
        saveMutation={saveMutation}
        setAdvancedModalOpen={setAdvancedModalOpen}
        setDialogOpen={setDialogOpen}
        setTab={setTab}
        submitPlan={submitPlan}
        tab={tab}
        tabErrors={tabErrors}
        taxName={taxName}
        watchBurst={watchBurst}
        watchDownKbps={watchDownKbps}
        watchFupEnabled={watchFupEnabled}
        watchFupReductionPercent={watchFupReductionPercent}
        watchFupReductionType={watchFupReductionType}
        watchStatus={watchStatus}
        watchUpKbps={watchUpKbps}
      />
      <PlansAdvancedSection
        advancedModalOpen={advancedModalOpen}
        dialogOpen={dialogOpen}
        errors={errors}
        register={register}
        setAdvancedModalOpen={setAdvancedModalOpen}
        setValue={setValue}
        watchBurst={watchBurst}
        watchDownKbps={watchDownKbps}
        watchUpKbps={watchUpKbps}
      />
      <PlansDeleteSection
        confirmDelete={confirmDelete}
        deleteErrorMessage={deleteErrorMessage}
        deleteMutation={deleteMutation}
        setConfirmDelete={setConfirmDelete}
        setDeleteErrorMessage={setDeleteErrorMessage}
      />
    </div>
  )
}
