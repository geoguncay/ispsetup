"""
Export a PDF de los reportes (Ingresos, Clientes, Consumo y Mora), con ReportLab.
Incluye cabecera corporativa, filtros aplicados, tarjetas KPI de resumen y tablas estilizadas.
"""
from datetime import datetime
from io import BytesIO
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.pagesizes import letter
from reportlab.lib.styles import ParagraphStyle
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from app.models.company import Company
from app.schemas.reports import (
    ClientsReport,
    ConsumptionReport,
    NetworkHealthReport,
    OverdueReport,
    RevenueReport,
)

_HEADER_BG = colors.HexColor("#1e3a8a")
_KPI_BG = colors.HexColor("#f8fafc")
_KPI_BORDER = colors.HexColor("#cbd5e1")
_ROW_ALT_BG = colors.HexColor("#f3f4f6")
_TEXT = colors.HexColor("#111827")
_MUTED = colors.HexColor("#6b7280")

_COMPANY_STYLE = ParagraphStyle(
    "report_company", fontName="Helvetica-Bold", fontSize=16, leading=20, textColor=_HEADER_BG
)
_TITLE_STYLE = ParagraphStyle(
    "report_title", fontName="Helvetica-Bold", fontSize=13, leading=17, textColor=_TEXT
)
_SUBTITLE_STYLE = ParagraphStyle(
    "report_subtitle", fontName="Helvetica", fontSize=9, leading=12, textColor=_MUTED
)
_SECTION_STYLE = ParagraphStyle(
    "report_section", fontName="Helvetica-Bold", fontSize=10.5, leading=14, textColor=_HEADER_BG, spaceBefore=6
)
_KPI_LABEL_STYLE = ParagraphStyle(
    "kpi_label", fontName="Helvetica", fontSize=7.5, leading=10, textColor=_MUTED
)
_KPI_VALUE_STYLE = ParagraphStyle(
    "kpi_value", fontName="Helvetica-Bold", fontSize=11, leading=14, textColor=_TEXT
)
_EMPTY_STYLE = ParagraphStyle(
    "report_empty", fontName="Helvetica-Oblique", fontSize=9, leading=12, textColor=_MUTED
)


def _base_doc() -> tuple[BytesIO, SimpleDocTemplate, list]:
    buffer = BytesIO()
    doc = SimpleDocTemplate(
        buffer, pagesize=letter, rightMargin=36, leftMargin=36, topMargin=36, bottomMargin=36
    )
    return buffer, doc, []


def _title_block(
    story: list,
    title: str,
    company: Company | None,
    subtitle: str,
    filters: dict[str, str] | None = None,
) -> None:
    company_name = company.name if company and company.name else "ISP SETUP"
    story.append(Paragraph(escape(company_name), _COMPANY_STYLE))
    story.append(Paragraph(escape(title), _TITLE_STYLE))
    story.append(Paragraph(escape(subtitle), _SUBTITLE_STYLE))
    if filters:
        f_line = "Filtros aplicados: " + " · ".join(f"{k}: {v}" for k, v in filters.items())
        story.append(Paragraph(escape(f_line), _SUBTITLE_STYLE))
    story.append(Spacer(1, 10))


def _kpi_grid(kpis: list[tuple[str, str]], cols: int = 4) -> Table:
    """Tarjetas KPI en grilla de `cols` columnas (540pt útiles en carta)."""
    usable_width = 540.0
    col_w = usable_width / cols
    rows: list[list] = []
    for i in range(0, len(kpis), cols):
        chunk = kpis[i:i + cols]
        while len(chunk) < cols:
            chunk.append(("", ""))
        rows.append([
            [
                Paragraph(escape(lbl), _KPI_LABEL_STYLE),
                Paragraph(escape(val), _KPI_VALUE_STYLE),
            ]
            for lbl, val in chunk
        ])
    t = Table(rows, colWidths=[col_w] * cols)
    t.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), _KPI_BG),
        ("BOX", (0, 0), (-1, -1), 0.5, _KPI_BORDER),
        ("INNERGRID", (0, 0), (-1, -1), 0.5, _KPI_BORDER),
        ("TOPPADDING", (0, 0), (-1, -1), 6),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
        ("LEFTPADDING", (0, 0), (-1, -1), 8),
        ("RIGHTPADDING", (0, 0), (-1, -1), 8),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
    ]))
    return t


