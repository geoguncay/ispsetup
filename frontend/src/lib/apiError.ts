import axios from 'axios'

/** Detalle de error que devuelve FastAPI (`{ detail: "..." }`). Solo si es texto. */
export function apiDetail(err: unknown): string | undefined {
  if (!axios.isAxiosError(err)) return undefined
  const detail: unknown = (err.response?.data as { detail?: unknown } | undefined)?.detail
  return typeof detail === 'string' ? detail : undefined
}

/** Mensaje de un error (incluye los de axios). */
export function errorMessage(err: unknown): string | undefined {
  return err instanceof Error ? err.message : undefined
}

/** True si el servidor respondió con error. False en fallos de red o de cliente. */
export function hasHttpResponse(err: unknown): boolean {
  return axios.isAxiosError(err) && err.response !== undefined
}
