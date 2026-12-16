"""
Documentos de facturación para el cliente (Fase 4): factura en PDF y estado de cuenta en PDF y Excel.

La factura usa las líneas guardadas (`invoice_items`); si es antigua y no las tiene, una sola línea con el
monto real. El estado de cuenta sale del mismo libro mayor que la pestaña (`billing_report.build_ledger`),
así el documento y la pantalla siempre cuadran.
"""
from dataclasses import dataclass, field
from datetime import date, datetime, time
from io import BytesIO
from xml.sax.saxutils import escape

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from reportlab.lib import colors
from reportlab.lib.pagesizes import letter
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle
from sqlalchemy.orm import Session

from app.models.client import Client
from app.models.company import Company
from app.models.invoice import Invoice
from app.services.billing_ledger import money
from app.services.billing_report import (
    LedgerRow,
    billing_summary,
    build_ledger,
    effective_status,
    filter_ledger,
    naive,
)

_PRIMARY = colors.HexColor("#1e3a8a")
_TEXT = colors.HexColor("#111827")
_MUTED = colors.HexColor("#6b7280")
_LINE = colors.HexColor("#d1d5db")
_ALT = colors.HexColor("#f3f4f6")

STATUS_LABELS = {
    "pending": "Pendiente", "partial": "Abonada", "overdue": "Vencida", "paid": "Pagada",
    "cancelled": "Anulada", "completed": "Aplicado", "adjustment": "A favor",
    "manual": "Abono", "credit_note": "Nota crédito", "suspended": "Suspendido", "reactivated": "Reactivado",
}
METHOD_LABELS = {"cash": "Efectivo", "transfer": "Transferencia", "card": "Tarjeta", "deposit": "Depósito"}
TYPE_LABELS = {"invoice": "Factura", "payment": "Pago", "credit": "Ajuste", "event": "Evento"}
AGING_LABELS = (
    ("current", "Al corriente"), ("1_30", "1–30 días"), ("31_60", "31–60 días"),
    ("61_90", "61–90 días"), ("90_plus", "Más de 90 días"),
)
DISCLAIMER = "Documento informativo generado por el sistema; no sustituye al comprobante electrónico autorizado."


def _usd(value: float) -> str:
    sign = "-" if value < 0 else ""
    return f"{sign}${abs(value):,.2f}"


def _d(value: datetime | date | None) -> str:
    return value.strftime("%d/%m/%Y") if value else "—"


def invoice_number(invoice: Invoice) -> str:
    """Identificador legible: periodo + 8 primeros caracteres del id (no hay numeración fiscal propia)."""
    return f"{invoice.period.replace('/', '-')}-{invoice.id.hex[:8].upper()}"


# ── Estilos comunes ──────────────────────────────────────────────────────────

def _styles() -> dict[str, ParagraphStyle]:
    base = getSampleStyleSheet()["Normal"]
    body = ParagraphStyle("Body", parent=base, fontName="Helvetica", fontSize=9, leading=12, textColor=_TEXT)
    return {
        "body": body,
        "muted": ParagraphStyle("Muted", parent=body, textColor=_MUTED, fontSize=8, leading=10),
        "bold": ParagraphStyle("Bold", parent=body, fontName="Helvetica-Bold"),
        "right": ParagraphStyle("Right", parent=body, alignment=2),
        "right_bold": ParagraphStyle("RightBold", parent=body, alignment=2, fontName="Helvetica-Bold"),
        "h2": ParagraphStyle("H2", parent=body, fontName="Helvetica-Bold", fontSize=10, textColor=_PRIMARY,
                             spaceBefore=6, spaceAfter=4),
    }


def _doc(buffer: BytesIO, title: str) -> SimpleDocTemplate:
    return SimpleDocTemplate(buffer, pagesize=letter, rightMargin=40, leftMargin=40, topMargin=36,
                             bottomMargin=40, title=title)


