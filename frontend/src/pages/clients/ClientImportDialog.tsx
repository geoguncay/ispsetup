import { apiDetail, errorMessage, hasHttpResponse } from '@/lib/apiError'
import { useState, useEffect, useMemo, useRef } from 'react'
import { useDepsChanged } from '@/lib/useDepsChanged'
import { createPortal } from 'react-dom'
import {
  X, FileSpreadsheet, ArrowRight, AlertTriangle, CheckCircle,
} from 'lucide-react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import api from '@/services/api'
import { downloadCsv } from './csvDownload'
import { readTableFile } from './tableFile'
import { ImportUploadStep } from './importDialog/ImportUploadStep'
import { ImportResultStep } from './importDialog/ImportResultStep'
import { ImportSetupSection } from './importDialog/ImportSetupSection'
import { ImportOptionsSection } from './importDialog/ImportOptionsSection'
import { ImportPlansSection } from './importDialog/ImportPlansSection'
import { ImportValidationSection } from './importDialog/ImportValidationSection'
import { ImportActionsSection } from './importDialog/ImportActionsSection'
import type { ClientImportDialogProps, ImportResult, PlanOption, RouterOption } from './importDialog/types'
import { STEP_LABELS, FIELDS, ALIASES, normalizeText, normalizeMedium, normalizeAccess, normalizeName, normalizeCedula, normalizePhone, normalizeMac, randomCoordNear, mappingStorageKey, isDuplicateError } from './importDialog/importUtils'


// ── Componente ────────────────────────────────────────────────────────────────

// Valores por defecto estables: un `[]` nuevo en cada render hace que useDepsChanged se dispare sin fin.
const EMPTY_ROUTER_OPTIONS: RouterOption[] = []
const EMPTY_PLAN_OPTIONS: PlanOption[] = []

