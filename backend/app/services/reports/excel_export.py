"""
Export a Excel de los reportes (Ingresos, Clientes, Consumo y Mora), con openpyxl.
Incluye múltiples hojas organizadas, formatos numéricos (moneda, porcentajes),
filas de totales con fórmulas SUM y ajuste automático de ancho de columnas.
"""
from io import BytesIO

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.worksheet import Worksheet

from app.schemas.reports import (
    ClientsReport,
    ConsumptionReport,
    NetworkHealthReport,
    OverdueReport,
    RevenueReport,
)

_HEADER_FILL = PatternFill(start_color="1E3A8A", end_color="1E3A8A", fill_type="solid")
_HEADER_FONT = Font(color="FFFFFF", bold=True, size=10)
_TITLE_FONT = Font(bold=True, size=14, color="1E3A8A")
_SUBTITLE_FONT = Font(italic=True, size=9, color="4B5563")
_SECTION_FONT = Font(bold=True, size=11, color="111827")
_TOTAL_FILL = PatternFill(start_color="EEF2FF", end_color="EEF2FF", fill_type="solid")
_TOTAL_FONT = Font(bold=True, size=10, color="111827")
_ALT_FILL = PatternFill(start_color="F8FAFC", end_color="F8FAFC", fill_type="solid")
_THIN_BORDER = Border(
    left=Side(style="thin", color="E5E7EB"),
    right=Side(style="thin", color="E5E7EB"),
    top=Side(style="thin", color="E5E7EB"),
    bottom=Side(style="thin", color="E5E7EB"),
)

FMT_CURRENCY = '"$"#,##0.00'
FMT_INT = "#,##0"
FMT_PCT = '0.0"%"'
FMT_DEC = "#,##0.00"


def _format_bytes(n: int) -> str:
    value = float(n)
    for unit in ("B", "KB", "MB", "GB", "TB"):
        if value < 1024 or unit == "TB":
            return f"{value:,.1f} {unit}"
        value /= 1024
    return f"{value:,.1f} TB"


def _format_gb(n: int) -> float:
    return round(n / (1024 ** 3), 3)


def _filters_text(filters: dict[str, str]) -> str:
    if not filters:
        return "Filtros: Ninguno (todos los registros)"
    return "Filtros: " + " · ".join(f"{k}: {v}" for k, v in filters.items())


def _write_header(ws: Worksheet, title: str, period: str, filters: dict[str, str]) -> int:
    ws.cell(row=1, column=1, value=title).font = _TITLE_FONT
    ws.cell(row=2, column=1, value=period).font = _SUBTITLE_FONT
    ws.cell(row=3, column=1, value=_filters_text(filters)).font = _SUBTITLE_FONT
    return 5


def _write_kpi_block(ws: Worksheet, start_row: int, kpis: list[tuple[str, object, str | None]]) -> int:
    ws.cell(row=start_row, column=1, value="Resumen ejecutivo").font = _SECTION_FONT
    row = start_row + 1
    for label, value, num_fmt in kpis:
        c_lbl = ws.cell(row=row, column=1, value=label)
        c_lbl.font = Font(bold=True, size=10, color="374151")
        c_lbl.fill = _ALT_FILL
        c_lbl.border = _THIN_BORDER

        c_val = ws.cell(row=row, column=2, value=value)
        c_val.font = Font(size=10, color="111827")
        c_val.border = _THIN_BORDER
        if num_fmt:
            c_val.number_format = num_fmt
            c_val.alignment = Alignment(horizontal="right")
        row += 1
    return row + 2


