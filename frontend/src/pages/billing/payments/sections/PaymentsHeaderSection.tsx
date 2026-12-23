/**
 * Cabecera de pagos: rango de fechas y acciones (cobrar, exportar).
 */
import { Dispatch, SetStateAction } from 'react'
import { DollarSign, Download, FileSpreadsheet, FileText, Loader2, PlusCircle } from 'lucide-react'
import { ReportHeader } from '@/pages/reports/shared'
interface PaymentsHeaderSectionProps {
  customInvalid: boolean
  exporting: 'pdf' | 'xlsx' | 'csv' | null
  handleExport: (format: 'pdf' | 'xlsx' | 'csv') => Promise<void>
  rangeLabel: string
  setQuickPayOpen: Dispatch<SetStateAction<boolean>>
}

export function PaymentsHeaderSection({ customInvalid, exporting, handleExport, rangeLabel, setQuickPayOpen }: PaymentsHeaderSectionProps) {
  return (
    <>
      <ReportHeader
        title="Pagos y Caja"
        description="Cobro rápido de ventanilla, desglose por método y cobrador, y cierre de caja descargable."
        icon={DollarSign}
        periodLabel={rangeLabel || undefined}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={exporting !== null || customInvalid}
              onClick={() => handleExport('pdf')}
              className="btn-secondary !py-1.5 !px-3 text-xs disabled:opacity-50"
              title="Descargar Cierre de Caja en PDF"
            >
              {exporting === 'pdf' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
              <span>PDF</span>
            </button>
            <button
              type="button"
              disabled={exporting !== null || customInvalid}
              onClick={() => handleExport('xlsx')}
              className="btn-secondary !py-1.5 !px-3 text-xs disabled:opacity-50"
              title="Descargar Excel con Pagos y Resumen de Caja"
            >
              {exporting === 'xlsx' ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileSpreadsheet className="w-4 h-4" />}
              <span>Excel</span>
            </button>
            <button
              type="button"
              disabled={exporting !== null || customInvalid}
              onClick={() => handleExport('csv')}
              className="btn-secondary !py-1.5 !px-3 text-xs disabled:opacity-50"
            >
              {exporting === 'csv' ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileText className="w-4 h-4" />}
              <span>CSV</span>
            </button>
            <button
              type="button"
              onClick={() => setQuickPayOpen(true)}
              className="bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-xs py-1.5 px-3.5 rounded-lg inline-flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <PlusCircle className="w-4 h-4" />
              <span>Registrar cobro</span>
            </button>
          </div>
        }
      />
    </>
  )
}
