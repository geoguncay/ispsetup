"""
Exportación de Cierre de Caja / Pagos en PDF (ReportLab), Excel (openpyxl) y CSV.
"""
import csv
import io
from datetime import date, datetime
from xml.sax.saxutils import escape

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from reportlab.lib import colors
from reportlab.lib.pagesizes import letter
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from app.models.company import Company
from app.models.payment import ClientPayment

DEFAULT_METHOD_LABELS = {
    "cash": "Efectivo",
    "transfer": "Transferencia",
    "card": "Tarjeta",
    "deposit": "Depósito",
}

_PRIMARY = colors.HexColor("#1e3a8a")
_TEXT = colors.HexColor("#111827")
_MUTED = colors.HexColor("#6b7280")
_LINE = colors.HexColor("#d1d5db")
_ALT = colors.HexColor("#f3f4f6")


def method_label(method: str | None, catalog_labels: dict[str, str] | None = None) -> str:
    if not method:
        return "Otro"
    key = method.lower()
    if catalog_labels and key in catalog_labels:
        return catalog_labels[key]
    return DEFAULT_METHOD_LABELS.get(key, method.replace("_", " ").capitalize())


def _money(value: float, symbol: str) -> str:
    sign = "-" if value < 0 else ""
    return f"{sign}{symbol}{abs(value):,.2f}"


def _format_allocations(p: ClientPayment, symbol: str) -> str:
    parts = [
        f"Fac. {a.invoice.period}" if a.invoice else "Factura"
        for a in (p.allocations or [])
    ]
    credit = sum(float(m.amount) for m in (p.credit_movements or []) if m.kind == "overpayment")
    if credit > 0.005:
        parts.append(f"+{_money(credit, symbol)} a favor")
    if not parts:
        return "Factura" if p.invoice_id else "Abono a cuenta"
    return ", ".join(parts)


def build_payments_csv(
    rows: list[ClientPayment],
    symbol: str,
    catalog_labels: dict[str, str] | None = None,
) -> bytes:
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow([
        "Fecha", "Cliente", "Cédula", "Aplicación", "Método",
        "Cobrado por", "Referencia / Notas", "Estado", "Monto",
    ])
    for p in rows:
        writer.writerow([
            p.payment_date.strftime("%Y-%m-%d %H:%M") if p.payment_date else "",
            p.client.full_name if p.client else "",
            p.client.cedula if p.client else "",
            _format_allocations(p, symbol),
            method_label(p.method, catalog_labels),
            p.user.name if p.user else "Sistema",
            p.notes or "",
            "Anulado" if p.status == "cancelled" else "Completado",
            f"{float(p.amount or 0):.2f}",
        ])
    return ("\ufeff" + buf.getvalue()).encode("utf-8")