def _write_table(
    ws: Worksheet,
    start_row: int,
    title: str,
    headers: list[str],
    rows: list[list],
    *,
    col_formats: dict[int, str] | None = None,
    sum_cols: list[int] | None = None,
) -> int:
    """
    Escribe título + tabla con formato profesional y fila opcional de totales (`SUM`).
    `col_formats` y `sum_cols` usan índices 1-based de columna.
    """
    if title:
        ws.cell(row=start_row, column=1, value=title).font = _SECTION_FONT
        header_row = start_row + 1
    else:
        header_row = start_row

    for col, header in enumerate(headers, start=1):
        cell = ws.cell(row=header_row, column=col, value=header)
        cell.fill = _HEADER_FILL
        cell.font = _HEADER_FONT
        cell.alignment = Alignment(horizontal="center", vertical="center")
        cell.border = _THIN_BORDER
    ws.row_dimensions[header_row].height = 22

    first_data = header_row + 1
    for idx, row_values in enumerate(rows):
        r = first_data + idx
        is_alt = idx % 2 == 1
        for col, value in enumerate(row_values, start=1):
            cell = ws.cell(row=r, column=col, value=value)
            cell.border = _THIN_BORDER
            if is_alt:
                cell.fill = _ALT_FILL
            if col_formats and col in col_formats:
                cell.number_format = col_formats[col]
                cell.alignment = Alignment(horizontal="right")

    last_data = first_data + len(rows) - 1
    next_row = last_data + 1

    if sum_cols and rows:
        total_row = next_row
        for col in range(1, len(headers) + 1):
            cell = ws.cell(row=total_row, column=col)
            cell.fill = _TOTAL_FILL
            cell.font = _TOTAL_FONT
            cell.border = _THIN_BORDER
            if col == 1:
                cell.value = "Total"
            elif col in sum_cols:
                letter = get_column_letter(col)
                cell.value = f"=SUM({letter}{first_data}:{letter}{last_data})"
                if col_formats and col in col_formats:
                    cell.number_format = col_formats[col]
                cell.alignment = Alignment(horizontal="right")
        next_row = total_row + 1

    return next_row + 2


def _autofit(ws: Worksheet, min_width: int = 12, max_width: int = 42) -> None:
    for col_cells in ws.columns:
        letter = get_column_letter(col_cells[0].column)
        longest = min_width
        for cell in col_cells:
            val = cell.value
            if val is None or (isinstance(val, str) and val.startswith("=")):
                continue
            length = len(str(val)) + 3
            if length > longest:
                longest = length
        ws.column_dimensions[letter].width = min(longest, max_width)


def _buffer_from(wb: Workbook) -> BytesIO:
    for ws in wb.worksheets:
        _autofit(ws)
    buffer = BytesIO()
    wb.save(buffer)
    buffer.seek(0)
    return buffer


# ── Ingresos ──────────────────────────────────────────────────────────────────
def generate_revenue_excel(report: RevenueReport) -> BytesIO:
    wb = Workbook()
    ws = wb.active
    ws.title = "Resumen"
    period = f"Período: {report.date_from.strftime('%d/%m/%Y')} — {report.date_to.strftime('%d/%m/%Y')} (agrupado por {report.group_by})"
    row = _write_header(ws, "Reporte de Ingresos", period, report.filters_applied)

    kpis = [
        ("Total recaudado", float(report.total_amount), FMT_CURRENCY),
        ("Total facturado", float(report.total_invoiced), FMT_CURRENCY),
        ("Tasa de cobranza", report.collection_rate_pct if report.collection_rate_pct is not None else "—", FMT_PCT if report.collection_rate_pct is not None else None),
        ("Pagos completados", report.total_payments, FMT_INT),
        ("Ticket promedio", float(report.avg_ticket), FMT_CURRENCY),
        ("ARPU (clientes activos)", float(report.arpu), FMT_CURRENCY),
        ("Período anterior", float(report.previous_period_amount), FMT_CURRENCY),
        ("Variación vs. anterior", report.growth_pct if report.growth_pct is not None else "—", FMT_PCT if report.growth_pct is not None else None),
    ]
    row = _write_kpi_block(ws, row, kpis)

    _write_table(
        ws,
        row,
        f"Evolución por período ({report.group_by})",
        ["Período", "Recaudado", "Facturado", "Pagos"],
        [[p.label, float(p.amount), float(p.invoiced_amount), p.payments_count] for p in report.by_period],
        col_formats={2: FMT_CURRENCY, 3: FMT_CURRENCY, 4: FMT_INT},
        sum_cols=[2, 3, 4],
    )

    ws_desglose = wb.create_sheet("Desgloses")
    r2 = _write_table(
        ws_desglose,
        1,
        "Ingresos por plan",
        ["Plan", "Monto", "% del total", "Pagos"],
        [[p.plan_name, float(p.amount), p.share_pct, p.payments_count] for p in report.by_plan],
        col_formats={2: FMT_CURRENCY, 3: FMT_PCT, 4: FMT_INT},
        sum_cols=[2, 4],
    )
    r2 = _write_table(
        ws_desglose,
        r2,
        "Ingresos por sitio",
        ["Sitio", "Monto", "% del total", "Pagos"],
        [[s.site_name, float(s.amount), s.share_pct, s.payments_count] for s in report.by_site],
        col_formats={2: FMT_CURRENCY, 3: FMT_PCT, 4: FMT_INT},
        sum_cols=[2, 4],
    )
    r2 = _write_table(
        ws_desglose,
        r2,
        "Ingresos por método de pago",
        ["Método", "Monto", "% del total", "Pagos"],
        [[m.label, float(m.amount), m.share_pct, m.payments_count] for m in report.by_method],
        col_formats={2: FMT_CURRENCY, 3: FMT_PCT, 4: FMT_INT},
        sum_cols=[2, 4],
    )
    _write_table(
        ws_desglose,
        r2,
        "Ingresos por cobrador",
        ["Usuario", "Monto", "% del total", "Pagos"],
        [[c.user_name, float(c.amount), c.share_pct, c.payments_count] for c in report.by_collector],
        col_formats={2: FMT_CURRENCY, 3: FMT_PCT, 4: FMT_INT},
        sum_cols=[2, 4],
    )
    return _buffer_from(wb)


