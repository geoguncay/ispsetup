/**
 * Exportación PDF/Excel de reportes con notificaciones Toast.
 */
import { useState } from 'react'
import { Download, FileSpreadsheet, Loader2 } from 'lucide-react'
import api from '@/services/api'
import { useToast } from '@/hooks/useToast'
import { ToastContainer } from '@/components/Toast'
import { ReportType } from './reportTypes'
// ── Descarga de reportes PDF / Excel ─────────────────────────────────────────
async function downloadReport(reportType: ReportType, format: 'pdf' | 'excel', params: Record<string, string>) {
  const query = new URLSearchParams(params).toString()
  const response = await api.get(`/reports/${reportType}/${format}${query ? `?${query}` : ''}`, {
    responseType: 'blob',
  })
  const ext = format === 'pdf' ? 'pdf' : 'xlsx'
  const mime = format === 'pdf'
    ? 'application/pdf'
    : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

  let filename = `reporte_${reportType}.${ext}`
  const cd = response.headers?.['content-disposition'] as string | undefined
  if (cd) {
    const match = cd.match(/filename="?([^";\s]+)"?/i)
    if (match?.[1]) filename = match[1]
  }

  const blob = new Blob([response.data], { type: mime })
  const url = window.URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.setAttribute('download', filename)
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.URL.revokeObjectURL(url)
}

export function ExportButtons({
  reportType,
  params,
  disabled = false,
  compact = false,
}: {
  reportType: ReportType
  params: Record<string, string>
  disabled?: boolean
  compact?: boolean
}) {
  const [loading, setLoading] = useState<'pdf' | 'excel' | null>(null)
  const { toasts, addToast, removeToast } = useToast()

  const handle = async (format: 'pdf' | 'excel') => {
    setLoading(format)
    try {
      await downloadReport(reportType, format, params)
      addToast(`Archivo ${format === 'pdf' ? 'PDF' : 'Excel'} descargado correctamente.`, 'success', 3000)
    } catch {
      addToast('No se pudo generar el archivo del reporte. Verifica los filtros e inténtalo de nuevo.', 'error', 5000)
    } finally {
      setLoading(null)
    }
  }

  const btnCls = compact ? 'btn-secondary !py-1.5 !px-2.5 text-xs' : 'btn-secondary text-xs sm:text-sm'

  return (
    <>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => handle('pdf')}
          disabled={disabled || loading !== null}
          className={btnCls}
        >
          {loading === 'pdf' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
          <span>PDF</span>
        </button>
        <button
          type="button"
          onClick={() => handle('excel')}
          disabled={disabled || loading !== null}
          className={btnCls}
        >
          {loading === 'excel' ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileSpreadsheet className="w-4 h-4" />}
          <span>Excel</span>
        </button>
      </div>
      <ToastContainer toasts={toasts} onClose={removeToast} />
    </>
  )
}