def build_payments_xlsx(
    rows: list[ClientPayment],
    *,
    date_from: date,
    date_to: date,
    total_collected: float,
    count: int,
    voided_count: int,
    voided_total: float,
    breakdown: dict[str, float],
    collectors: list[dict],
    symbol: str,
    filter_label: str,
    catalog_labels: dict[str, str] | None = None,
) -> bytes:
    wb = Workbook()

    header_fill = PatternFill(start_color="1E3A8A", end_color="1E3A8A", fill_type="solid")
    header_font = Font(color="FFFFFF", bold=True, size=10)
    title_font = Font(bold=True, size=14, color="1E3A8A")
    section_font = Font(bold=True, size=11, color="111827")
    sub_font = Font(italic=True, size=9, color="4B5563")
    total_fill = PatternFill(start_color="EEF2FF", end_color="EEF2FF", fill_type="solid")
    total_font = Font(bold=True, size=10, color="111827")
    alt_fill = PatternFill(start_color="F8FAFC", end_color="F8FAFC", fill_type="solid")
    muted_font = Font(color="9CA3AF", italic=True, strike=True, size=10)
    border = Border(
        left=Side(style="thin", color="E5E7EB"),
        right=Side(style="thin", color="E5E7EB"),
        top=Side(style="thin", color="E5E7EB"),
        bottom=Side(style="thin", color="E5E7EB"),
    )
    safe_sym = (symbol or "$").replace('"', "")
    money_fmt = f'"{safe_sym}"#,##0.00'
    range_str = date_from.strftime("%d/%m/%Y") if date_from == date_to else f"{date_from.strftime('%d/%m/%Y')} – {date_to.strftime('%d/%m/%Y')}"

    # ── Hoja 1: Pagos ──
    ws = wb.active
    ws.title = "Pagos"
    ws.cell(row=1, column=1, value="Cierre de Caja — Detalle de Pagos").font = title_font
    ws.cell(row=2, column=1, value=f"Periodo: {range_str} · {filter_label}").font = sub_font

    headers = ["Fecha", "Cliente", "Cédula", "Aplicación", "Método", "Cobrado por", "Referencia / Notas", "Estado", "Monto"]
    start_row = 4
    for col_idx, text in enumerate(headers, start=1):
        cell = ws.cell(row=start_row, column=col_idx, value=text)
        cell.fill = header_fill
        cell.font = header_font
        cell.alignment = Alignment(horizontal="right" if col_idx == 9 else "left", vertical="center")
        cell.border = border
    ws.row_dimensions[start_row].height = 22

    row_num = start_row + 1
    for idx, p in enumerate(rows):
        is_voided = p.status == "cancelled"
        vals = [
            p.payment_date.strftime("%Y-%m-%d %H:%M") if p.payment_date else "",
            p.client.full_name if p.client else "",
            p.client.cedula if p.client else "",
            _format_allocations(p, symbol),
            method_label(p.method, catalog_labels),
            p.user.name if p.user else "Sistema",
            p.notes or "",
            "Anulado" if is_voided else "Completado",
            float(p.amount or 0),
        ]
        for col_idx, val in enumerate(vals, start=1):
            cell = ws.cell(row=row_num, column=col_idx, value=val)
            cell.border = border
            if is_voided:
                cell.font = muted_font
            elif idx % 2 == 1:
                cell.fill = alt_fill
            if col_idx == 9:
                cell.number_format = money_fmt
                cell.alignment = Alignment(horizontal="right")
        row_num += 1

    ws.cell(row=row_num, column=1, value=f"Total recaudado ({count} pagos vigentes)").font = total_font
    tot_cell = ws.cell(row=row_num, column=9, value=round(total_collected, 2))
    tot_cell.number_format = money_fmt
    tot_cell.alignment = Alignment(horizontal="right")
    for col_idx in range(1, len(headers) + 1):
        c = ws.cell(row=row_num, column=col_idx)
        c.fill = total_fill
        c.font = total_font
        c.border = border

    widths = [18, 28, 15, 28, 16, 20, 30, 13, 14]
    for col_idx, w in enumerate(widths, start=1):
        ws.column_dimensions[get_column_letter(col_idx)].width = w
    ws.freeze_panes = f"A{start_row + 1}"

    # ── Hoja 2: Resumen de Caja ──
    ws2 = wb.create_sheet("Resumen de Caja")
    ws2.cell(row=1, column=1, value="Resumen de Caja").font = title_font
    ws2.cell(row=2, column=1, value=f"Periodo: {range_str} · Generado: {datetime.now().strftime('%Y-%m-%d %H:%M')}").font = sub_font

    r = 4
    ws2.cell(row=r, column=1, value="Desglose por método de pago").font = section_font
    r += 1
    for col_idx, text in enumerate(["Método", "Monto"], start=1):
        c = ws2.cell(row=r, column=col_idx, value=text)
        c.fill = header_fill
        c.font = header_font
        c.alignment = Alignment(horizontal="right" if col_idx == 2 else "left")
        c.border = border
    r += 1
    for key, val in breakdown.items():
        if val == 0 and key not in DEFAULT_METHOD_LABELS:
            continue
        c1 = ws2.cell(row=r, column=1, value=method_label(key, catalog_labels))
        c2 = ws2.cell(row=r, column=2, value=round(float(val), 2))
        c2.number_format = money_fmt
        c2.alignment = Alignment(horizontal="right")
        c1.border = c2.border = border
        r += 1
    for col_idx, val in ((1, "Total recaudado"), (2, round(total_collected, 2))):
        c = ws2.cell(row=r, column=col_idx, value=val)
        c.fill = total_fill
        c.font = total_font
        c.border = border
        if col_idx == 2:
            c.number_format = money_fmt
            c.alignment = Alignment(horizontal="right")

    r += 2
    ws2.cell(row=r, column=1, value="Resumen por cobrador").font = section_font
    r += 1
    for col_idx, text in enumerate(["Cobrador", "Pagos", "Total recaudado"], start=1):
        c = ws2.cell(row=r, column=col_idx, value=text)
        c.fill = header_fill
        c.font = header_font
        c.alignment = Alignment(horizontal="right" if col_idx > 1 else "left")
        c.border = border
    r += 1
    for col_item in collectors:
        c1 = ws2.cell(row=r, column=1, value=col_item["user_name"])
        c2 = ws2.cell(row=r, column=2, value=col_item["count"])
        c3 = ws2.cell(row=r, column=3, value=round(float(col_item["total"]), 2))
        c2.alignment = Alignment(horizontal="right")
        c3.number_format = money_fmt
        c3.alignment = Alignment(horizontal="right")
        c1.border = c2.border = c3.border = border
        r += 1

    if voided_count > 0:
        r += 1
        ws2.cell(
            row=r, column=1,
            value=f"Pagos anulados en el periodo (excluidos del total): {voided_count} por {_money(voided_total, symbol)}",
        ).font = sub_font

    for col_idx, w in enumerate([28, 16, 18], start=1):
        ws2.column_dimensions[get_column_letter(col_idx)].width = w

    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