# ── Clientes ──────────────────────────────────────────────────────────────────
def generate_clients_excel(report: ClientsReport) -> BytesIO:
    wb = Workbook()
    ws = wb.active
    ws.title = "Resumen"
    period = f"Período: {report.date_from.strftime('%d/%m/%Y')} — {report.date_to.strftime('%d/%m/%Y')}"
    row = _write_header(ws, "Reporte de Clientes", period, report.filters_applied)

    kpis = [
        ("Total clientes", report.total_clients, FMT_INT),
        ("Clientes activos", report.active_clients, FMT_INT),
        ("Clientes suspendidos", report.suspended_clients, FMT_INT),
        ("Activos en línea / fuera de línea", f"{report.online_clients} / {report.offline_clients}", None),
        ("Altas en el período", report.new_in_period, FMT_INT),
        ("Bajas en el período", report.churned_in_period, FMT_INT),
        ("Crecimiento neto", report.net_growth, FMT_INT),
        ("Reactivaciones", report.reactivated_in_period, FMT_INT),
        ("Tasa de retención", report.retention_rate_pct, FMT_PCT),
        ("Tasa de cancelación (Churn)", report.churn_rate_pct, FMT_PCT),
        ("MRR estimado (planes activos)", float(report.estimated_mrr), FMT_CURRENCY),
    ]
    row = _write_kpi_block(ws, row, kpis)

    _write_table(
        ws,
        row,
        "Evolución mensual",
        ["Mes", "Nuevos", "Suspensiones", "Auto (mora)", "Manuales", "Reactivaciones", "Bajas", "Crec. neto"],
        [
            [
                e.label,
                e.new_clients,
                e.suspended_events,
                e.auto_suspended_events,
                e.manual_suspended_events,
                e.reactivated_events,
                e.churned_clients,
                e.net_growth,
            ]
            for e in report.evolution
        ],
        col_formats=dict.fromkeys(range(2, 9), FMT_INT),
        sum_cols=[2, 3, 4, 5, 6, 7, 8],
    )

    ws_dist = wb.create_sheet("Distribución")
    r2 = _write_table(
        ws_dist,
        1,
        "Clientes por plan",
        ["Plan", "Activos", "Suspendidos", "Total", "% base", "MRR estimado"],
        [
            [p.plan_name, p.active_clients, p.suspended_clients, p.total_clients, p.share_pct, float(p.mrr)]
            for p in report.by_plan
        ],
        col_formats={2: FMT_INT, 3: FMT_INT, 4: FMT_INT, 5: FMT_PCT, 6: FMT_CURRENCY},
        sum_cols=[2, 3, 4, 6],
    )
    r2 = _write_table(
        ws_dist,
        r2,
        "Clientes por sitio",
        ["Sitio", "Activos", "Suspendidos", "Total", "% base"],
        [[s.name, s.active_clients, s.suspended_clients, s.total_clients, s.share_pct] for s in report.by_site],
        col_formats={2: FMT_INT, 3: FMT_INT, 4: FMT_INT, 5: FMT_PCT},
        sum_cols=[2, 3, 4],
    )
    r2 = _write_table(
        ws_dist,
        r2,
        "Clientes por router",
        ["Router", "Activos", "Suspendidos", "Total", "% base"],
        [[r.name, r.active_clients, r.suspended_clients, r.total_clients, r.share_pct] for r in report.by_router],
        col_formats={2: FMT_INT, 3: FMT_INT, 4: FMT_INT, 5: FMT_PCT},
        sum_cols=[2, 3, 4],
    )
    r2 = _write_table(
        ws_dist,
        r2,
        "Por medio físico",
        ["Medio", "Clientes", "% base"],
        [[m.label, m.count, m.share_pct] for m in report.by_medium],
        col_formats={2: FMT_INT, 3: FMT_PCT},
        sum_cols=[2],
    )
    _write_table(
        ws_dist,
        r2,
        "Por método de acceso",
        ["Método", "Clientes", "% base"],
        [[a.label, a.count, a.share_pct] for a in report.by_access_method],
        col_formats={2: FMT_INT, 3: FMT_PCT},
        sum_cols=[2],
    )
    return _buffer_from(wb)


