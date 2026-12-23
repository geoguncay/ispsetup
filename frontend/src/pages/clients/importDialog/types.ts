/**
 * Tipos del asistente de importación de clientes.
 */
export interface ClientImportDialogProps {
  isOpen: boolean
  onClose: () => void
  onSuccess?: () => void
  /** Dentro de «Gestión masiva»: sin overlay propio y con enlace para volver a las acciones. */
  embedded?: boolean
  onBack?: () => void
  /** Router fijo (p. ej. desde la ficha de un router): todos los clientes se asocian a él y no se puede cambiar. */
  fixedRouterId?: string
}

export interface RouterOption {
  id: string
  name: string
  latitude: number | null
  longitude: number | null
}

export interface PlanOption {
  id: string
  name: string
}

export interface FieldDef {
  key: string
  label: string
  required?: boolean
  editable?: boolean
}

/** Fila que el backend no pudo importar. */
export interface ImportFailure {
  name?: string | null
  cedula?: string | null
  error: string
}

/** Resultado de la importación devuelto por el backend. */
export interface ImportResult {
  imported_count: number
  updated_count?: number
  sync_pending_count: number
  failed_count: number
  failures: ImportFailure[]
}

/** Borrador de plan creado desde la revisión de importación. */
export interface PlanDraft {
  name: string
  down: string
  up: string
  price: string
}

/** Fila validada por el servidor (con datos normalizados). */
export interface ValidationRow {
  index: number
  valid: boolean
  errors?: string[] | null
  warnings?: string[] | null
  data: Record<string, string | undefined>
}

/** Respuesta de validación del servidor. */
export interface ValidationResult {
  rows: ValidationRow[]
  invalid_rows?: number
  valid_rows?: number
}
