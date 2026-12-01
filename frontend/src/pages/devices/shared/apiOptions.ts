export interface ApiOptions {
  api_timeout: number
  api_attempts: number
  api_ssl: boolean
  api_debug: boolean
}

export const DEFAULT_API_OPTIONS: ApiOptions = {
  api_timeout: 10,
  api_attempts: 1,
  api_ssl: false,
  api_debug: false,
}

/** Al activar o quitar SSL se cambia el puerto estándar; un puerto personalizado no se toca. */
export function portForSsl(port: number, ssl: boolean): number {
  if (ssl && port === 8728) return 8729
  if (!ssl && port === 8729) return 8728
  return port
}

