import { apiDetail, errorMessage, hasHttpResponse } from '@/lib/apiError'
/**
 * ClientImportDialog — Asistente de importación de clientes en 3 pasos:
 *   1. Subir (CSV o Excel)  ·  2. Revisar (todo en una pantalla)  ·  3. Resultado
 *
 * El tipo de conexión (static/pppoe) se deduce por fila: columna "tipo" si existe;
 * si no, PPPoE cuando hay usuario PPPoE y estática en caso contrario.
 * La validación contra el servidor es automática y se repite al cambiar cualquier opción.
 */
import { useState, useEffect, useMemo, useRef } from 'react'
import { useDepsChanged } from '@/lib/useDepsChanged'
import { createPortal } from 'react-dom'
import {
  X, Loader2, Upload, FileSpreadsheet, ArrowRight, AlertTriangle, CheckCircle,
  Download, MapPin, Pencil, ChevronDown, ChevronUp,
} from 'lucide-react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import api from '@/services/api'
import { downloadCsv } from './csvDownload'
import { readTableFile } from './tableFile'

interface ClientImportDialogProps {
  isOpen: boolean
  onClose: () => void
  onSuccess?: () => void
  /** Dentro de «Gestión masiva»: sin overlay propio y con enlace para volver a las acciones. */
  embedded?: boolean
  onBack?: () => void
  /** Router fijo (p. ej. desde la ficha de un router): todos los clientes se asocian a él y no se puede cambiar. */
  fixedRouterId?: string
}

interface RouterOption {
  id: string
  name: string
  latitude: number | null
  longitude: number | null
}

interface PlanOption {
  id: string
  name: string
}

interface FieldDef {
  key: string
  label: string
  required?: boolean
  editable?: boolean
}

const FIELDS: FieldDef[] = [
  { key: 'apellidos',          label: 'Apellidos',                  required: true, editable: true },
  { key: 'nombres',            label: 'Nombres',                    required: true, editable: true },
  { key: 'cedula',             label: 'Cédula / RUC',               required: true, editable: true },
  { key: 'telefono',           label: 'Teléfono',                   editable: true },
  { key: 'direccion',          label: 'Dirección',                  required: true, editable: true },
  { key: 'email',              label: 'Correo electrónico',         editable: true },
  { key: 'plan',               label: 'Plan de internet' },
  { key: 'tipo',               label: 'Tipo (static / pppoe)' },
  { key: 'ip',                 label: 'IP (estático)',              editable: true },
  { key: 'mac',                label: 'MAC',                        editable: true },
  { key: 'ppp_username',       label: 'Usuario PPPoE',              editable: true },
  { key: 'ppp_password',       label: 'Contraseña PPPoE',           editable: true },
  { key: 'medio',              label: 'Medio (radio / fibra)' },
  { key: 'inicio_facturacion', label: 'Inicio de facturación (AAAA-MM-DD)' },
  { key: 'dia_inicio_periodo', label: 'Día de inicio de período (1-31)' },
]

const ALIASES: Record<string, string[]> = {
  apellidos: ['apellidos', 'apellido', 'lastname'],
  nombres: ['nombres', 'nombre', 'firstname'],
  cedula: ['cedula', 'ruc', 'identificacion', 'cedula/ruc', 'cedula ruc', 'cedula_ruc'],
  telefono: ['telefono', 'celular', 'movil', 'phone', 'whatsapp'],
  direccion: ['direccion', 'address', 'domicilio'],
  email: ['email', 'correo', 'correo electronico', 'e-mail'],
  plan: ['plan', 'plan de internet', 'servicio'],
  tipo: ['tipo', 'tipo de conexion', 'conexion', 'metodo'],
  ip: ['ip', 'direccion ip', 'ip estatica'],
  mac: ['mac', 'direccion mac'],
  ppp_username: ['ppp_username', 'usuario_ppp', 'usuario ppp', 'usuario pppoe', 'usuario'],
  ppp_password: ['ppp_password', 'contrasena_ppp', 'contrasena ppp', 'clave ppp', 'contrasena pppoe', 'contrasena', 'clave'],
  medio: ['medio', 'medium'],
  inicio_facturacion: ['inicio_facturacion', 'inicio de facturacion', 'billing_start'],
  dia_inicio_periodo: ['dia_inicio_periodo', 'dia de inicio', 'dia de corte', 'dia_corte'],
}