def _table(
    data: list[list[str]],
    col_widths: list[float] | None = None,
    right_align_cols: list[int] | None = None,
) -> Table:
    table = Table(data, colWidths=col_widths, repeatRows=1)
    style = [
        ("BACKGROUND", (0, 0), (-1, 0), _HEADER_BG),
        ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
        ("FONTSIZE", (0, 0), (-1, -1), 8.5),
        ("TEXTCOLOR", (0, 1), (-1, -1), _TEXT),
        ("GRID", (0, 0), (-1, -1), 0.4, colors.HexColor("#d1d5db")),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, _ROW_ALT_BG]),
        ("TOPPADDING", (0, 0), (-1, -1), 4),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
        ("LEFTPADDING", (0, 0), (-1, -1), 5),
        ("RIGHTPADDING", (0, 0), (-1, -1), 5),
    ]
    for col in right_align_cols or []:
        style.append(("ALIGN", (col, 1), (col, -1), "RIGHT"))
    table.setStyle(TableStyle(style))
    return table


def _period_range_label(date_from: datetime, date_to: datetime) -> str:
    return f"Período: {date_from.strftime('%d/%m/%Y')} — {date_to.strftime('%d/%m/%Y')}"


def _format_bytes(n: int) -> str:
    value = float(n)
    for unit in ("B", "KB", "MB", "GB", "TB"):
        if value < 1024 or unit == "TB":
            return f"{value:,.1f} {unit}"
        value /= 1024
    return f"{value:,.1f} TB"


# ── Ingresos ──────────────────────────────────────────────────────────────────
def generate_revenue_pdf(report: RevenueReport, company: Company | None = None) -> BytesIO:
    buffer, doc, story = _base_doc()
    _title_block(
        story,
        "Reporte de Ingresos",
        company,
        f"{_period_range_label(report.date_from, report.date_to)} · Agrupación: {report.group_by}",
        report.filters_applied,
    )

    growth_str = f"{report.growth_pct:+.1f}%" if report.growth_pct is not None else "—"
    rate_str = f"{report.collection_rate_pct:.1f}%" if report.collection_rate_pct is not None else "—"
    story.append(_kpi_grid([
        ("Total recaudado", f"${report.total_amount:,.2f}"),
        ("Total facturado", f"${report.total_invoiced:,.2f}"),
        ("Tasa de cobranza", rate_str),
        ("Variación vs. anterior", growth_str),
        ("Pagos", str(report.total_payments)),
        ("Ticket promedio", f"${report.avg_ticket:,.2f}"),
        ("ARPU (activos)", f"${report.arpu:,.2f}"),
        ("Período anterior", f"${report.previous_period_amount:,.2f}"),
    ], cols=4))
    story.append(Spacer(1, 12))

    story.append(Paragraph(f"Evolución por período ({escape(report.group_by)})", _SECTION_STYLE))
    if report.by_period:
        rows = [["Período", "Recaudado", "Facturado", "Pagos"]] + [
            [p.label, f"${p.amount:,.2f}", f"${p.invoiced_amount:,.2f}", str(p.payments_count)]
            for p in report.by_period
        ]
        story.append(_table(rows, col_widths=[140, 140, 140, 120], right_align_cols=[1, 2, 3]))
    else:
        story.append(Paragraph("Sin pagos registrados en el período.", _EMPTY_STYLE))
    story.append(Spacer(1, 10))

    if report.by_method:
        story.append(Paragraph("Por método de pago", _SECTION_STYLE))
        rows = [["Método", "Monto", "%", "Pagos"]] + [
            [m.label, f"${m.amount:,.2f}", f"{m.share_pct:.1f}%", str(m.payments_count)]
            for m in report.by_method
        ]
        story.append(_table(rows, col_widths=[200, 130, 100, 110], right_align_cols=[1, 2, 3]))
        story.append(Spacer(1, 10))

    if report.by_plan:
        story.append(Paragraph("Por plan", _SECTION_STYLE))
        rows = [["Plan", "Monto", "%", "Pagos"]] + [
            [p.plan_name, f"${p.amount:,.2f}", f"{p.share_pct:.1f}%", str(p.payments_count)]
            for p in report.by_plan
        ]
        story.append(_table(rows, col_widths=[220, 120, 100, 100], right_align_cols=[1, 2, 3]))
        story.append(Spacer(1, 10))

    if report.by_site:
        story.append(Paragraph("Por sitio", _SECTION_STYLE))
        rows = [["Sitio", "Monto", "%", "Pagos"]] + [
            [s.site_name, f"${s.amount:,.2f}", f"{s.share_pct:.1f}%", str(s.payments_count)]
            for s in report.by_site
        ]
        story.append(_table(rows, col_widths=[220, 120, 100, 100], right_align_cols=[1, 2, 3]))
        story.append(Spacer(1, 10))

    if report.by_collector:
        story.append(Paragraph("Por cobrador", _SECTION_STYLE))
        rows = [["Usuario", "Monto", "%", "Pagos"]] + [
            [c.user_name, f"${c.amount:,.2f}", f"{c.share_pct:.1f}%", str(c.payments_count)]
            for c in report.by_collector
        ]
        story.append(_table(rows, col_widths=[220, 120, 100, 100], right_align_cols=[1, 2, 3]))

    doc.build(story)
    buffer.seek(0)
    return buffer


