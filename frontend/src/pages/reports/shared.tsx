/**
 * Piezas compartidas del módulo de reportes (reexporta los módulos de reports/).
 */
export type { ReportType, RevenuePeriodPoint, RevenueByPlan, RevenueBySite, RevenueByMethod, RevenueByCollector, RevenueReport, RevenueSlice, RevenuePeriodDetail, ClientsMonthPoint, ClientsByPlan, ClientsByLocation, ClientsByCategory, ClientsReport, TopConsumerPoint, PlanAveragePoint, PeakHourPoint, DailyConsumptionPoint, RouterConsumptionPoint, ConsumptionReport, OverdueAgingBucket, OverdueInvoicePoint, OverdueClientSummary, OverdueReport, NetworkHealthDailyPoint, RouterHealthPoint, AffectedClientPoint, OutageEventPoint, HealthLevelBucket, NetworkHealthReport } from './reportTypes'
export { TOOLTIP_STYLE, formatMoney, formatRateBps, formatShortDate, formatDuration } from './reportFormat'
export type { CatalogOption } from './useReportCatalogs'
export { useReportCatalogs } from './useReportCatalogs'
export type { DatePreset } from './datePresets'
export { DATE_PRESETS } from './datePresets'
export { KpiCard, ShareBar } from './ReportWidgets'
export { DateRangeFilters } from './DateRangeFilters'
export { ExportButtons } from './ReportExportButtons'
export { ReportHeader } from './ReportHeader'