# ── Consumo ───────────────────────────────────────────────────────────────────
def generate_consumption_excel(report: ConsumptionReport) -> BytesIO:
    wb = Workbook()
    ws = wb.active
    ws.title = "Resumen"
    period = f"Período: {report.date_from.strftime('%d/%m/%Y')} — {report.date_to.strftime('%d/%m/%Y')}"
    row = _write_header(ws, "Reporte de Consumo de Red", period, report.filters_applied)

    kpis = [
        ("Consumo total", _format_bytes(report.total_bytes), None),
        ("Descarga total (RX)", _format_bytes(report.total_rx_bytes), None),
        ("Subida total (TX)", _format_bytes(report.total_tx_bytes), None),
        ("Clientes con tráfico", report.active_consumers, FMT_INT),
        ("Promedio por cliente", _format_bytes(report.avg_bytes_per_client), None),
        ("Hora pico", f"{report.peak_hour:02d}:00" if report.peak_hour is not None else "—", None),
    ]
    row = _write_kpi_block(ws, row, kpis)

    _write_table(
        ws,
        row,
        "Top consumidores",
        ["Cliente", "Plan", "Router", "Descarga (GB)", "Subida (GB)", "Total (GB)", "Legible", "% red", "Bytes totales"],
        [
            [
                c.client_name,
                c.plan_name or "—",
                c.router_name or "—",
                _format_gb(c.rx_bytes),
                _format_gb(c.tx_bytes),
                _format_gb(c.total_bytes),
                _format_bytes(c.total_bytes),
                c.share_pct,
                c.total_bytes,
            ]
            for c in report.top_consumers
        ],
        col_formats={4: FMT_DEC, 5: FMT_DEC, 6: FMT_DEC, 8: FMT_PCT, 9: FMT_INT},
        sum_cols=[4, 5, 6, 9],
    )

    ws_agg = wb.create_sheet("Planes y Routers")
    r2 = _write_table(
        ws_agg,
        1,
        "Consumo por plan",
        ["Plan", "Clientes", "Promedio / cliente", "Descarga (GB)", "Subida (GB)", "Total (GB)", "% red"],
        [
            [
                p.plan_name,
                p.clients_count,
                _format_bytes(p.avg_bytes_per_client),
                _format_gb(p.rx_bytes),
                _format_gb(p.tx_bytes),
                _format_gb(p.total_bytes),
                p.share_pct,
            ]
            for p in report.by_plan
        ],
        col_formats={2: FMT_INT, 4: FMT_DEC, 5: FMT_DEC, 6: FMT_DEC, 7: FMT_PCT},
        sum_cols=[2, 4, 5, 6],
    )
    _write_table(
        ws_agg,
        r2,
        "Consumo por router",
        ["Router", "Sitio", "Clientes", "Descarga (GB)", "Subida (GB)", "Total (GB)", "% red"],
        [
            [
                r.router_name,
                r.site_name or "—",
                r.clients_count,
                _format_gb(r.rx_bytes),
                _format_gb(r.tx_bytes),
                _format_gb(r.total_bytes),
                r.share_pct,
            ]
            for r in report.by_router
        ],
        col_formats={3: FMT_INT, 4: FMT_DEC, 5: FMT_DEC, 6: FMT_DEC, 7: FMT_PCT},
        sum_cols=[3, 4, 5, 6],
    )

    ws_time = wb.create_sheet("Tendencia y Horas Pico")
    r3 = _write_table(
        ws_time,
        1,
        "Tendencia diaria",
        ["Fecha", "Descarga (GB)", "Subida (GB)", "Total (GB)", "Legible"],
        [
            [d.date, _format_gb(d.rx_bytes), _format_gb(d.tx_bytes), _format_gb(d.total_bytes), _format_bytes(d.total_bytes)]
            for d in report.daily_trend
        ],
        col_formats={2: FMT_DEC, 3: FMT_DEC, 4: FMT_DEC},
        sum_cols=[2, 3, 4],
    )
    _write_table(
        ws_time,
        r3,
        "Horas pico (hora local)",
        ["Hora", "Descarga (GB)", "Subida (GB)", "Total (GB)", "Bytes totales"],
        [
            [f"{h.hour:02d}:00", _format_gb(h.rx_bytes), _format_gb(h.tx_bytes), _format_gb(h.total_bytes), h.total_bytes]
            for h in sorted(report.peak_hours, key=lambda x: x.hour)
        ],
        col_formats={2: FMT_DEC, 3: FMT_DEC, 4: FMT_DEC, 5: FMT_INT},
        sum_cols=[2, 3, 4, 5],
    )
    return _buffer_from(wb)