# ── Clientes ──────────────────────────────────────────────────────────────────
def generate_clients_pdf(report: ClientsReport, company: Company | None = None) -> BytesIO:
    buffer, doc, story = _base_doc()
    _title_block(
        story,
        "Reporte de Clientes",
        company,
        _period_range_label(report.date_from, report.date_to),
        report.filters_applied,
    )

    story.append(_kpi_grid([
        ("Total clientes", str(report.total_clients)),
        ("Activos / Suspendidos", f"{report.active_clients} / {report.suspended_clients}"),
        ("Crecimiento neto", f"{report.net_growth:+d}"),
        ("MRR estimado", f"${report.estimated_mrr:,.2f}"),
        ("Altas período", str(report.new_in_period)),
        ("Bajas / Churn", f"{report.churned_in_period} ({report.churn_rate_pct:.1f}%)"),
        ("Reactivaciones", str(report.reactivated_in_period)),
        ("En línea / Retención", f"{report.online_clients} · {report.retention_rate_pct:.1f}%"),
    ], cols=4))
    story.append(Spacer(1, 12))

    story.append(Paragraph("Evolución mensual", _SECTION_STYLE))
    rows = [["Mes", "Nuevos", "Susp. (Auto/Man)", "Reactiv.", "Bajas", "Neto"]] + [
        [
            e.label,
            str(e.new_clients),
            f"{e.suspended_events} ({e.auto_suspended_events}/{e.manual_suspended_events})",
            str(e.reactivated_events),
            str(e.churned_clients),
            f"{e.net_growth:+d}",
        ]
        for e in report.evolution
    ]
    story.append(_table(rows, col_widths=[80, 70, 130, 85, 85, 90], right_align_cols=[1, 2, 3, 4, 5]))
    story.append(Spacer(1, 10))

    if report.by_plan:
        story.append(Paragraph("Distribución por plan", _SECTION_STYLE))
        rows = [["Plan", "Activos", "Susp.", "Total", "%", "MRR"]] + [
            [
                p.plan_name, str(p.active_clients), str(p.suspended_clients),
                str(p.total_clients), f"{p.share_pct:.1f}%", f"${p.mrr:,.2f}",
            ]
            for p in report.by_plan
        ]
        story.append(_table(rows, col_widths=[175, 65, 65, 65, 65, 105], right_align_cols=[1, 2, 3, 4, 5]))
        story.append(Spacer(1, 10))

    if report.by_site:
        story.append(Paragraph("Distribución por sitio", _SECTION_STYLE))
        rows = [["Sitio", "Activos", "Suspendidos", "Total", "%"]] + [
            [s.name, str(s.active_clients), str(s.suspended_clients), str(s.total_clients), f"{s.share_pct:.1f}%"]
            for s in report.by_site
        ]
        story.append(_table(rows, col_widths=[210, 85, 85, 80, 80], right_align_cols=[1, 2, 3, 4]))

    doc.build(story)
    buffer.seek(0)
    return buffer