def _header(company: Company | None, title: str, lines: list[str], s: dict) -> Table:
    name = escape(company.name if company else "ISP")
    info = [f"RUC: {company.ruc}" if company and company.ruc else None,
            company.address if company else None,
            " · ".join(x for x in [company.phone if company else None, company.email if company else None] if x) or None]
    left = Paragraph(
        f"<b><font size=14 color='#1e3a8a'>{name}</font></b><br/>"
        + "<br/>".join(escape(x) for x in info if x), s["body"])
    right = Paragraph(
        f"<b><font size=13 color='#1e3a8a'>{escape(title)}</font></b><br/>" + "<br/>".join(lines), s["right"])
    table = Table([[left, right]], colWidths=[300, 232])
    table.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LINEBELOW", (0, 0), (-1, 0), 1.2, _PRIMARY),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 10),
    ]))
    return table


def _client_block(client: Client, s: dict) -> Paragraph:
    contact = " · ".join(x for x in [client.phone, client.email] if x)
    return Paragraph(
        f"<font color='#6b7280'>CLIENTE</font><br/><b>{escape(client.full_name)}</b> — C.I./RUC {escape(client.cedula)}<br/>"
        f"{escape(client.address or '')}" + (f"<br/>{escape(contact)}" if contact else ""),
        s["body"])


def _grid(data: list[list], widths: list[float], numeric_cols: tuple[int, ...] = (), struck_rows=()) -> Table:
    table = Table(data, colWidths=widths, repeatRows=1)
    style = [
        ("BACKGROUND", (0, 0), (-1, 0), _PRIMARY),
        ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
        ("FONTSIZE", (0, 0), (-1, -1), 8),
        ("TEXTCOLOR", (0, 1), (-1, -1), _TEXT),
        ("LINEBELOW", (0, 0), (-1, -1), 0.4, _LINE),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, _ALT]),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("TOPPADDING", (0, 0), (-1, -1), 4),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
    ]
    for col in numeric_cols:
        style.append(("ALIGN", (col, 0), (col, -1), "RIGHT"))
    for row in struck_rows:
        style.append(("TEXTCOLOR", (0, row), (-1, row), _MUTED))
    table.setStyle(TableStyle(style))
    return table


def _totals(rows: list[tuple[str, str, bool]], s: dict) -> Table:
    data = [[Paragraph(label, s["right_bold" if strong else "right"]),
             Paragraph(value, s["right_bold" if strong else "right"])] for label, value, strong in rows]
    table = Table(data, colWidths=[402, 130])
    table.setStyle(TableStyle([("TOPPADDING", (0, 0), (-1, -1), 2), ("BOTTOMPADDING", (0, 0), (-1, -1), 2)]))
    return table


def _footer(story: list, s: dict, generated: datetime) -> None:
    story.append(Spacer(1, 16))
    story.append(Paragraph(f"Generado el {generated.strftime('%d/%m/%Y %H:%M')}. {DISCLAIMER}", s["muted"]))


# ── Factura ──────────────────────────────────────────────────────────────────

def invoice_lines(invoice: Invoice) -> list[dict]:
    items = sorted(invoice.items or [], key=lambda i: i.position)
    if items:
        return [{
            "description": item.description, "quantity": float(item.quantity), "unit_price": float(item.unit_price),
            "tax_rate": float(item.tax_rate), "tax": float(item.tax_amount), "amount": float(item.amount),
            "discount": float(item.discount_amount or 0), "discount_label": item.discount_label,
        } for item in items]
    description = invoice.concept or (f"Plan de Internet: {invoice.plan.name}" if invoice.plan else "Servicio de Internet")
    amount = float(invoice.amount)
    return [{"description": description, "quantity": 1.0, "unit_price": amount, "tax_rate": 0.0, "tax": 0.0,
             "amount": amount, "discount": 0.0, "discount_label": None}]


