import api from '@/services/api'

/** Últimos `count` meses (el actual primero) como { value: 'AAAA-MM', label: 'noviembre de 2026' }. */
export function recentMonths(count = 12, today = new Date()) {
  const fmt = new Intl.DateTimeFormat('es', { month: 'long', year: 'numeric' })
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(today.getFullYear(), today.getMonth() - i, 1)
    return { value: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`, label: fmt.format(d) }
  })
}

/** Descarga las estadísticas en PDF o Excel con el nombre que propone el backend. */
export async function downloadStats(clientId: string, params: Record<string, string>, format: 'pdf' | 'xlsx') {
  const response = await api.get(`/clients/${clientId}/stats/export`, {
    params: { ...params, format }, responseType: 'blob',
  })
  const disposition = String(response.headers['content-disposition'] ?? '')
  const filename = /filename="?([^";]+)"?/.exec(disposition)?.[1] ?? `estadisticas.${format}`
  const url = window.URL.createObjectURL(new Blob([response.data], {
    type: String(response.headers['content-type'] ?? 'application/octet-stream'),
  }))
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.URL.revokeObjectURL(url)
}