# ── Consumo ───────────────────────────────────────────────────────────────────
def generate_consumption_pdf(report: ConsumptionReport, company: Company | None = None) -> BytesIO:
    buffer, doc, story = _base_doc()
    _title_block(
        story,
        "Reporte de Consumo de Red",
        company,
        _period_range_label(report.date_from, report.date_to),
        report.filters_applied,
    )

    story.append(_kpi_grid([
        ("Consumo total", _format_bytes(report.total_bytes)),
        ("Descarga (RX)", _format_bytes(report.total_rx_bytes)),
        ("Subida (TX)", _format_bytes(report.total_tx_bytes)),
        ("Hora pico", f"{report.peak_hour:02d}:00" if report.peak_hour is not None else "—"),
        ("Clientes medidos", str(report.active_consumers)),
        ("Promedio / cliente", _format_bytes(report.avg_bytes_per_client)),
        ("Días con datos", str(len(report.daily_trend))),
        ("Routers activos", str(len(report.by_router))),
    ], cols=4))
    story.append(Spacer(1, 12))

    story.append(Paragraph("Top consumidores", _SECTION_STYLE))
    if report.top_consumers:
        rows = [["Cliente", "Plan", "RX", "TX", "Total", "%"]] + [
            [
                c.client_name, c.plan_name or "—", _format_bytes(c.rx_bytes),
                _format_bytes(c.tx_bytes), _format_bytes(c.total_bytes), f"{c.share_pct:.1f}%",
            ]
            for c in report.top_consumers
        ]
        story.append(_table(rows, col_widths=[145, 95, 75, 75, 85, 65], right_align_cols=[2, 3, 4, 5]))
    else:
        story.append(Paragraph("Sin datos de tráfico en el período.", _EMPTY_STYLE))
    story.append(Spacer(1, 10))

    if report.by_plan:
        story.append(Paragraph("Consumo por plan", _SECTION_STYLE))
        rows = [["Plan", "Clientes", "Prom./cliente", "Total", "%"]] + [
            [
                p.plan_name, str(p.clients_count), _format_bytes(p.avg_bytes_per_client),
                _format_bytes(p.total_bytes), f"{p.share_pct:.1f}%",
            ]
            for p in report.by_plan
        ]
        story.append(_table(rows, col_widths=[180, 70, 110, 110, 70], right_align_cols=[1, 2, 3, 4]))
        story.append(Spacer(1, 10))

    if report.by_router:
        story.append(Paragraph("Consumo por router", _SECTION_STYLE))
        rows = [["Router", "Sitio", "Clientes", "Total", "%"]] + [
            [
                r.router_name, r.site_name or "—", str(r.clients_count),
                _format_bytes(r.total_bytes), f"{r.share_pct:.1f}%",
            ]
            for r in report.by_router
        ]
        story.append(_table(rows, col_widths=[140, 120, 70, 130, 80], right_align_cols=[2, 3, 4]))
        story.append(Spacer(1, 10))

    if report.peak_hours:
        story.append(Paragraph("Top horas pico", _SECTION_STYLE))
        rows = [["Hora", "Descarga (RX)", "Subida (TX)", "Total"]] + [
            [
                f"{h.hour:02d}:00", _format_bytes(h.rx_bytes),
                _format_bytes(h.tx_bytes), _format_bytes(h.total_bytes),
            ]
            for h in report.peak_hours[:10]
        ]
        story.append(_table(rows, col_widths=[100, 150, 145, 145], right_align_cols=[1, 2, 3]))

    doc.build(story)
    buffer.seek(0)
    return buffer


