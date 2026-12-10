"""
Exportación de las estadísticas de un cliente a PDF y Excel (docs/PLAN_ESTADISTICAS_CLIENTE.md, fase 5).
Pensado para responder reclamos: resumen del periodo, comparación con su router y su plan,
disponibilidad por día (o por mes en periodos largos), cortes, calidad, radio y uso.
Fechas en la zona horaria de Ajustes. Mismo estilo que los reportes (`services/reports/`).
"""
from collections import defaultdict
from datetime import datetime
from io import BytesIO
from zoneinfo import ZoneInfo

from openpyxl import Workbook
from openpyxl.styles import Font
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.platypus import KeepTogether, Paragraph, Spacer

from app.models.company import Company
from app.services.reports.excel_export import _buffer_from, _write_table
from app.services.reports.pdf_export import _base_doc, _table

LEVELS = {"good": "Saludable", "fair": "Atención", "poor": "En riesgo", "unknown": "Sin datos de red"}
METRIC_LABELS = {
    "availability_pct": "Disponibilidad",
    "latency_avg_ms": "Latencia media",
    "packet_loss_avg_pct": "Pérdida de paquetes",
    "signal_avg_dbm": "Señal media",
    "health_score": "Puntaje de salud",
}
END_REASONS = {"online": "Volvió en línea", "suspended": "Suspendido"}
# Periodos más largos que esto se resumen por mes en la tabla de disponibilidad.
DAILY_TABLE_MAX_DAYS = 92


# ── formato ───────────────────────────────────────────────────────────────────

def _num(value: float | None, digits: int = 1, unit: str = "") -> str:
    if value is None:
        return "—"
    text = f"{value:,.{digits}f}".replace(",", " ").replace(".", ",").replace(" ", ".")
    return f"{text} {unit}".strip()


def _pct(value: float | None, digits: int = 2) -> str:
    return _num(value, digits, "%")