# ── Mora ──────────────────────────────────────────────────────────────────────
def generate_overdue_excel(report: OverdueReport) -> BytesIO:
    wb = Workbook()
    ws = wb.active
    ws.title = "Resumen y Aging"
    period = f"Generado: {report.generated_at.strftime('%d/%m/%Y %H:%M')} UTC"
    row = _write_header(ws, "Reporte de Cartera en Mora", period, report.filters_applied)

    kpis = [
        ("Clientes en mora", report.total_clients, FMT_INT),
        ("Facturas vencidas", report.total_invoices, FMT_INT),
        ("Monto total en mora", float(report.total_amount), FMT_CURRENCY),
        ("Días promedio de mora", report.avg_days_overdue, FMT_DEC),
        ("Tasa de morosidad (% clientes)", report.overdue_rate_pct, FMT_PCT),
        ("Clientes activos / suspendidos", f"{report.active_clients_count} / {report.suspended_clients_count}", None),
        ("Monto con promesa activa", float(report.promised_amount), FMT_CURRENCY),
    ]
    row = _write_kpi_block(ws, row, kpis)

    _write_table(
        ws,
        row,
        "Antigüedad de cartera (Aging)",
        ["Tramo", "Clientes", "Facturas", "Monto", "% de la mora"],
        [[a.label, a.clients_count, a.invoices_count, float(a.amount), a.share_pct] for a in report.aging],
        col_formats={2: FMT_INT, 3: FMT_INT, 4: FMT_CURRENCY, 5: FMT_PCT},
        sum_cols=[2, 3, 4],
    )

    ws_clients = wb.create_sheet("Por Cliente")
    _write_table(
        ws_clients,
        1,
        "Deuda agrupada por cliente",
        ["Cliente", "Cédula", "Teléfono", "Estado", "Sitio", "Plan", "Facturas", "Mora máx. (días)", "Promesa", "Total adeudado"],
        [
            [
                c.client_name,
                c.cedula or "—",
                c.phone or "—",
                "Activo" if c.client_active else "Suspendido",
                c.site_name or "—",
                c.plan_name or "—",
                c.invoices_count,
                c.max_days_overdue,
                f"Activa ({c.promise_date})" if c.promise_status == "active"
                else (f"Incumplida ({c.promise_date})" if c.promise_status == "broken" else "—"),
                float(c.total_amount),
            ]
            for c in report.by_client
        ],
        col_formats={7: FMT_INT, 8: FMT_INT, 10: FMT_CURRENCY},
        sum_cols=[7, 10],
    )

    ws_inv = wb.create_sheet("Facturas Vencidas")
    _write_table(
        ws_inv,
        1,
        "Detalle de facturas vencidas",
        ["Cliente", "Cédula", "Teléfono", "Estado", "Plan", "Sitio", "Período", "Vencimiento", "Días mora", "Promesa", "Saldo"],
        [
            [
                i.client_name,
                i.cedula or "—",
                i.phone or "—",
                "Activo" if i.client_active else "Suspendido",
                i.plan_name or "—",
                i.site_name or "—",
                i.period,
                i.due_date.strftime("%d/%m/%Y"),
                i.days_overdue,
                f"Activa ({i.promise_date})" if i.promise_status == "active"
                else (f"Incumplida ({i.promise_date})" if i.promise_status == "broken" else "—"),
                float(i.amount),
            ]
            for i in report.items
        ],
        col_formats={9: FMT_INT, 11: FMT_CURRENCY},
        sum_cols=[11],
    )
    return _buffer_from(wb)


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