# ── Mora ──────────────────────────────────────────────────────────────────────
def generate_overdue_pdf(report: OverdueReport, company: Company | None = None) -> BytesIO:
    buffer, doc, story = _base_doc()
    _title_block(
        story,
        "Reporte de Cartera en Mora",
        company,
        f"Generado: {report.generated_at.strftime('%d/%m/%Y %H:%M')} UTC",
        report.filters_applied,
    )

    story.append(_kpi_grid([
        ("Clientes en mora", str(report.total_clients)),
        ("Facturas vencidas", str(report.total_invoices)),
        ("Monto total", f"${report.total_amount:,.2f}"),
        ("Días promedio mora", f"{report.avg_days_overdue:.1f} d"),
        ("Tasa morosidad", f"{report.overdue_rate_pct:.1f}%"),
        ("Activos / Susp.", f"{report.active_clients_count} / {report.suspended_clients_count}"),
        ("Promesas activas", str(report.promised_clients_count)),
        ("Monto prometido", f"${report.promised_amount:,.2f}"),
    ], cols=4))
    story.append(Spacer(1, 12))

    if report.aging:
        story.append(Paragraph("Antigüedad de cartera (Aging)", _SECTION_STYLE))
        rows = [["Tramo", "Clientes", "Facturas", "Monto", "%"]] + [
            [a.label, str(a.clients_count), str(a.invoices_count), f"${a.amount:,.2f}", f"{a.share_pct:.1f}%"]
            for a in report.aging
        ]
        story.append(_table(rows, col_widths=[150, 90, 90, 120, 90], right_align_cols=[1, 2, 3, 4]))
        story.append(Spacer(1, 10))

    story.append(Paragraph("Detalle de facturas vencidas", _SECTION_STYLE))
    if report.items:
        rows = [["Cliente", "Estado", "Plan", "Período", "Venc.", "Días", "Saldo"]] + [
            [
                i.client_name,
                "Activo" if i.client_active else "Susp.",
                i.plan_name or "—",
                i.period,
                i.due_date.strftime("%d/%m/%Y"),
                str(i.days_overdue),
                f"${i.amount:,.2f}",
            ]
            for i in report.items
        ]
        story.append(_table(rows, col_widths=[145, 55, 95, 65, 65, 45, 70], right_align_cols=[5, 6]))
    else:
        story.append(Paragraph("No existen facturas en mora con los filtros seleccionados.", _EMPTY_STYLE))

    doc.build(story)
    buffer.seek(0)
    return buffer


# ── Salud de red y disponibilidad ────────────────────────────────────────────
def _format_duration_sec(seconds: int) -> str:
    if seconds < 60:
        return f"{seconds}s"
    mins, sec = divmod(seconds, 60)
    if mins < 60:
        return f"{mins}m {sec}s" if sec else f"{mins}m"
    hours, mins = divmod(mins, 60)
    if hours < 24:
        return f"{hours}h {mins}m" if mins else f"{hours}h"
    days, hours = divmod(hours, 24)
    return f"{days}d {hours}h"