def generate_invoice_pdf(invoice: Invoice, company: Company | None, now: datetime | None = None) -> BytesIO:
    now = now or datetime.now()
    s = _styles()
    status = effective_status(invoice, naive(now))
    buffer = BytesIO()
    doc = _doc(buffer, f"Factura {invoice.period}")
    story: list = [_header(company, "FACTURA", [
        f"N.º <b>{invoice_number(invoice)}</b>",
        f"Periodo: {escape(invoice.period)}",
        f"Emisión: {_d(invoice.issue_date)}",
        f"Vencimiento: {_d(invoice.due_date)}",
        f"Estado: <b>{STATUS_LABELS.get(status, status)}</b>",
    ], s), Spacer(1, 10), _client_block(invoice.client, s), Spacer(1, 12)]

    if invoice.status == "cancelled":
        reason = f": {escape(invoice.cancel_reason)}" if invoice.cancel_reason else ""
        story.append(Paragraph(
            f"<font color='#b91c1c'><b>FACTURA ANULADA</b> el {_d(invoice.cancelled_at)}{reason}. "
            "No representa un valor por cobrar.</font>", s["body"]))
        story.append(Spacer(1, 8))

    lines = invoice_lines(invoice)
    # La columna de descuento solo aparece si alguna línea lo tiene (va en la misma línea, como pide el SRI).
    with_discount = any(line["discount"] > 0 for line in lines)
    header = ["Descripción", "Cant.", "P. unitario"] + (["Desc."] if with_discount else []) + ["IVA", "Total"]
    data = [header]
    for line in lines:
        description = escape(line["description"])
        if line["discount"] > 0 and line["discount_label"]:
            description += f"<br/><font size='7' color='#6b7280'>Descuento: {escape(line['discount_label'])}</font>"
        row = [Paragraph(description, s["body"]), f"{line['quantity']:g}", _usd(line["unit_price"])]
        if with_discount:
            row.append(f"-{_usd(line['discount'])}" if line["discount"] > 0 else "")
        row += [
            f"{_usd(line['tax'])} ({line['tax_rate']:g}%)" if line["tax_rate"] else _usd(line["tax"]),
            _usd(line["amount"]),
        ]
        data.append(row)
    if with_discount:
        story.append(_grid(data, [212, 34, 70, 66, 80, 70], numeric_cols=(1, 2, 3, 4, 5)))
    else:
        story.append(_grid(data, [262, 40, 75, 80, 75], numeric_cols=(1, 2, 3, 4)))
    story.append(Spacer(1, 6))

    total = float(invoice.amount)
    tax = sum(line["tax"] for line in lines)
    paid = float(invoice.amount_paid or 0)
    rows = [("Subtotal", _usd(money(total - tax)), False), ("IVA", _usd(money(tax)), False),
            ("Total", _usd(total), True)]
    if invoice.status != "cancelled":
        rows += [("Pagado", _usd(paid), False), ("Saldo pendiente", _usd(money(invoice.balance_due)), True)]
    story.append(_totals(rows, s))

    allocations = [a for a in (invoice.allocations or []) if a.payment and a.payment.status != "cancelled"]
    if allocations:
        story.append(Paragraph("Pagos aplicados", s["h2"]))
        data = [["Fecha", "Recibo", "Medio", "Monto aplicado"]]
        for a in sorted(allocations, key=lambda a: naive(a.payment.payment_date)):
            data.append([_d(a.payment.payment_date), a.payment.id.hex[:8].upper(),
                         METHOD_LABELS.get(a.payment.method, a.payment.method), _usd(float(a.amount))])
        story.append(_grid(data, [100, 120, 160, 152], numeric_cols=(3,)))

    _footer(story, s, now)
    doc.build(story)
    buffer.seek(0)
    return buffer


# ── Estado de cuenta ─────────────────────────────────────────────────────────

@dataclass
class Statement:
    client: Client
    date_from: date | None
    date_to: date
    opening_balance: float
    closing_balance: float
    charges: float
    credits: float
    rows: list[LedgerRow]
    aging: dict[str, float] = field(default_factory=dict)
    open_balance: float = 0.0
    credit_balance: float = 0.0
    generated_at: datetime = field(default_factory=datetime.now)