def generate_network_health_excel(report: NetworkHealthReport) -> BytesIO:
    wb = Workbook()
    ws = wb.active
    ws.title = "Resumen"
    period = f"Período: {report.date_from.strftime('%d/%m/%Y')} — {report.date_to.strftime('%d/%m/%Y')}"
    row = _write_header(ws, "Reporte de Salud de Red y Disponibilidad", period, report.filters_applied)

    kpis = [
        ("Disponibilidad clientes", report.client_availability_pct if report.client_availability_pct is not None else "—", FMT_PCT if report.client_availability_pct is not None else None),
        ("Disponibilidad routers (API)", report.router_uptime_pct if report.router_uptime_pct is not None else "—", FMT_PCT if report.router_uptime_pct is not None else None),
        ("Clientes activos (En línea / Offline)", f"{report.total_active_clients} ({report.online_clients} / {report.offline_clients})", None),
        ("Cortes en el período (En curso)", f"{report.total_outages} ({report.ongoing_outages})", None),
        ("Duración promedio de corte", _format_duration_sec(report.avg_outage_seconds), None),
        ("Latencia promedio (ms)", report.avg_latency_ms if report.avg_latency_ms is not None else "—", FMT_DEC if report.avg_latency_ms is not None else None),
        ("Pérdida promedio (%)", report.avg_packet_loss_pct if report.avg_packet_loss_pct is not None else "—", FMT_PCT if report.avg_packet_loss_pct is not None else None),
        ("Jitter promedio (ms)", report.avg_jitter_ms if report.avg_jitter_ms is not None else "—", FMT_DEC if report.avg_jitter_ms is not None else None),
        ("Puntaje promedio de salud", report.avg_health_score if report.avg_health_score is not None else "—", FMT_DEC if report.avg_health_score is not None else None),
        ("Desajuste de MAC detectado", report.mac_mismatch_clients, FMT_INT),
    ]
    row = _write_kpi_block(ws, row, kpis)

    _write_table(
        ws,
        row,
        "Tendencia diaria",
        ["Fecha", "Disp. clientes (%)", "Uptime routers (%)", "Cortes", "Latencia (ms)", "Pérdida (%)"],
        [
            [
                d.date,
                d.client_availability_pct if d.client_availability_pct is not None else "—",
                d.router_uptime_pct if d.router_uptime_pct is not None else "—",
                d.outages_count,
                d.avg_latency_ms if d.avg_latency_ms is not None else "—",
                d.avg_packet_loss_pct if d.avg_packet_loss_pct is not None else "—",
            ]
            for d in report.daily_trend
        ],
        col_formats={2: FMT_PCT, 3: FMT_PCT, 4: FMT_INT, 5: FMT_DEC, 6: FMT_PCT},
        sum_cols=[4],
    )

    ws_routers = wb.create_sheet("Routers")
    _write_table(
        ws_routers,
        1,
        "Salud y recursos por router",
        [
            "Router", "Sitio", "Clientes act.", "En línea", "Uptime API (%)", "Fallos sondeo",
            "API (ms)", "Disp. clientes (%)", "Cortes", "Latencia (ms)", "CPU prom (%)",
            "CPU máx (%)", "RAM prom (%)", "Temp máx (°C)",
        ],
        [
            [
                r.router_name,
                r.site_name or "—",
                r.active_clients,
                r.online_clients,
                r.router_uptime_pct if r.router_uptime_pct is not None else "—",
                r.poll_ticks_failed,
                r.avg_poll_ms if r.avg_poll_ms is not None else "—",
                r.client_availability_pct if r.client_availability_pct is not None else "—",
                r.outages_count,
                r.avg_latency_ms if r.avg_latency_ms is not None else "—",
                r.avg_cpu_pct if r.avg_cpu_pct is not None else "—",
                r.max_cpu_pct if r.max_cpu_pct is not None else "—",
                r.avg_mem_pct if r.avg_mem_pct is not None else "—",
                r.max_temp_c if r.max_temp_c is not None else "—",
            ]
            for r in report.by_router
        ],
        col_formats={
            3: FMT_INT, 4: FMT_INT, 5: FMT_PCT, 6: FMT_INT, 7: FMT_DEC,
            8: FMT_PCT, 9: FMT_INT, 10: FMT_DEC, 11: FMT_PCT, 12: FMT_INT,
            13: FMT_PCT, 14: FMT_DEC,
        },
        sum_cols=[3, 4, 6, 9],
    )

    ws_clients = wb.create_sheet("Clientes Afectados")
    _write_table(
        ws_clients,
        1,
        "Clientes con mayor afectación / alertas",
        [
            "Cliente", "Plan", "Router", "Estado actual", "Puntaje", "Nivel",
            "Disponibilidad (%)", "Cortes", "Tiempo caído", "Latencia (ms)", "Pérdida (%)", "Alertas", "Alerta principal",
        ],
        [
            [
                c.client_name,
                c.plan_name or "—",
                c.router_name or "—",
                "En línea" if c.online is True else ("Offline" if c.online is False else "Sin dato"),
                c.health_score if c.health_score is not None else "—",
                c.health_level or "—",
                c.availability_pct if c.availability_pct is not None else "—",
                c.outages_count,
                _format_duration_sec(c.downtime_seconds) if c.downtime_seconds else "—",
                c.avg_latency_ms if c.avg_latency_ms is not None else "—",
                c.avg_packet_loss_pct if c.avg_packet_loss_pct is not None else "—",
                c.alert_count,
                c.top_alert or "—",
            ]
            for c in report.affected_clients
        ],
        col_formats={5: FMT_DEC, 7: FMT_PCT, 8: FMT_INT, 10: FMT_DEC, 11: FMT_PCT, 12: FMT_INT},
        sum_cols=[8, 12],
    )

    ws_outages = wb.create_sheet("Cortes")
    _write_table(
        ws_outages,
        1,
        "Cortes en curso y recientes",
        ["Cliente", "Router", "Inicio", "Fin", "Duración", "Estado / Motivo"],
        [
            [
                o.client_name,
                o.router_name or "—",
                o.started_at.strftime("%d/%m/%Y %H:%M"),
                o.ended_at.strftime("%d/%m/%Y %H:%M") if o.ended_at else "En curso",
                _format_duration_sec(o.duration_seconds),
                "En curso" if o.ongoing else ("Volvió en línea" if o.end_reason == "online" else (o.end_reason or "Cerrado")),
            ]
            for o in report.recent_outages
        ],
    )
    return _buffer_from(wb)