def generate_network_health_pdf(report: NetworkHealthReport, company: Company | None = None) -> BytesIO:
    buffer, doc, story = _base_doc()
    _title_block(
        story,
        "Reporte de Salud de Red y Disponibilidad",
        company,
        _period_range_label(report.date_from, report.date_to),
        report.filters_applied,
    )

    story.append(_kpi_grid([
        ("Disp. clientes", f"{report.client_availability_pct:.2f}%" if report.client_availability_pct is not None else "—"),
        ("Uptime routers", f"{report.router_uptime_pct:.2f}%" if report.router_uptime_pct is not None else "—"),
        ("En línea / Offline", f"{report.online_clients} / {report.offline_clients}"),
        ("Cortes (En curso)", f"{report.total_outages} ({report.ongoing_outages})"),
        ("Latencia prom.", f"{report.avg_latency_ms:.1f} ms" if report.avg_latency_ms is not None else "—"),
        ("Pérdida prom.", f"{report.avg_packet_loss_pct:.2f}%" if report.avg_packet_loss_pct is not None else "—"),
        ("Salud promedio", f"{report.avg_health_score:.1f} / 100" if report.avg_health_score is not None else "—"),
        ("Corte promedio", _format_duration_sec(report.avg_outage_seconds) if report.total_outages else "—"),
    ], cols=4))
    story.append(Spacer(1, 12))

    if report.by_router:
        story.append(Paragraph("Salud y recursos por router", _SECTION_STYLE))
        rows = [["Router", "Sitio", "On/Act", "Uptime", "Disp.Cli", "Cortes", "CPU%", "RAM%"]] + [
            [
                r.router_name,
                r.site_name or "—",
                f"{r.online_clients}/{r.active_clients}",
                f"{r.router_uptime_pct:.1f}%" if r.router_uptime_pct is not None else "—",
                f"{r.client_availability_pct:.1f}%" if r.client_availability_pct is not None else "—",
                str(r.outages_count),
                f"{r.avg_cpu_pct:.0f}%" if r.avg_cpu_pct is not None else "—",
                f"{r.avg_mem_pct:.0f}%" if r.avg_mem_pct is not None else "—",
            ]
            for r in report.by_router
        ]
        story.append(_table(rows, col_widths=[105, 85, 55, 65, 65, 50, 55, 60], right_align_cols=[2, 3, 4, 5, 6, 7]))
        story.append(Spacer(1, 10))

    if report.affected_clients:
        story.append(Paragraph("Clientes con mayor afectación", _SECTION_STYLE))
        rows = [["Cliente", "Router", "Estado", "Salud", "Disp.", "Cortes", "Lat./Pérd."]] + [
            [
                c.client_name,
                c.router_name or "—",
                "Online" if c.online is True else ("Offline" if c.online is False else "—"),
                f"{c.health_score:.0f}" if c.health_score is not None else "—",
                f"{c.availability_pct:.1f}%" if c.availability_pct is not None else "—",
                str(c.outages_count),
                f"{c.avg_latency_ms:.0f}ms / {c.avg_packet_loss_pct:.1f}%"
                if (c.avg_latency_ms is not None and c.avg_packet_loss_pct is not None)
                else (f"{c.avg_latency_ms:.0f}ms" if c.avg_latency_ms is not None else "—"),
            ]
            for c in report.affected_clients[:20]
        ]
        story.append(_table(rows, col_widths=[135, 90, 55, 50, 60, 50, 100], right_align_cols=[3, 4, 5, 6]))
        story.append(Spacer(1, 10))

    if report.recent_outages:
        story.append(Paragraph("Cortes recientes / en curso", _SECTION_STYLE))
        rows = [["Cliente", "Router", "Inicio", "Duración", "Estado"]] + [
            [
                o.client_name,
                o.router_name or "—",
                o.started_at.strftime("%d/%m/%Y %H:%M"),
                _format_duration_sec(o.duration_seconds),
                "En curso" if o.ongoing else ("Volvió" if o.end_reason == "online" else (o.end_reason or "Cerrado")),
            ]
            for o in report.recent_outages[:20]
        ]
        story.append(_table(rows, col_widths=[155, 115, 105, 80, 85], right_align_cols=[3]))

    doc.build(story)
    buffer.seek(0)
    return buffer