def _duration(seconds: int | float | None) -> str:
    if seconds is None:
        return "—"
    minutes = int(seconds // 60)
    if minutes < 60:
        return f"{minutes} min"
    hours, minutes = divmod(minutes, 60)
    if hours < 48:
        return f"{hours} h {minutes} min" if minutes else f"{hours} h"
    days, hours = divmod(hours, 24)
    return f"{days} d {hours} h" if hours else f"{days} d"


def _bytes(n: int | None) -> str:
    if n is None:
        return "—"
    for unit, size in (("TB", 1e12), ("GB", 1e9), ("MB", 1e6), ("KB", 1e3)):
        if n >= size:
            return _num(n / size, 2, unit)
    return f"{n} B"


def _mbps(bps: int | float | None) -> str:
    return "—" if bps is None else _num(bps / 1e6, 1, "Mbps")


def _local(dt: datetime | None, tz: ZoneInfo, with_time: bool = True) -> str:
    if dt is None:
        return "—"
    local = dt.astimezone(tz)
    return local.strftime("%d/%m/%Y %H:%M" if with_time else "%d/%m/%Y")


def _metric(key: str, value: float | None) -> str:
    if key == "availability_pct":
        return _pct(value)
    if key == "latency_avg_ms":
        return _num(value, 1, "ms")
    if key == "packet_loss_avg_pct":
        return _pct(value, 1)
    if key == "signal_avg_dbm":
        return _num(value, 0, "dBm")
    return _num(value, 0)


# ── contenido común ───────────────────────────────────────────────────────────

def summary_rows(stats: dict) -> list[list[str]]:
    a, q, u, b, s, h = (stats["availability"], stats["quality"], stats["usage"], stats["billing"], stats["support"],
                        stats["health"])
    signals = [d["signal_avg_dbm"] for d in stats["radio"]["devices"] if d["signal_avg_dbm"] is not None]
    plan_bps = u["plan_download_bps"]
    peak = _mbps(u["peak_download_bps"]) + (f" (plan {_mbps(plan_bps)})" if plan_bps else "")
    o = a["outages"]
    return [
        ["Puntaje de salud", f"{LEVELS[h['level']]}" + ("" if h["level"] == "unknown" else f" · {h['score']:.0f}/100")],
        ["Disponibilidad", _pct(a["availability_pct"])],
        ["Periodo con datos de presencia", _pct(a["coverage_pct"], 1)],
        ["Cortes", str(o["count"])],
        ["Tiempo sin servicio", _duration(o["downtime_seconds"])],
        ["Corte más largo", _duration(o["longest_seconds"])],
        ["Tiempo medio de recuperación", _duration(o["mttr_seconds"])],
        ["Latencia media / p95", f"{_num(q['latency_avg_ms'], 1, 'ms')} / {_num(q['latency_p95_ms'], 1, 'ms')}"],
        ["Pérdida de paquetes media", _pct(q["packet_loss_avg_pct"], 1)],
        ["Jitter medio", _num(q["jitter_avg_ms"], 1, "ms")],
        ["Señal media (peor equipo)", _num(min(signals), 0, "dBm") if signals else "—"],
        ["Consumo descarga / subida", f"{_bytes(u['download_bytes'])} / {_bytes(u['upload_bytes'])}"],
        ["Pico de descarga", peak],
        ["Horas con el plan saturado", "—" if u["saturated_hours"] is None
         else f"{u['saturated_hours']} (≥ {u['saturation_threshold_pct']} % del plan)"],
        ["Facturas pagadas a tiempo", _pct(b["on_time_pct"], 0)],
        ["Deuda vencida", f"$ {_num(b['overdue_debt'], 2)}"],
        ["Tickets de soporte", str(s["tickets"])],
    ]


def comparison_rows(compare: dict) -> list[list[str]]:
    router, plan = compare["router"], compare["plan"]
    rows = []
    for key, label in METRIC_LABELS.items():
        row = [label, _metric(key, compare["client"].get(key))]
        for group in (router, plan):
            if group is None:
                row.append("—")
                continue
            m = group["metrics"][key]
            row.append("—" if m["median"] is None else f"{_metric(key, m['median'])} ({m['clients']})")
        rows.append(row)
    return rows


def availability_table(stats: dict, tz: ZoneInfo, period_days: float) -> tuple[str, list[list[str]]]:
    """Disponibilidad por día local (o por mes en periodos largos), a partir de la serie."""
    monthly = period_days > DAILY_TABLE_MAX_DAYS
    groups: dict[str, list[int]] = defaultdict(lambda: [0, 0, 0, 0])
    order: list[str] = []
    for p in stats["availability"]["series"]:
        local = p["bucket"].astimezone(tz)
        key = local.strftime("%m/%Y") if monthly else local.strftime("%d/%m/%Y")
        if key not in groups:
            order.append(key)
        g = groups[key]
        g[0] += p["online"]
        g[1] += p["offline"]
        g[2] += p["suspended"]
        g[3] += p["unknown"]
    rows = []
    for key in order:
        online, offline, suspended, unknown = groups[key]
        total = online + offline + suspended + unknown
        avail = online * 100 / (online + offline) if online + offline else None
        rows.append([key, _pct(avail), _pct((online + offline) * 100 / total if total else None, 1),
                     _pct(suspended * 100 / total if total else None, 1)])
    return ("Mes" if monthly else "Día"), rows


def outage_rows(stats: dict, tz: ZoneInfo) -> list[list[str]]:
    return [[_local(o["started_at"], tz), "En curso" if o["ongoing"] else _local(o["ended_at"], tz),
             _duration(o["duration_seconds"]), END_REASONS.get(o["end_reason"] or "", "—")]
            for o in stats["availability"]["outages"]["items"]]


def radio_rows(stats: dict) -> list[list[str]]:
    return [[d["ip"], _num(d["signal_avg_dbm"], 0, "dBm"), _num(d["signal_min_dbm"], 0, "dBm"),
             _num(d["snr_avg_db"], 0, "dB"), _pct(d["ccq_avg_pct"], 0), _pct(d["weak_signal_pct"], 0)]
            for d in stats["radio"]["devices"]]


def _header(client, stats: dict, tz: ZoneInfo) -> str:
    plan = stats["plan"]["name"] if stats.get("plan") else "sin plan"
    start, end = stats["period"]["start"], stats["period"]["end"]
    return (f"{client.full_name} · cédula {client.cedula} · {plan} · "
            f"Periodo: {_local(start, tz)} — {_local(end, tz)} ({tz.key})")


def group_label(kind: str, group: dict | None) -> str:
    """Cabecera de columna: "Router RB4011", "Plan Hogar 30Mbps" (sin repetir "Plan")."""
    if group is None:
        return "Router" if kind == "router" else "Plan"
    name = group["name"]
    prefix = "Router" if kind == "router" else "Plan"
    return name if name.lower().startswith(prefix.lower()) else f"{prefix} {name}"


def filename(client, stats: dict, tz: ZoneInfo, ext: str) -> str:
    start, end = stats["period"]["start"], stats["period"]["end"]
    return (f"estadisticas_{client.cedula}_{start.astimezone(tz):%Y%m%d}_{end.astimezone(tz):%Y%m%d}.{ext}")


# ── PDF ───────────────────────────────────────────────────────────────────────

def generate_pdf(client, stats: dict, compare: dict, tz: ZoneInfo, company: Company | None) -> BytesIO:
    buffer, doc, story = _base_doc()
    styles = getSampleStyleSheet()
    small = styles["Normal"].clone("small", fontSize=9, leading=12)
    # Título propio: el de los reportes encima el nombre de la empresa y el título (interlineado de 12 pt).
    story.append(Paragraph(company.name if company else "ISP SETUP",
                           ParagraphStyle("company", fontName="Helvetica-Bold", fontSize=16, leading=20,
                                          textColor="#1e3a8a")))
    story.append(Paragraph("Estadísticas del servicio",
                           ParagraphStyle("title", fontName="Helvetica-Bold", fontSize=13, leading=17)))
    story.append(Paragraph(_header(client, stats, tz),
                           ParagraphStyle("subtitle", fontSize=9, leading=12, textColor="#6b7280")))
    story.append(Spacer(1, 14))

    def section(title: str, *flow):
        story.append(KeepTogether([Paragraph(f"<b>{title}</b>", styles["Heading4"]), *flow]))
        story.append(Spacer(1, 10))

    section("Resumen", _table([["Indicador", "Valor"], *summary_rows(stats)], [230, 300]))

    if stats.get("alerts"):
        section("Alertas activas", *[Paragraph(f"• {a['message']}", small) for a in stats["alerts"]])

    rows = comparison_rows(compare)
    heads = [group_label("router", compare["router"]), group_label("plan", compare["plan"])]
    flow = [_table([["Indicador", "Cliente", *heads], *rows], [130, 100, 150, 150]),
            Paragraph("Mediana del resto de clientes del grupo; entre paréntesis, cuántos tienen datos.", small)]
    flow += [Paragraph(f"• {f['message']}", small) for f in compare["findings"]]
    section("Comparación con su router y su plan", *flow)

    days = (stats["period"]["end"] - stats["period"]["start"]).total_seconds() / 86400
    unit, avail_rows = availability_table(stats, tz, days)
    if avail_rows:
        story.append(Paragraph("<b>Disponibilidad</b>", styles["Heading4"]))
        story.append(_table([[unit, "Disponibilidad", "Con datos", "Suspendido"], *avail_rows], [110, 140, 140, 140]))
        story.append(Spacer(1, 10))

    outages = outage_rows(stats, tz)
    if outages:
        story.append(Paragraph("<b>Cortes</b>", styles["Heading4"]))
        story.append(_table([["Inicio", "Fin", "Duración", "Fin del corte"], *outages], [130, 130, 110, 160]))
        story.append(Spacer(1, 10))

    radio = radio_rows(stats)
    if radio:
        section("Radio (SNMP)", _table([["Equipo", "Señal media", "Señal mínima", "SNR", "CCQ", "Señal débil"],
                                        *radio], [100, 80, 85, 70, 70, 125]))

    doc.build(story)
    buffer.seek(0)
    return buffer


# ── Excel ─────────────────────────────────────────────────────────────────────

def _naive(dt, tz: ZoneInfo):
    """Fecha local sin zona (Excel no admite zonas horarias)."""
    return dt.astimezone(tz).replace(tzinfo=None) if dt else None


def generate_xlsx(client, stats: dict, compare: dict, tz: ZoneInfo) -> BytesIO:
    wb = Workbook()
    ws = wb.active
    ws.title = "Resumen"
    ws.cell(row=1, column=1, value="Estadísticas del servicio").font = Font(bold=True, size=14)
    ws.cell(row=2, column=1, value=_header(client, stats, tz))
    row = _write_table(ws, 4, "Resumen", ["Indicador", "Valor"], summary_rows(stats))
    if stats.get("alerts"):
        row = _write_table(ws, row, "Alertas activas", ["Gravedad", "Alerta"],
                           [["Crítica" if a["severity"] == "critical" else "Aviso", a["message"]]
                            for a in stats["alerts"]])
    heads = [group_label("router", compare["router"]), group_label("plan", compare["plan"])]
    row = _write_table(ws, row, "Comparación (mediana del resto del grupo; entre paréntesis, clientes con datos)",
                       ["Indicador", "Cliente", *heads], comparison_rows(compare))
    for f in compare["findings"]:
        ws.cell(row=row, column=1, value=f["message"])
        row += 1

    ws = wb.create_sheet("Disponibilidad")
    _write_table(ws, 1, "Disponibilidad por intervalo (rondas de un minuto)",
                 ["Inicio", "Disponibilidad %", "En línea", "Caído", "Suspendido", "Sin dato"],
                 [[_naive(p["bucket"], tz), p["availability_pct"], p["online"], p["offline"], p["suspended"],
                   p["unknown"]] for p in stats["availability"]["series"]])

    ws = wb.create_sheet("Cortes")
    _write_table(ws, 1, "Cortes", ["Inicio", "Fin", "Duración (min)", "Fin del corte"],
                 [[_naive(o["started_at"], tz), _naive(o["ended_at"], tz) if o["ended_at"] else "En curso",
                   round(o["duration_seconds"] / 60, 1), END_REASONS.get(o["end_reason"] or "", "")]
                  for o in stats["availability"]["outages"]["items"]])

    ws = wb.create_sheet("Calidad")
    _write_table(ws, 1, "Calidad por intervalo", ["Inicio", "Latencia media (ms)", "Latencia p95 (ms)",
                                                  "Pérdida %", "Jitter (ms)"],
                 [[_naive(p["bucket"], tz), p["latency_avg_ms"], p["latency_p95_ms"], p["packet_loss_avg_pct"],
                   p["jitter_avg_ms"]] for p in stats["quality"]["series"]])

    ws = wb.create_sheet("Uso")
    _write_table(ws, 1, "Consumo por intervalo", ["Inicio", "Descarga (MB)", "Subida (MB)"],
                 [[_naive(p["bucket"], tz), round(p["download_bytes"] / 1e6, 2), round(p["upload_bytes"] / 1e6, 2)]
                  for p in stats["usage"]["series"]])

    ws = wb.create_sheet("Radio")
    _write_table(ws, 1, "Radio (SNMP)", ["Equipo", "Señal media", "Señal mínima", "SNR", "CCQ", "Señal débil"],
                 radio_rows(stats))

    for sheet in wb.worksheets[1:]:
        for cell in sheet["A"][2:]:
            if isinstance(cell.value, datetime):
                cell.number_format = "dd/mm/yyyy hh:mm"
    return _buffer_from(wb)