def build_statement(db: Session, client: Client, date_from: date | None, date_to: date | None,
                    now: datetime | None = None) -> Statement:
    """Movimientos del rango en orden cronológico, saldo inicial y final, y la antigüedad de la deuda a hoy."""
    now = naive(now or datetime.now())
    date_to = date_to or now.date()
    end = datetime.combine(date_to, time.max)
    rows = build_ledger(db, client, now=now)
    opening, filtered = filter_ledger(
        rows, date_from=datetime.combine(date_from, time.min) if date_from else None, date_to=end)
    in_range = [r for r in rows if r.date <= end]
    summary = billing_summary(db, client, now=now)
    return Statement(
        client=client, date_from=date_from, date_to=date_to,
        opening_balance=opening, closing_balance=in_range[-1].balance_after if in_range else 0.0,
        charges=money(sum(r.charge for r in filtered if r.affects_balance)),
        credits=money(sum(r.credit for r in filtered if r.affects_balance)),
        rows=filtered, aging=summary["aging"], open_balance=summary["open_balance"],
        credit_balance=summary["credit_balance"], generated_at=now,
    )


def _range_label(st: Statement) -> str:
    return f"{_d(st.date_from)} al {_d(st.date_to)}" if st.date_from else f"Hasta el {_d(st.date_to)}"


def generate_statement_pdf(st: Statement, company: Company | None) -> BytesIO:
    s = _styles()
    buffer = BytesIO()
    doc = _doc(buffer, "Estado de cuenta")
    story: list = [_header(company, "ESTADO DE CUENTA", [
        f"Periodo: {_range_label(st)}",
        f"Saldo inicial: {_usd(st.opening_balance)}",
        f"Saldo final: <b>{_usd(st.closing_balance)}</b>",
    ], s), Spacer(1, 10), _client_block(st.client, s), Spacer(1, 12)]

    data = [["Fecha", "Tipo", "Documento / concepto", "Cargo", "Abono", "Saldo", "Estado"]]
    struck = []
    data.append(["", "", Paragraph("<i>Saldo inicial</i>", s["body"]), "", "", _usd(st.opening_balance), ""])
    for i, row in enumerate(st.rows, start=2):
        text = f"{escape(row.document)}<br/><font size=7 color='#6b7280'>{escape(row.description)}</font>"
        if not row.affects_balance:
            text = f"<strike>{text}</strike>"
            struck.append(i)
        data.append([
            _d(row.date), TYPE_LABELS.get(row.type, row.type), Paragraph(text, s["body"]),
            _usd(row.charge) if row.charge else "", _usd(row.credit) if row.credit else "",
            _usd(row.balance_after) if row.affects_balance else "—",
            STATUS_LABELS.get(row.status or "", row.status or ""),
        ])
    if not st.rows:
        data.append(["", "", Paragraph("Sin movimientos en el periodo.", s["muted"]), "", "", "", ""])
    story.append(_grid(data, [56, 44, 196, 58, 58, 64, 56], numeric_cols=(3, 4, 5), struck_rows=struck))
    story.append(Spacer(1, 6))
    story.append(_totals([
        ("Total cargos del periodo", _usd(st.charges), False),
        ("Total abonos del periodo", _usd(st.credits), False),
        ("Saldo final", _usd(st.closing_balance), True),
    ], s))

    story.append(Paragraph(f"Antigüedad de la deuda al {_d(st.generated_at)}", s["h2"]))
    aging = [["Tramo", "Monto"]] + [[label, _usd(st.aging.get(key, 0.0))] for key, label in AGING_LABELS]
    aging.append(["Total por cobrar", _usd(st.open_balance)])
    table = _grid(aging, [200, 100], numeric_cols=(1,))
    table.hAlign = "LEFT"
    table.setStyle(TableStyle([("FONTNAME", (0, len(aging) - 1), (-1, len(aging) - 1), "Helvetica-Bold")]))
    story.append(table)
    if st.credit_balance > 0:
        story.append(Spacer(1, 4))
        story.append(Paragraph(f"Saldo a favor disponible: <b>{_usd(st.credit_balance)}</b>", s["body"]))
    story.append(Spacer(1, 8))
    story.append(Paragraph("Lo anulado aparece tachado y no modifica el saldo.", s["muted"]))

    _footer(story, s, st.generated_at)
    doc.build(story)
    buffer.seek(0)
    return buffer


