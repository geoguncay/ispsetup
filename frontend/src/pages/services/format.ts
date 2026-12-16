/** Utilidades sin componentes de las páginas del menú Servicios. */

/** Mensaje de error legible de una respuesta de la API (detalle de FastAPI o de validación). */
export function apiError(err: unknown, fallback: string): string {
  const detail = (err as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail
  if (typeof detail === 'string') return detail
  if (Array.isArray(detail) && detail[0]?.msg) return String(detail[0].msg).replace(/^Value error, /, '')
  return fallback
}

export function money(value: number | null | undefined): string {
  return `$${Number(value ?? 0).toFixed(2)}`
}
