/**
 * ReportsIndexPage — /reports: tarjetas de todos los reportes, con el mismo estilo que /tools.
 */
import { Link } from 'react-router-dom'
import {
  ArrowRight, FileSpreadsheet,
  type LucideIcon,
} from 'lucide-react'
import { REPORTS } from './catalog'


interface ReportEntry {
  to: string
  icon: LucideIcon
  title: string
  description: string
}

function ReportCard({ report }: { report: ReportEntry }) {
  const Icon = report.icon
  const body = (
    <>
      <div className="flex items-start justify-between gap-3">
        <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg bg-brand-500/15">
          <Icon className="h-5 w-5 text-brand-400" />
        </div>
        <ArrowRight className="h-4 w-4 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-brand-400" />
      </div>
      <p className="mt-3 text-sm font-semibold text-foreground">{report.title}</p>
      <p className="mt-1 text-xs text-muted-foreground leading-relaxed">{report.description}</p>
    </>
  )
  return (
    <Link to={report.to} className="group glass-card p-4 transition-colors hover:border-brand-500/50 hover:bg-brand-500/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
      {body}
    </Link>
  )
}

export function ReportsIndexPage() {
  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
        <div>
          <h1 className="sm:text-2xl font-bold text-foreground flex items-center gap-2">
            <FileSpreadsheet className="w-6 h-6 text-brand-400" />
            Reportes
          </h1>
        </div>
        <div className="relative w-full sm:w-72">
        </div>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {REPORTS.map((report) => <ReportCard key={report.to} report={report} />)}
      </div>
    </div>
  )
}               