def generate_statement_xlsx(st: Statement, company: Company | None) -> BytesIO:
    wb = Workbook()
    ws = wb.active
    ws.title = "Estado de cuenta"
    header_fill = PatternFill(start_color="1E3A8A", end_color="1E3A8A", fill_type="solid")
    money_fmt = '"$"#,##0.00;-"$"#,##0.00'

    ws["A1"] = f"Estado de cuenta — {st.client.full_name}"
    ws["A1"].font = Font(bold=True, size=14)
    ws["A2"] = f"{company.name if company else ''}  ·  C.I./RUC {st.client.cedula}  ·  Periodo: {_range_label(st)}"
    ws["A2"].font = Font(color="6B7280")

    headers = ["Fecha", "Tipo", "Documento", "Concepto", "Cargo", "Abono", "Saldo", "Estado", "Cuenta en saldo"]
    header_row = 4
    for col, title in enumerate(headers, start=1):
        cell = ws.cell(row=header_row, column=col, value=title)
        cell.fill = header_fill
        cell.font = Font(color="FFFFFF", bold=True)
        cell.alignment = Alignment(horizontal="center")

    r = header_row + 1
    ws.cell(row=r, column=4, value="Saldo inicial").font = Font(italic=True)
    ws.cell(row=r, column=7, value=st.opening_balance).number_format = money_fmt
    for row in st.rows:
        r += 1
        values = [row.date, TYPE_LABELS.get(row.type, row.type), row.document, row.description,
                  row.charge or None, row.credit or None, row.balance_after if row.affects_balance else None,
                  STATUS_LABELS.get(row.status or "", row.status or ""), "Sí" if row.affects_balance else "No (anulado)"]
        for col, value in enumerate(values, start=1):
            cell = ws.cell(row=r, column=col, value=value)
            if col == 1:
                cell.number_format = "dd/mm/yyyy"
            elif col in (5, 6, 7):
                cell.number_format = money_fmt
            if not row.affects_balance:
                cell.font = Font(color="9CA3AF", strike=True)

    r += 2
    for label, value in (("Total cargos", st.charges), ("Total abonos", st.credits), ("Saldo final", st.closing_balance)):
        ws.cell(row=r, column=4, value=label).font = Font(bold=True)
        ws.cell(row=r, column=7, value=value).number_format = money_fmt
        r += 1

    widths = [12, 10, 22, 48, 12, 12, 12, 12, 16]
    for col, width in enumerate(widths, start=1):
        ws.column_dimensions[ws.cell(row=header_row, column=col).column_letter].width = width
    ws.freeze_panes = ws.cell(row=header_row + 1, column=1)
    ws.auto_filter.ref = f"A{header_row}:I{max(r - 5, header_row + 1)}"

    aging = wb.create_sheet("Antigüedad")
    aging["A1"] = f"Antigüedad de la deuda al {_d(st.generated_at)}"
    aging["A1"].font = Font(bold=True, size=12)
    for i, (key, label) in enumerate(AGING_LABELS, start=3):
        aging.cell(row=i, column=1, value=label)
        aging.cell(row=i, column=2, value=st.aging.get(key, 0.0)).number_format = money_fmt
    last = 3 + len(AGING_LABELS)
    aging.cell(row=last, column=1, value="Total por cobrar").font = Font(bold=True)
    aging.cell(row=last, column=2, value=st.open_balance).number_format = money_fmt
    aging.cell(row=last + 1, column=1, value="Saldo a favor")
    aging.cell(row=last + 1, column=2, value=st.credit_balance).number_format = money_fmt
    aging.column_dimensions["A"].width = 22
    aging.column_dimensions["B"].width = 14

    buffer = BytesIO()
    wb.save(buffer)
    buffer.seek(0)
    return buffer