const STEP_LABELS = ['Subir archivo', 'Revisar', 'Resultado']
const MAX_ROWS_SHOWN = 200

// ── Utilidades ────────────────────────────────────────────────────────────────

const normalizeText = (v: string) => v.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim()

const MEDIUM_ALIASES: Record<string, string> = {
  radio: 'radio', inalambrico: 'radio', wireless: 'radio',
  fiber: 'fiber', fibra: 'fiber', 'fibra optica': 'fiber', ftth: 'fiber',
}
const normalizeMedium = (v: unknown) => {
  const raw = String(v ?? '').trim()
  return MEDIUM_ALIASES[normalizeText(raw)] ?? (raw ? raw.toLowerCase() : 'unspecified')
}
const normalizeAccess = (v: unknown, fallback: string) => {
  const t = normalizeText(String(v ?? ''))
  if (['static', 'estatico', 'ip estatica', 'ip'].includes(t)) return 'static'
  if (t === 'pppoe') return 'pppoe'
  return t || fallback
}
// Nombres y apellidos: cada palabra con inicial mayúscula (igual que el backend, que es la autoridad).
const normalizeName = (v: string) =>
  v.trim().split(/\s+/).join(' ').toLowerCase().replace(/(^|[\s\-'’.])(\p{L})/gu, (_m, p: string, c: string) => p + c.toUpperCase())

// Excel suele borrar el cero inicial de cédulas (9 dígitos) y celulares (9 dígitos que empiezan con 9).
const normalizeCedula = (v: string) => {
  const d = v.replace(/[\s.-]/g, '')
  return /^\d+$/.test(d) && (d.length === 9 || d.length === 12) ? `0${d}` : d
}
const normalizePhone = (v: string) => {
  const d = v.replace(/[\s.-]/g, '')
  return /^9\d{8}$/.test(d) ? `0${d}` : d
}
const normalizeMac = (v: string) => {
  const hex = v.replace(/[^0-9a-fA-F]/g, '')
  return hex.length === 12 && /^[0-9a-fA-F:.-]+$/.test(v.trim())
    ? hex.toUpperCase().match(/.{2}/g)!.join(':')
    : v.trim()
}

function randomCoordNear(lat: number, lng: number, radiusM = 1000) {
  const r = radiusM * Math.sqrt(Math.random())
  const angle = Math.random() * 2 * Math.PI
  return {
    latitude: lat + (r * Math.cos(angle)) / 111300,
    longitude: lng + (r * Math.sin(angle)) / (111300 * Math.cos((lat * Math.PI) / 180)),
  }
}

const downloadTemplate = () =>
  downloadCsv('plantilla_clientes.csv', [
    ['apellidos', 'nombres', 'cedula', 'telefono', 'direccion', 'email', 'plan', 'tipo', 'medio', 'ip', 'usuario_ppp', 'contraseña_ppp'],
    ['Perez Garcia', 'Juan Andres', '1710034065', '0998887766', 'Av. Amazonas 123 y Colon, Quito', 'juan@example.com', 'Plan Hogar 50Mbps', 'static', 'radio', '192.168.10.50', '', ''],
    ['Lopez Lopez', 'Maria', '1710034065', '0991112233', 'Av. 12 de Octubre, Quito', 'maria@example.com', 'Plan Hogar 50Mbps', 'pppoe', 'fibra', '', 'maria_ppp', 'clave456'],
  ])

const mappingStorageKey = (headers: string[]) =>
  `isp-import-mapping:v1:${headers.map(normalizeText).sort().join('|')}`

const isDuplicateError = (e: string) => e.includes('ya está registrad') || e.includes('ya está asignad')

// ── Componente ────────────────────────────────────────────────────────────────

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
  const [importResult, setImportResult] = useState<any>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  const [progress, setProgress] = useState<{ processed: number; total: number } | null>(null)
  const queryClient = useQueryClient()
  const openRef = useRef(isOpen)
  const validationSeq = useRef(0)
  const autoFilteredRef = useRef(false)

  const { data: dbMikroTiks = [] } = useQuery<RouterOption[]>({
    queryKey: ['routers-import-dropdown'],
    queryFn: async () => { const { data } = await api.get('/routers'); return data },
    enabled: isOpen,
  })

  const { data: dbPlans = [] } = useQuery<PlanOption[]>({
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
            <div className="space-y-6">
              <div className="relative flex flex-col items-center justify-center h-56 border-2 border-dashed border-border/80 rounded-xl hover:border-brand-500/50 transition-all bg-secondary/10 group cursor-pointer">
                <input type="file" accept=".csv,.xlsx,.txt" onChange={handleFileInput} disabled={uploading} className="absolute inset-0 opacity-0 cursor-pointer w-full h-full" />
                {uploading
                  ? <Loader2 className="w-12 h-12 text-brand-400 animate-spin mb-3" />
                  : <Upload className="w-12 h-12 text-muted-foreground group-hover:text-brand-400 transition-colors mb-3" />}
                <p className="text-sm font-semibold text-foreground">{uploading ? 'Leyendo archivo…' : 'Arrastra tu archivo aquí'}</p>
                <p className="text-xs text-muted-foreground mt-1">Excel (.xlsx) o CSV · o haz clic para seleccionar</p>
              </div>

              <div className="p-4 bg-secondary/20 border border-border/60 rounded-xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                <div className="flex items-start gap-3">
                  <Download className="w-4 h-4 text-brand-400 mt-0.5 shrink-0" />
                  <div>
                    <p className="text-sm font-semibold text-foreground">¿No tienes un archivo listo?</p>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Descarga la plantilla. Los nombres de las columnas se reconocen solos; si tu archivo usa otros, podrás asociarlos en el siguiente paso.
                    </p>
                  </div>
                </div>
                <button type="button" onClick={downloadTemplate} className="btn-secondary px-3 py-1.5 text-xs flex items-center gap-1 cursor-pointer shrink-0">
                  <Download className="w-3 h-3" /> Descargar plantilla
                </button>
              </div>
            </div>
          )}

          {/* ── PASO 2: Revisar ── */}
          {step === 2 && (
            <div className="space-y-5">
              {/* Archivo */}
              <div className="flex items-center justify-between p-3 bg-secondary/20 border border-border/60 rounded-xl text-xs">
                <span className="flex items-center gap-2 text-foreground font-semibold min-w-0">
                  <FileSpreadsheet className="w-4 h-4 text-brand-400 shrink-0" />
                  <span className="truncate">{fileName}</span>
                  <span className="text-muted-foreground font-normal shrink-0">· {csvRows.length} filas</span>
                </span>
                <button onClick={() => setStep(1)} disabled={importing} className="text-brand-400 hover:underline cursor-pointer shrink-0 ml-3 disabled:opacity-40">
                  Cambiar archivo
                </button>
              </div>

              {/* Router + ubicación */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-foreground">
                    Router de destino <span className="text-red-500">*</span>
                  </label>
                  <select value={selectedRouterId} onChange={e => setSelectedRouterId(e.target.value)} disabled={!!fixedRouterId} className="input-field cursor-pointer text-sm disabled:opacity-70 disabled:cursor-not-allowed">
                    <option value="">-- Seleccionar router --</option>
                    {dbMikroTiks.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
                  </select>
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-foreground">Medio de los clientes sin medio en el archivo</label>
                  <select value={defaultMedium} onChange={e => setDefaultMedium(e.target.value as '' | 'radio' | 'fiber')} className="input-field cursor-pointer text-sm">
                    <option value="">Sin especificar</option>
                    <option value="radio">Radio</option>
                    <option value="fiber">Fibra</option>
                  </select>
                  {unspecifiedMediumCount > 0 && (
                    <p className="text-[11px] text-amber-400">{unspecifiedMediumCount} cliente(s) quedarán con medio «sin especificar».</p>
                  )}
                </div>
                <label className={`flex items-start gap-2.5 p-3 rounded-lg border text-xs select-none ${routerHasCoords ? 'cursor-pointer bg-secondary/30 border-border/40' : 'opacity-50 cursor-not-allowed bg-secondary/10 border-border/20'}`}>
                  <input
                    type="checkbox"
                    disabled={!routerHasCoords}
                    checked={assignCoordinates && routerHasCoords}
                    onChange={() => setAssignCoordinates(v => !v)}
                    className="mt-0.5 w-3.5 h-3.5 accent-brand-500"
                  />
                  <span>
                    <span className="font-semibold text-foreground flex items-center gap-1"><MapPin className="w-3.5 h-3.5 text-brand-400" /> Ubicación aleatoria cerca del router</span>
                    <span className="text-muted-foreground block mt-0.5 leading-snug">
                      {!selectedRouter ? 'Selecciona un router.' : routerHasCoords
                        ? 'Asigna una ubicación dentro de 1 km del router, para no exponer la dirección exacta.'
                        : 'Este router no tiene coordenadas configuradas.'}
                    </span>
                  </span>
                </label>
              </div>

              {/* Clientes que ya existen */}
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <span className="font-bold text-foreground">Si la cédula ya existe:</span>
                {([['skip', 'Omitir al cliente'], ['update', 'Actualizar sus datos de contacto']] as const).map(([value, label]) => (
                  <label key={value} className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg border cursor-pointer select-none ${onDuplicate === value ? 'bg-brand-500/20 border-brand-500/50 text-brand-300' : 'bg-secondary/30 border-border/40 text-muted-foreground'}`}>
                    <input type="radio" name="on-duplicate" checked={onDuplicate === value} onChange={() => setOnDuplicate(value)} className="accent-brand-500" />
                    {label}
                  </label>
                ))}
                {onDuplicate === 'update' && (
                  <span className="text-[11px] text-muted-foreground">Actualiza nombres, teléfono, dirección y correo (solo los que vengan con valor). No cambia plan, IP ni PPPoE.</span>
                )}
              </div>

              {/* Columnas */}
              <div className={`rounded-xl border ${missingRequired.length > 0 ? 'border-amber-500/40 bg-amber-500/5' : 'border-border/60 bg-secondary/20'}`}>
                <button
                  type="button"
                  onClick={() => setShowMapping(v => !v)}
                  className="w-full flex items-center justify-between p-3 text-xs cursor-pointer"
                >
                  <span className="font-semibold text-foreground text-left">
                    {missingRequired.length > 0
                      ? `Necesito tu ayuda: falta asociar ${missingRequired.map(f => f.label).join(', ')}`
                      : `Columnas reconocidas: ${FIELDS.filter(f => columnMapping[f.key]).length} de ${csvHeaders.length}`}
                  </span>
                  <span className="flex items-center gap-1 text-brand-400 shrink-0 ml-3">
                    {showMapping ? 'Ocultar' : 'Ajustar columnas'}
                    {showMapping ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                  </span>
                </button>
                {showMapping && (
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3 p-3 pt-0">
                    {FIELDS.map(field => (
                      <div key={field.key} className="flex flex-col gap-1">
                        <label className="text-[11px] font-semibold text-foreground">
                          {field.label}{field.required && <span className="text-red-500"> *</span>}
                        </label>
                        <select
                          value={columnMapping[field.key] || ''}
                          onChange={e => setColumnMapping(m => {
                            const n = { ...m }
                            if (e.target.value) n[field.key] = e.target.value; else delete n[field.key]
                            return n
                          })}
                          className={`input-field cursor-pointer text-xs ${field.required && !columnMapping[field.key] ? 'border-amber-500/60' : ''}`}
                        >
                          <option value="">{field.required ? '-- Seleccionar columna --' : '-- Ignorar --'}</option>
                          {csvHeaders.map(h => <option key={h} value={h}>{h}</option>)}
                        </select>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Planes sin coincidencia */}
              {unresolvedPlans.length > 0 && (
                <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 space-y-2">
                  <p className="text-xs font-semibold text-amber-300">
                    {unresolvedPlans.length} plan{unresolvedPlans.length > 1 ? 'es' : ''} del archivo no coincide{unresolvedPlans.length > 1 ? 'n' : ''} con los registrados. Elige a cuál corresponde{unresolvedPlans.length > 1 ? 'n' : ''}:
                  </p>
                  <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                    {unresolvedPlans.map(name => (
                      <div key={name} className="space-y-1.5">
                        <div className="flex items-center justify-between gap-3 text-xs">
                          <span className="font-mono text-foreground truncate">{name}</span>
                          <div className="flex items-center gap-2 shrink-0">
                            <select
                              value={planMappings[name] ?? ''}
                              onChange={e => setPlanMappings(m => ({ ...m, [name]: e.target.value }))}
                              className="input-field w-56 text-xs cursor-pointer"
                            >
                              <option value="">-- Elegir plan --</option>
                              {dbPlans.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                            </select>
                            <button
                              type="button"
                              onClick={() => {
                                const mb = name.match(/(\d+)\s*m(?:b|bps)?\b/i)?.[1] ?? ''
                                setCreatingPlan(creatingPlan?.name === name ? null : { name, down: mb, up: mb, price: '' })
                              }}
                              className="text-brand-400 hover:underline cursor-pointer whitespace-nowrap"
                            >
                              Crear plan
                            </button>
                          </div>
                        </div>
                        {creatingPlan?.name === name && (
                          <div className="flex flex-wrap items-end gap-2 p-2 rounded-lg bg-secondary/30 border border-border/40 text-[11px]">
                            {([['down', 'Bajada (Mbps)'], ['up', 'Subida (Mbps)'], ['price', 'Precio mensual']] as const).map(([k, label]) => (
                              <label key={k} className="flex flex-col gap-1 w-28">
                                <span className="font-semibold text-foreground">{label}</span>
                                <input
                                  type="number" min="0" step={k === 'price' ? '0.01' : '1'}
                                  value={creatingPlan[k]}
                                  onChange={e => setCreatingPlan({ ...creatingPlan, [k]: e.target.value })}
                                  className="input-field text-xs"
                                />
                              </label>
                            ))}
                            <button
                              type="button"
                              disabled={planBusy || !(+creatingPlan.down > 0 && +creatingPlan.up > 0 && +creatingPlan.price > 0)}
                              onClick={() => void createPlan(creatingPlan)}
                              className="btn-primary px-3 py-1.5 text-xs disabled:opacity-50 flex items-center gap-1"
                            >
                              {planBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : null} Crear «{name}»
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => setPlanMappings(m => ({ ...m, ...Object.fromEntries(unresolvedPlans.map(n => [n, ''])) }))}
                    className="text-[11px] text-muted-foreground hover:text-foreground underline cursor-pointer"
                  >
                    Importar sin plan (los clientes PPPoE sin plan quedarán con error)
                  </button>
                </div>
              )}

              {/* Resultado de la validación */}
              {!selectedRouterId ? (
                <p className="text-xs text-muted-foreground text-center py-6">Selecciona el router de destino para verificar los datos.</p>
              ) : missingRequired.length > 0 ? (
                <p className="text-xs text-muted-foreground text-center py-6">Asocia las columnas obligatorias para verificar los datos.</p>
              ) : !validation ? (
                <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
                  <Loader2 className="w-4 h-4 animate-spin" /> Verificando datos…
                </div>
              ) : (
                <>
                  <div className="flex flex-wrap items-center gap-3">
                    <div className="grid grid-cols-3 gap-3 flex-1 min-w-[300px]">
                      <div className="p-3 bg-emerald-500/5 border border-emerald-500/20 rounded-xl text-center">
                        <span className="block text-xl font-bold text-emerald-400 font-mono">{validation.valid_rows}</span>
                        <span className="text-[11px] text-muted-foreground">Listos para importar</span>
                      </div>
                      <div className={`p-3 border rounded-xl text-center ${(onDuplicate === 'update' ? updates : duplicates) > 0 ? 'bg-amber-500/5 border-amber-500/20' : 'bg-secondary/20 border-border/30'}`}>
                        <span className={`block text-xl font-bold font-mono ${(onDuplicate === 'update' ? updates : duplicates) > 0 ? 'text-amber-400' : 'text-muted-foreground'}`}>
                          {onDuplicate === 'update' ? updates : duplicates}
                        </span>
                        <span className="text-[11px] text-muted-foreground">{onDuplicate === 'update' ? 'Existentes (se actualizan)' : 'Ya existen (se omiten)'}</span>
                      </div>
                      <div className={`p-3 border rounded-xl text-center ${otherErrors > 0 ? 'bg-red-500/5 border-red-500/20' : 'bg-secondary/20 border-border/30'}`}>
                        <span className={`block text-xl font-bold font-mono ${otherErrors > 0 ? 'text-red-400' : 'text-muted-foreground'}`}>{otherErrors}</span>
                        <span className="text-[11px] text-muted-foreground">Con errores</span>
                      </div>
                    </div>
                    {validating && <Loader2 className="w-4 h-4 animate-spin text-brand-400" aria-label="Verificando" />}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex gap-1.5">
                      {([['all', `Todas (${rowsResult.length})`], ['errors', `Con errores (${errorRows.length})`]] as const).map(([key, label]) => (
                        <button
                          key={key}
                          type="button"
                          onClick={() => setFilter(key)}
                          className={`px-3 py-1.5 rounded-lg border font-semibold cursor-pointer ${filter === key ? 'bg-brand-500/20 border-brand-500/50 text-brand-300' : 'bg-secondary/30 border-border/40 text-muted-foreground'}`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    {errorRows.length > 0 && (
                      <button type="button" onClick={downloadErrors} className="btn-secondary px-3 py-1.5 text-xs flex items-center gap-1 cursor-pointer">
                        <Download className="w-3 h-3" /> Descargar filas con error
                      </button>
                    )}
                  </div>

                  <div className="border border-border/60 rounded-xl overflow-hidden">
                    <div className="max-h-[34vh] overflow-y-auto">
                      <table className="w-full text-xs text-left">
                        <thead className="bg-secondary border-b border-border/60 text-muted-foreground uppercase font-bold text-[10px] sticky top-0 z-10">
                          <tr>
                            <th className="p-3 w-14">Fila</th>
                            <th className="p-3 w-48">Cliente</th>
                            <th className="p-3 w-32">Cédula</th>
                            <th className="p-3">Estado</th>
                            <th className="p-3 w-24 text-center">
                              <input
                                type="checkbox"
                                title="Incluir / excluir todos los válidos"
                                checked={allValidIncluded}
                                ref={el => { if (el) el.indeterminate = importIndexes.length > 0 && !allValidIncluded }}
                                onChange={() => setExcluded(allValidIncluded ? new Set(validIndexes) : new Set())}
                                className="w-3.5 h-3.5 rounded cursor-pointer accent-brand-500"
                              />
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border/30">
                          {visibleRows.length === 0 && (
                            <tr><td colSpan={5} className="p-6 text-center text-muted-foreground">No hay filas para mostrar.</td></tr>
                          )}
                          {visibleRows.slice(0, MAX_ROWS_SHOWN).map((row: any) => {
                            const isEditing = editingRow === row.index
                            return (
                              <FragmentRow key={row.index}>
                                <tr className={row.valid ? (excluded.has(row.index) ? 'opacity-40' : 'hover:bg-emerald-500/5') : 'bg-red-500/5 hover:bg-red-500/10'}>
                                  <td className="p-3 text-muted-foreground font-mono">{row.index + 1}</td>
                                  <td className="p-3 font-semibold text-foreground">{row.data.nombre || '—'}</td>
                                  <td className="p-3 font-mono text-muted-foreground">{row.data.cedula || '—'}</td>
                                  <td className="p-3">
                                    {row.valid ? (
                                      <span className="text-emerald-400 font-semibold flex items-center gap-1">
                                        <CheckCircle className="w-3.5 h-3.5" /> Listo
                                        {row.warnings?.length > 0 && <span className="text-amber-400 font-normal ml-2">· {row.warnings[0]}</span>}
                                      </span>
                                    ) : (
                                      <div className="text-red-400 space-y-0.5">
                                        {row.errors.map((err: string, i: number) => (
                                          <p key={i} className="flex items-start gap-1"><span>•</span><span>{err}</span></p>
                                        ))}
                                      </div>
                                    )}
                                  </td>
                                  <td className="p-3 text-center">
                                    {row.valid ? (
                                      <input
                                        type="checkbox"
                                        title="Incluir en la importación"
                                        checked={!excluded.has(row.index)}
                                        onChange={() => toggleExcluded(row.index)}
                                        className="w-3.5 h-3.5 rounded cursor-pointer accent-brand-500"
                                      />
                                    ) : (
                                      <button
                                        type="button"
                                        onClick={() => setEditingRow(isEditing ? null : row.index)}
                                        className="inline-flex items-center gap-1 text-brand-400 hover:underline cursor-pointer"
                                      >
                                        <Pencil className="w-3 h-3" /> {isEditing ? 'Cerrar' : 'Corregir'}
                                      </button>
                                    )}
                                  </td>
                                </tr>
                                {isEditing && (
                                  <tr className="bg-secondary/30">
                                    <td colSpan={5} className="p-3">
                                      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                                        {FIELDS.filter(f => f.editable).map(f => (
                                          <div key={f.key} className="flex flex-col gap-1">
                                            <label className="text-[11px] font-semibold text-foreground">{f.label}</label>
                                            <input
                                                                                            value={payloadRows[row.index]?.[f.key] ?? ''}
                                              onChange={e => setOverride(row.index, f.key, e.target.value)}
                                              className="input-field text-xs"
                                            />
                                          </div>
                                        ))}
                                      </div>
                                      <p className="text-[11px] text-muted-foreground mt-2">Los cambios se verifican automáticamente. No modifican tu archivo original.</p>
                                    </td>
                                  </tr>
                                )}
                              </FragmentRow>
                            )
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                  {visibleRows.length > MAX_ROWS_SHOWN && (
                    <p className="text-[11px] text-muted-foreground text-center">
                      Mostrando {MAX_ROWS_SHOWN} de {visibleRows.length} filas. Usa «Con errores» o descarga las filas con error para ver el resto.
                    </p>
                  )}
                </>
              )}

              {importing && progress && (
                <div className="space-y-1.5">
                  <div className="flex justify-between text-xs text-muted-foreground">
                    <span>Importando en segundo plano… puedes cerrar esta ventana; el avance queda en «Actividad».</span>
                    <span className="font-mono">{progress.processed} / {progress.total}</span>
                  </div>
                  <div className="h-2 rounded-full bg-secondary/50 overflow-hidden">
                    <div
                      className="h-full bg-emerald-500 transition-all duration-500"
                      style={{ width: `${progress.total ? Math.round((progress.processed / progress.total) * 100) : 0}%` }}
                    />
                  </div>
                </div>
              )}

              <div className="flex items-center justify-between gap-3 pt-4 border-t border-border">
                <button onClick={onClose} className="btn-secondary px-4 py-2">{importing ? 'Cerrar (sigue en segundo plano)' : 'Cancelar'}</button>
                <button
                  onClick={handleImport}
                  disabled={importing || validating || importIndexes.length === 0}
                  className="btn-primary bg-emerald-600 hover:bg-emerald-700 px-6 py-2 flex items-center gap-1.5 disabled:opacity-50"
                >
                  {importing
                    ? <><Loader2 className="w-4 h-4 animate-spin" /> Importando…</>
                    : <>Importar {importIndexes.length} cliente{importIndexes.length === 1 ? '' : 's'} <CheckCircle className="w-4 h-4" /></>}
                </button>
              </div>
            </div>
          )}

          {/* ── PASO 3: Resultado ── */}
          {step === 3 && importResult && (
            <div className="space-y-6 py-4 text-center flex flex-col items-center">
              <div className={`w-16 h-16 rounded-full flex items-center justify-center border ${importResult.failed_count > 0 || importResult.sync_pending_count > 0 ? 'bg-amber-500/10 text-amber-400 border-amber-500/20' : 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'}`}>
                <CheckCircle className="w-8 h-8" />
              </div>
              <div>
                <h4 className="text-xl font-bold text-foreground">Importación finalizada</h4>
                <p className="text-sm text-muted-foreground mt-1">Este es el resultado:</p>
              </div>
              <div className="grid gap-4 w-full max-w-xl grid-cols-2 sm:grid-cols-[repeat(auto-fit,minmax(110px,1fr))]">
                <div className="p-4 bg-emerald-500/5 border border-emerald-500/20 rounded-xl">
                  <span className="block text-2xl font-bold text-emerald-400 font-mono">{importResult.imported_count}</span>
                  <span className="text-xs text-muted-foreground">Importados</span>
                </div>
                {importResult.updated_count > 0 && (
                  <div className="p-4 bg-brand-500/5 border border-brand-500/20 rounded-xl">
                    <span className="block text-2xl font-bold text-brand-300 font-mono">{importResult.updated_count}</span>
                    <span className="text-xs text-muted-foreground">Actualizados</span>
                  </div>
                )}
                {importResult.sync_pending_count > 0 && (
                  <div className="p-4 bg-amber-500/5 border border-amber-500/20 rounded-xl">
                    <span className="block text-2xl font-bold text-amber-400 font-mono">{importResult.sync_pending_count}</span>
                    <span className="text-xs text-muted-foreground">Sync pendiente</span>
                  </div>
                )}
                <div className="p-4 bg-secondary/30 border border-border/40 rounded-xl">
                  <span className="block text-2xl font-bold text-red-400 font-mono">{importResult.failed_count}</span>
                  <span className="text-xs text-muted-foreground">Fallidos</span>
                </div>
              </div>

              {importResult.sync_pending_count > 0 && (
                <div className="w-full flex items-start gap-3 p-4 bg-amber-500/5 border border-amber-500/20 rounded-xl text-left">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <div className="text-xs text-amber-300">
                    <span className="font-semibold block mb-0.5">
                      {importResult.sync_pending_count} cliente{importResult.sync_pending_count > 1 ? 's fueron guardados' : ' fue guardado'} pero la sincronización con el router quedó pendiente.
                    </span>
                    Se ejecutará automáticamente cuando el router restablezca la conexión, o manualmente desde la página del router → <span className="font-semibold">Sync Pendiente</span>.
                  </div>
                </div>
              )}

              {importResult.failed_count > 0 && (
                <div className="w-full text-left space-y-2">
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-bold text-foreground">Clientes que no se pudieron importar</p>
                    <button type="button" onClick={downloadFailures} className="btn-secondary px-3 py-1.5 text-xs flex items-center gap-1 cursor-pointer">
                      <Download className="w-3 h-3" /> Descargar
                    </button>
                  </div>
                  <div className="border border-border/60 rounded-xl max-h-48 overflow-y-auto">
                    <table className="w-full text-xs">
                      <tbody className="divide-y divide-border/30">
                        {importResult.failures.map((f: any, i: number) => (
                          <tr key={i}>
                            <td className="p-2.5 font-semibold text-foreground">{f.name || '—'}</td>
                            <td className="p-2.5 font-mono text-muted-foreground">{f.cedula || '—'}</td>
                            <td className="p-2.5 text-red-400">{f.error}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              <button onClick={onClose} className="btn-primary px-8 py-2">Cerrar</button>
            </div>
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

// Agrupa dos <tr> hermanas (fila + editor) sin añadir nodos al DOM
function FragmentRow({ children }: { children: React.ReactNode }) {
  return <>{children}</>
}