export function ClientImportDialog({ isOpen, onClose, onSuccess, embedded = false, onBack, fixedRouterId }: ClientImportDialogProps) {
  const [step, setStep] = useState<1 | 2 | 3>(1)
  const [fileName, setFileName] = useState('')
  const [uploading, setUploading] = useState(false)
  const [csvHeaders, setCsvHeaders] = useState<string[]>([])
  const [csvRows, setCsvRows] = useState<Record<string, string>[]>([])
  const [columnMapping, setColumnMapping] = useState<Record<string, string>>({})
  const [showMapping, setShowMapping] = useState(false)

  const [selectedRouterId, setSelectedRouterId] = useState('')
  // Medio para las filas cuyo archivo no lo trae ('' = sin especificar)
  const [defaultMedium, setDefaultMedium] = useState<'' | 'radio' | 'fiber'>('')
  const [assignCoordinates, setAssignCoordinates] = useState(true)
  const [planMappings, setPlanMappings] = useState<Record<string, string>>({})
  const [overrides, setOverrides] = useState<Record<number, Record<string, string>>>({})
  const [excluded, setExcluded] = useState<Set<number>>(new Set())
  const [editingRow, setEditingRow] = useState<number | null>(null)
  const [filter, setFilter] = useState<'all' | 'errors'>('all')
  const [onDuplicate, setOnDuplicate] = useState<'skip' | 'update'>('skip')
  const [creatingPlan, setCreatingPlan] = useState<{ name: string; down: string; up: string; price: string } | null>(null)
  const [planBusy, setPlanBusy] = useState(false)

  const [validation, setValidation] = useState<any>(null)
  const [validating, setValidating] = useState(false)
  const [importResult, setImportResult] = useState<ImportResult | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  const [progress, setProgress] = useState<{ processed: number; total: number } | null>(null)
  const queryClient = useQueryClient()
  const openRef = useRef(isOpen)
  const validationSeq = useRef(0)
  const autoFilteredRef = useRef(false)

  const { data: dbMikroTiks = EMPTY_ROUTER_OPTIONS } = useQuery<RouterOption[]>({
    queryKey: ['routers-import-dropdown'],
    queryFn: async () => { const { data } = await api.get('/routers'); return data },
    enabled: isOpen,
  })

  const { data: dbPlans = EMPTY_PLAN_OPTIONS } = useQuery<PlanOption[]>({
    queryKey: ['plans-import-dropdown'],
    queryFn: async () => { const { data } = await api.get('/plans'); return data },
    enabled: isOpen,
  })

  // Al cerrar o desmontar se deja de consultar el avance; la importación sigue en el servidor.
  useEffect(() => {
    openRef.current = isOpen
    return () => { openRef.current = false }
  }, [isOpen])

  // Al abrir el diálogo se limpian los datos del intento anterior (ajuste durante el render).
  const syncOnOpen = useDepsChanged([isOpen])
  if (syncOnOpen && isOpen) {
    setProgress(null)
    setStep(1)
    setFileName('')
    setUploading(false)
    setCsvHeaders([])
    setCsvRows([])
    setColumnMapping({})
    setShowMapping(false)
    setSelectedRouterId(fixedRouterId ?? '')
    setDefaultMedium('')
    setAssignCoordinates(true)
    setPlanMappings({})
    setOverrides({})
    setExcluded(new Set())
    setEditingRow(null)
    setFilter('all')
    setOnDuplicate('skip')
    setCreatingPlan(null)
    setValidation(null)
    setValidating(false)
    setImportResult(null)
    setErrorMsg(null)
  }

  useEffect(() => {
    if (!isOpen) return
    autoFilteredRef.current = false
  }, [isOpen])

  // Un solo router: se preselecciona (ajuste durante el render).
  const routerDeps = useDepsChanged([isOpen, dbMikroTiks, selectedRouterId, fixedRouterId])
  if (routerDeps && isOpen && !selectedRouterId) {
    if (fixedRouterId) setSelectedRouterId(fixedRouterId)
    else if (dbMikroTiks.length === 1) setSelectedRouterId(dbMikroTiks[0].id)
  }

  const selectedRouter = dbMikroTiks.find(r => r.id === selectedRouterId) ?? null
  const routerHasCoords = !!(selectedRouter?.latitude != null && selectedRouter?.longitude != null)
  const missingRequired = FIELDS.filter(f => f.required && !columnMapping[f.key])

  // ── Paso 1: leer archivo ────────────────────────────────────────────────────
  const loadTable = (name: string, headersRaw: string[], dataRows: string[][]) => {
    const headers = headersRaw.map((h, i) => h || `columna_${i + 1}`)
    const rows = dataRows.map(values => {
      const obj: Record<string, string> = {}
      headers.forEach((h, idx) => { obj[h] = values[idx] ?? '' })
      return obj
    })
    if (!rows.length) {
      setErrorMsg('El archivo solo tiene encabezados, no hay filas de clientes.')
      return
    }
    // Pre-mapeo: coincidencia exacta o por alias; cada columna se usa una sola vez
    const mapping: Record<string, string> = {}
    const used = new Set<string>()
    FIELDS.forEach(field => {
      const aliases = ALIASES[field.key] ?? [field.key]
      const match = headers.find(h => !used.has(h) && aliases.includes(normalizeText(h)))
      if (match) { mapping[field.key] = match; used.add(match) }
    })
    // Mapeo guardado de una importación anterior con las mismas columnas
    let finalMapping = mapping
    let savedPlans: Record<string, string> = {}
    try {
      const saved = JSON.parse(localStorage.getItem(mappingStorageKey(headers)) ?? 'null')
      if (saved?.mapping && Object.values<string>(saved.mapping).every(h => headers.includes(h))) {
        finalMapping = saved.mapping
        savedPlans = saved.planMappings ?? {}
        if (!fixedRouterId && saved.routerId && dbMikroTiks.some(r => r.id === saved.routerId)) setSelectedRouterId(saved.routerId)
      }
    } catch { /* almacenamiento no disponible o dato corrupto: se usa el pre-mapeo */ }
    setFileName(name)
    setCsvHeaders(headers)
    setCsvRows(rows)
    setColumnMapping(finalMapping)
    setShowMapping(FIELDS.some(f => f.required && !finalMapping[f.key]))
    setPlanMappings(savedPlans)
    setOverrides({})
    setExcluded(new Set())
    setEditingRow(null)
    setValidation(null)
    autoFilteredRef.current = false
    setErrorMsg(null)
    setStep(2)
  }

  const handleFile = async (file: File) => {
    setErrorMsg(null)
    try {
      setUploading(true)
      const table = await readTableFile(file)
      loadTable(file.name, table.headers, table.rows)
    } catch (err: unknown) {
      setErrorMsg(errorMessage(err) ?? 'Error inesperado.')
    } finally {
      setUploading(false)
    }
  }

  const handleFileInput = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (file) void handleFile(file)
  }

  // ── Paso 2: construir filas normalizadas ────────────────────────────────────
  const resolvePlan = (raw: string): string => {
    if (!raw) return ''
    if (raw in planMappings) return planMappings[raw]
    const n = normalizeText(raw)
    return dbPlans.find(p => p.id === raw || normalizeText(p.name) === n)?.id ?? ''
  }

  const { payloadRows, unresolvedPlans } = useMemo(() => {
    const unresolved = new Set<string>()
    const rows = csvRows.map((row, i) => {
      const obj: Record<string, string> = {}
      FIELDS.forEach(f => {
        const col = columnMapping[f.key]
        obj[f.key] = col ? (row[col] ?? '').trim() : ''
      })
      Object.assign(obj, overrides[i] ?? {})

      obj.apellidos = normalizeName(obj.apellidos)
      obj.nombres = normalizeName(obj.nombres)
      obj.cedula = normalizeCedula(obj.cedula)
      obj.telefono = normalizePhone(obj.telefono)
      obj.mac = normalizeMac(obj.mac)
      obj.tipo = normalizeAccess(obj.tipo, obj.ppp_username ? 'pppoe' : 'static')
      obj.medio = obj.medio ? normalizeMedium(obj.medio) : (defaultMedium || 'unspecified')

      const planRaw = obj.plan
      obj.plan = resolvePlan(planRaw)
      if (planRaw && !obj.plan && !(planRaw in planMappings)) unresolved.add(planRaw)
      obj.router = selectedRouterId
      return obj
    })
    return { payloadRows: rows, unresolvedPlans: Array.from(unresolved).sort() }
  }, [csvRows, columnMapping, overrides, planMappings, dbPlans, selectedRouterId, defaultMedium])
  const unspecifiedMediumCount = payloadRows.filter(r => r.medio === 'unspecified').length

  // Validación automática (con debounce) cada vez que cambian los datos.
  // El reinicio y el indicador de "validando" se ajustan durante el render; el efecto programa la consulta.
  const validationDeps = useDepsChanged([step, payloadRows, selectedRouterId, missingRequired.length, onDuplicate])
  if (validationDeps && step === 2) {
    if (!selectedRouterId || missingRequired.length > 0 || payloadRows.length === 0) {
      setValidation(null)
      setValidating(false)
    } else {
      setValidating(true)
    }
  }

  useEffect(() => {
    if (step !== 2) return
    if (!selectedRouterId || missingRequired.length > 0 || payloadRows.length === 0) return
    const seq = ++validationSeq.current
    const timer = setTimeout(async () => {
      try {
        const { data } = await api.post(`/clients/import/validate?on_duplicate=${onDuplicate}`, payloadRows, { timeout: 120_000 })
        if (seq !== validationSeq.current) return
        setValidation(data)
        setErrorMsg(null)
        if (!autoFilteredRef.current && data.invalid_rows > 0 && data.valid_rows > 0) {
          autoFilteredRef.current = true
          setFilter('errors')
        }
      } catch (err: unknown) {
        if (seq !== validationSeq.current) return
        setErrorMsg(apiDetail(err) ?? 'Error al validar los datos con el servidor.')
      } finally {
        if (seq === validationSeq.current) setValidating(false)
      }
    }, 500)
    return () => clearTimeout(timer)
  }, [step, payloadRows, selectedRouterId, missingRequired.length, onDuplicate])

  const rowsResult: any[] = validation?.rows ?? []
  const validIndexes = rowsResult.filter(r => r.valid).map(r => r.index as number)
  const importIndexes = validIndexes.filter(i => !excluded.has(i))
  const duplicates = rowsResult.filter(r => r.errors?.some(isDuplicateError)).length
  const updates = rowsResult.filter(r => r.data?.accion === 'actualizar').length
  const otherErrors = (validation?.invalid_rows ?? 0) - duplicates
  const errorRows = rowsResult.filter(r => !r.valid)
  const visibleRows = (filter === 'errors' ? errorRows : rowsResult)
  const allValidIncluded = validIndexes.length > 0 && importIndexes.length === validIndexes.length

  const setOverride = (rowIndex: number, key: string, value: string) =>
    setOverrides(prev => ({ ...prev, [rowIndex]: { ...(prev[rowIndex] ?? {}), [key]: value } }))

  const toggleExcluded = (i: number) =>
    setExcluded(prev => { const n = new Set(prev); if (n.has(i)) n.delete(i); else n.add(i); return n })

  const createPlan = async (draft: { name: string; down: string; up: string; price: string }) => {
    setPlanBusy(true)
    try {
      const down = Math.round(+draft.down)
      const up = Math.round(+draft.up)
      const { data } = await api.post('/plans', {
        name: draft.name,
        speed_down_mbps: down, speed_up_mbps: up,
        speed_down_kbps: down * 1000, speed_up_kbps: up * 1000,
        price: +draft.price,
      })
      await queryClient.invalidateQueries({ queryKey: ['plans-import-dropdown'] })
      setPlanMappings(m => ({ ...m, [draft.name]: data.id }))
      setCreatingPlan(null)
      setErrorMsg(null)
    } catch (err: unknown) {
      setErrorMsg(apiDetail(err) ?? 'No se pudo crear el plan. Verifica que tengas permisos para crear planes.')
    } finally {
      setPlanBusy(false)
    }
  }

  const downloadErrors = () => {
    const rows = errorRows.map(r => [
      ...csvHeaders.map(h => csvRows[r.index]?.[h] ?? ''),
      r.errors.join(' | '),
    ])
    downloadCsv('clientes_con_errores.csv', [[...csvHeaders, 'motivo'], ...rows])
  }

  // ── Importar ────────────────────────────────────────────────────────────────
  const importMutation = useMutation({
    mutationFn: async (indexes: number[]) => {
      const clients = indexes.map(i => {
        const row = payloadRows[i]
        const coords = assignCoordinates && routerHasCoords
          ? randomCoordNear(selectedRouter!.latitude as number, selectedRouter!.longitude as number)
          : { latitude: null, longitude: null }
        return {
          last_name: row.apellidos,
          first_name: row.nombres,
          cedula: row.cedula,
          phone: row.telefono || null,
          address: row.direccion,
          email: row.email || null,
          router_id: selectedRouterId,
          plan_id: row.plan || null,
          access_method: row.tipo,
          medium: row.medio,
          ip: row.ip || null,
          mac: row.mac || null,
          notes_ip: null,
          ppp_username: row.ppp_username || null,
          ppp_password: row.ppp_password || null,
          billing_start: row.inicio_facturacion || null,
          billing_period_start_day: row.dia_inicio_periodo ? parseInt(row.dia_inicio_periodo, 10) || 1 : 1,
          auto_apply_payment: true,
          use_auto_credit: true,
          separate_proration: true,
          ...coords,
        }
      })
      // La importación corre en segundo plano en el servidor: se encola y se consulta el avance.
      const { data: job } = await api.post('/clients/import/jobs', { clients, on_duplicate: onDuplicate })
      setProgress({ processed: 0, total: job.total })
      let networkFailures = 0
      for (;;) {
        await new Promise(resolve => setTimeout(resolve, 1500))
        if (!openRef.current) throw new Error('closed')
        try {
          const { data } = await api.get(`/clients/import/jobs/${job.id}`)
          networkFailures = 0
          setProgress({ processed: data.processed, total: data.total })
          if (data.status === 'done') return data
          if (data.status === 'failed') throw new Error(data.error || 'La importación falló en el servidor.')
        } catch (err: unknown) {
          if (hasHttpResponse(err) || errorMessage(err)?.startsWith('La importación falló')) throw err
          if (++networkFailures >= 5) throw new Error('Se perdió la conexión con el servidor. La importación continúa en segundo plano; recarga la lista de clientes para verificar.')
        }
      }
    },
    onSuccess: (data) => {
      try {
        localStorage.setItem(mappingStorageKey(csvHeaders), JSON.stringify({
          mapping: columnMapping, planMappings, routerId: selectedRouterId,
        }))
      } catch { /* sin almacenamiento: no se recuerda el mapeo */ }
      setImportResult(data)
      setStep(3)
      onSuccess?.()
    },
    onError: (err: unknown) => {
      if (errorMessage(err) === 'closed') return
      setErrorMsg(apiDetail(err) ?? errorMessage(err) ?? 'Ocurrió un error al procesar la importación.')
    },
  })

  const handleImport = () => {
    if (importIndexes.length === 0) { setErrorMsg('No hay clientes válidos seleccionados para importar.'); return }
    setErrorMsg(null)
    importMutation.mutate(importIndexes)
  }

  const downloadFailures = () => {
    const failures: any[] = importResult?.failures ?? []
    downloadCsv('importacion_fallidos.csv', [
      ['nombre', 'cedula', 'motivo'],
      ...failures.map(f => [f.name ?? '', f.cedula ?? '', f.error ?? '']),
    ])
  }

  if (!isOpen) return null

  const importing = importMutation.isPending

  const card = (
      <div className="glass-card w-full max-w-5xl shadow-2xl relative flex flex-col max-h-[92vh]">
        {/* Header */}
        <div className="flex items-center justify-between p-5 border-b border-border">
          <h3 className="text-lg font-bold text-foreground flex items-center gap-2">
            {embedded && onBack && (
              <button onClick={onBack} className="text-sm bg-secondary hover:bg-primary-foreground rounded-sm font-semibold text-brand-400 cursor-pointer p-2 mr-1">
                ← Gestión masiva
              </button>
            )}
            <FileSpreadsheet className="w-5 h-5 text-brand-400" />
            {embedded ? 'Importación rápida' : 'Importar clientes'}
          </h3>
          <button onClick={onClose} className="p-1 text-muted-foreground hover:text-foreground hover:bg-secondary/50 rounded-lg transition-all cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Stepper */}
        <div className="px-6 py-3 bg-secondary/20 border-b border-border/40 flex items-center justify-around text-xs font-semibold text-muted-foreground">
          {STEP_LABELS.map((label, i) => {
            const n = (i + 1) as 1 | 2 | 3
            return (
              <div key={n} className="flex items-center gap-2">
                <span className={`flex items-center gap-1.5 transition-colors ${step === n ? 'text-brand-400 font-bold' : step > n ? 'text-emerald-400' : ''}`}>
                  {step > n ? <CheckCircle className="w-4 h-4" /> : `${n}.`} {label}
                </span>
                {n < 3 && <ArrowRight className="w-3 h-3 opacity-30" />}
              </div>
            )
          })}
        </div>

        {/* Error banner */}
        {errorMsg && (
          <div className="mx-6 mt-4 p-3 bg-red-500/10 border border-red-500/25 rounded-lg text-red-400 text-xs font-semibold flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{errorMsg}</span>
          </div>
        )}

        <div className="flex-1 overflow-y-auto p-6">

          {/* ── PASO 1: Subir ── */}
          {step === 1 && (
            <ImportUploadStep uploading={uploading} handleFileInput={handleFileInput} />
          )}

          {/* ── PASO 2: Revisar ── */}
          {step === 2 && (
            <div className="space-y-5">
              <ImportSetupSection
                assignCoordinates={assignCoordinates}
                setAssignCoordinates={setAssignCoordinates}
                defaultMedium={defaultMedium}
                setDefaultMedium={setDefaultMedium}
                fileName={fileName}
                importing={importing}
                routerHasCoords={routerHasCoords}
                selectedRouter={selectedRouter}
                selectedRouterId={selectedRouterId}
                setSelectedRouterId={setSelectedRouterId}
                setStep={setStep}
                unspecifiedMediumCount={unspecifiedMediumCount}
                dbMikroTiks={dbMikroTiks}
                fixedRouterId={fixedRouterId}
                csvRows={csvRows}
              />

              <ImportOptionsSection
                csvHeaders={csvHeaders}
                onDuplicate={onDuplicate}
                setOnDuplicate={setOnDuplicate}
                showMapping={showMapping}
                setShowMapping={setShowMapping}
                missingRequired={missingRequired}
                columnMapping={columnMapping}
                setColumnMapping={setColumnMapping}
              />

              <ImportPlansSection
                createPlan={createPlan}
                creatingPlan={creatingPlan}
                setCreatingPlan={setCreatingPlan}
                planBusy={planBusy}
                unresolvedPlans={unresolvedPlans}
                dbPlans={dbPlans}
                planMappings={planMappings}
                setPlanMappings={setPlanMappings}
              />

              <ImportValidationSection
                importing={importing}
                selectedRouterId={selectedRouterId}
                filter={filter}
                setFilter={setFilter}
                onDuplicate={onDuplicate}
                missingRequired={missingRequired}
                allValidIncluded={allValidIncluded}
                downloadErrors={downloadErrors}
                duplicates={duplicates}
                editingRow={editingRow}
                setEditingRow={setEditingRow}
                errorRows={errorRows}
                importIndexes={importIndexes}
                otherErrors={otherErrors}
                updates={updates}
                progress={progress}
                rowsResult={rowsResult}
                validIndexes={validIndexes}
                validating={validating}
                visibleRows={visibleRows}
                setOverride={setOverride}
                toggleExcluded={toggleExcluded}
                payloadRows={payloadRows}
                validation={validation}
                excluded={excluded}
                setExcluded={setExcluded}
              />

              <ImportActionsSection
                importing={importing}
                importIndexes={importIndexes}
                validating={validating}
                handleImport={handleImport}
                onClose={onClose}
              />
            </div>
          )}

          {/* ── PASO 3: Resultado ── */}
          {step === 3 && importResult && (
            <ImportResultStep importResult={importResult} downloadFailures={downloadFailures} onClose={onClose} />
          )}
        </div>
      </div>
  )

  if (embedded) return card
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">{card}</div>,
    document.body,
  )
}