def build_cash_closing_pdf(
    rows: list[ClientPayment],
    *,
    company: Company | None,
    date_from: date,
    date_to: date,
    total_collected: float,
    count: int,
    voided_count: int,
    voided_total: float,
    breakdown: dict[str, float],
    collectors: list[dict],
    symbol: str,
    filter_label: str,
    catalog_labels: dict[str, str] | None = None,
) -> bytes:
    buf = io.BytesIO()
    doc = SimpleDocTemplate(
        buf, pagesize=letter, rightMargin=36, leftMargin=36, topMargin=34, bottomMargin=36,
        title="Cierre de Caja",
    )
    base = getSampleStyleSheet()["Normal"]
    s_body = ParagraphStyle("Body", parent=base, fontName="Helvetica", fontSize=8.5, leading=11, textColor=_TEXT)
    s_muted = ParagraphStyle("Muted", parent=s_body, textColor=_MUTED, fontSize=7.5, leading=9.5)
    s_right = ParagraphStyle("Right", parent=s_body, alignment=2)
    s_h2 = ParagraphStyle("H2", parent=s_body, fontName="Helvetica-Bold", fontSize=10, textColor=_PRIMARY, spaceBefore=8, spaceAfter=4)

    range_str = date_from.strftime("%d/%m/%Y") if date_from == date_to else f"{date_from.strftime('%d/%m/%Y')} – {date_to.strftime('%d/%m/%Y')}"
    company_name = escape(company.name if company else "ISP")
    info_lines = [
        f"RUC: {company.ruc}" if company and company.ruc else None,
        company.address if company else None,
        " · ".join(x for x in [company.phone if company else None, company.email if company else None] if x) or None,
    ]
    left = Paragraph(
        f"<b><font size=13 color='#1e3a8a'>{company_name}</font></b><br/>"
        + "<br/>".join(escape(x) for x in info_lines if x),
        s_body,
    )
    right = Paragraph(
        f"<b><font size=12 color='#1e3a8a'>CIERRE DE CAJA</font></b><br/>"
        f"Periodo: {escape(range_str)}<br/>"
        f"Emitido: {datetime.now().strftime('%d/%m/%Y %H:%M')}<br/>"
        f"<font color='#6b7280'>{escape(filter_label)}</font>",
        s_right,
    )
    header = Table([[left, right]], colWidths=[300, 240])
    header.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LINEBELOW", (0, 0), (-1, 0), 1.2, _PRIMARY),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 8),
    ]))

    story = [header, Spacer(1, 10)]

    # Resumen global
    kpi_data = [
        ["Total Recaudado", "Pagos Vigentes", "Pagos Anulados"],
        [
            _money(total_collected, symbol),
            str(count),
            f"{voided_count} ({_money(voided_total, symbol)})" if voided_count else "0",
        ],
    ]
    kpi_tbl = Table(kpi_data, colWidths=[180, 180, 180])
    kpi_tbl.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), _ALT),
        ("TEXTCOLOR", (0, 0), (-1, 0), _MUTED),
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
        ("FONTSIZE", (0, 0), (-1, 0), 8),
        ("FONTNAME", (0, 1), (-1, 1), "Helvetica-Bold"),
        ("FONTSIZE", (0, 1), (-1, 1), 11),
        ("TEXTCOLOR", (0, 1), (0, 1), _PRIMARY),
        ("BOX", (0, 0), (-1, -1), 0.6, _LINE),
        ("INNERGRID", (0, 0), (-1, -1), 0.4, _LINE),
        ("TOPPADDING", (0, 0), (-1, -1), 6),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
        ("LEFTPADDING", (0, 0), (-1, -1), 8),
    ]))
    story.extend([kpi_tbl, Spacer(1, 10)])

    # Dos tablas lado a lado: por método y por cobrador
    method_rows = [["Método de pago", "Total"]]
    for key, val in breakdown.items():
        if val == 0 and key not in DEFAULT_METHOD_LABELS:
            continue
        method_rows.append([method_label(key, catalog_labels), _money(float(val), symbol)])
    method_tbl = Table(method_rows, colWidths=[165, 95])
    method_tbl.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), _PRIMARY),
        ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
        ("FONTSIZE", (0, 0), (-1, -1), 8),
        ("ALIGN", (1, 0), (1, -1), "RIGHT"),
        ("BOX", (0, 0), (-1, -1), 0.5, _LINE),
        ("INNERGRID", (0, 0), (-1, -1), 0.3, _LINE),
        ("TOPPADDING", (0, 0), (-1, -1), 4),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
        ("LEFTPADDING", (0, 0), (-1, -1), 6),
        ("RIGHTPADDING", (0, 0), (-1, -1), 6),
    ]))

    collector_rows = [["Cobrador", "Pagos", "Total"]]
    for c_item in collectors:
        collector_rows.append([c_item["user_name"], str(c_item["count"]), _money(float(c_item["total"]), symbol)])
    if len(collector_rows) == 1:
        collector_rows.append(["Sin cobros", "0", _money(0.0, symbol)])
    collector_tbl = Table(collector_rows, colWidths=[140, 45, 75])
    collector_tbl.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), _PRIMARY),
        ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
        ("FONTSIZE", (0, 0), (-1, -1), 8),
        ("ALIGN", (1, 0), (-1, -1), "RIGHT"),
        ("BOX", (0, 0), (-1, -1), 0.5, _LINE),
        ("INNERGRID", (0, 0), (-1, -1), 0.3, _LINE),
        ("TOPPADDING", (0, 0), (-1, -1), 4),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
        ("LEFTPADDING", (0, 0), (-1, -1), 6),
        ("RIGHTPADDING", (0, 0), (-1, -1), 6),
    ]))

    side = Table([[method_tbl, "", collector_tbl]], colWidths=[260, 20, 260])
    side.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0)]))
    story.extend([side, Spacer(1, 10)])

    # Tabla de transacciones
    story.append(Paragraph(f"Detalle de transacciones ({len(rows)})", s_h2))
    tx_rows = [["Fecha", "Cliente", "Aplicación", "Método", "Cobrador", "Monto"]]
    voided_row_idxs = []
    for idx, p in enumerate(rows, start=1):
        is_voided = p.status == "cancelled"
        if is_voided:
            voided_row_idxs.append(idx)
        client_txt = escape(p.client.full_name if p.client else "N/A")
        if is_voided:
            client_txt = f"<strike>{client_txt}</strike> <font color='#b91c1c'>(Anulado)</font>"
        tx_rows.append([
            p.payment_date.strftime("%d/%m/%Y %H:%M") if p.payment_date else "—",
            Paragraph(client_txt, s_body),
            Paragraph(escape(_format_allocations(p, symbol)), s_muted),
            method_label(p.method, catalog_labels),
            escape(p.user.name if p.user else "Sistema"),
            _money(float(p.amount or 0), symbol),
        ])

    tx_tbl = Table(tx_rows, colWidths=[72, 130, 128, 72, 76, 62], repeatRows=1)
    tx_style = [
        ("BACKGROUND", (0, 0), (-1, 0), _PRIMARY),
        ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
        ("FONTSIZE", (0, 0), (-1, -1), 7.5),
        ("ALIGN", (5, 0), (5, -1), "RIGHT"),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, _ALT]),
        ("BOX", (0, 0), (-1, -1), 0.5, _LINE),
        ("INNERGRID", (0, 0), (-1, -1), 0.3, _LINE),
        ("TOPPADDING", (0, 0), (-1, -1), 4),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
        ("LEFTPADDING", (0, 0), (-1, -1), 4),
        ("RIGHTPADDING", (0, 0), (-1, -1), 4),
    ]
    for r_idx in voided_row_idxs:
        tx_style.append(("TEXTCOLOR", (0, r_idx), (-1, r_idx), _MUTED))
    tx_tbl.setStyle(TableStyle(tx_style))
    story.append(tx_tbl)

    doc.build(story)
    return buf.getvalue()
