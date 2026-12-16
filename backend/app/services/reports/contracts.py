"""
Reporte de contratos (Fase 6 de docs/PLAN_INSTALACION_SERVICIOS.md): bajas del periodo con su cargo por
cancelación (cobrado y exonerado), permanencias por vencer y promociones que terminan.
"""
from __future__ import annotations

from collections import Counter
from datetime import date, timedelta

from sqlalchemy.orm import Session

from app.models.client import Client
from app.models.client_discount import ClientDiscount
from app.models.client_termination import ClientTermination
from app.services.billing_ledger import money
from app.services.contract import contracts_for
from app.services.termination import REASON_LABELS


def get_contracts_report(db: Session, date_from: date, date_to: date, horizon_days: int = 60) -> dict:
    today = date.today()
    horizon = today + timedelta(days=horizon_days)

    rows = (
        db.query(ClientTermination, Client)
        .join(Client, Client.id == ClientTermination.client_id)
        .filter(ClientTermination.terminated_at >= date_from, ClientTermination.terminated_at <= date_to)
        .order_by(ClientTermination.terminated_at.desc())
        .all()
    )
    terminations = [
        {
            "client_id": c.id, "client_name": c.full_name, "cedula": c.cedula,
            "terminated_at": t.terminated_at, "reason": t.reason, "reason_label": REASON_LABELS.get(t.reason, t.reason),
            "months_remaining": t.months_remaining, "fee_calculated": float(t.fee_calculated),
            "fee_charged": float(t.fee_charged), "fee_waived": money(float(t.fee_calculated) - float(t.fee_charged)),
            "fee_reason": t.fee_reason, "open_balance": float(t.open_balance), "created_by_name": t.created_by_name,
        }
        for t, c in rows
    ]
    by_reason = Counter(t["reason"] for t in terminations)

    # Permanencias por vencer: clientes vigentes cuya permanencia termina dentro del horizonte.
    clients = db.query(Client).filter(Client.terminated_at.is_(None)).all()
    by_id = {c.id: c for c in clients}
    commitments = []
    for cid, (contract, _inst) in contracts_for(db, clients).items():
        end = contract.end
        if end is not None and today <= end <= horizon:
            client = by_id[cid]
            commitments.append({
                "client_id": cid, "client_name": client.full_name, "cedula": client.cedula, "end": end,
                "days_left": (end - today).days, "fee_today": contract.early_termination_fee(today),
                "benefits": ", ".join(b.name for b in contract.benefits),
            })
    commitments.sort(key=lambda r: r["end"])

    # Promociones que terminan: les queda un ciclo (la próxima factura es la última) o vencen en el horizonte.
    promos = []
    for d, c in (
        db.query(ClientDiscount, Client)
        .join(Client, Client.id == ClientDiscount.client_id)
        .filter(ClientDiscount.status == "active", Client.terminated_at.is_(None))
        .all()
    ):
        left = (d.cycles_total - (d.cycles_applied or 0)) if d.cycles_total else None
        if (left is not None and left <= 1) or (d.end_date and d.end_date <= horizon):
            promos.append({
                "client_id": c.id, "client_name": c.full_name, "cedula": c.cedula, "name": d.name,
                "cycles_applied": d.cycles_applied or 0, "cycles_total": d.cycles_total, "cycles_left": left,
                "end_date": d.end_date,
            })
    promos.sort(key=lambda r: (r["cycles_left"] if r["cycles_left"] is not None else 99, r["client_name"]))

    return {
        "date_from": date_from, "date_to": date_to, "horizon_days": horizon_days,
        "terminations_count": len(terminations),
        "fees_calculated": money(sum(t["fee_calculated"] for t in terminations)),
        "fees_charged": money(sum(t["fee_charged"] for t in terminations)),
        "fees_waived": money(sum(t["fee_waived"] for t in terminations)),
        "by_reason": [
            {"reason": r, "label": REASON_LABELS.get(r, r), "count": n} for r, n in by_reason.most_common()
        ],
        "terminations": terminations,
        "commitments_ending": commitments,
        "promotions_ending": promos,
    }


def contracts_report_excel(report: dict) -> bytes:
    import io

    from openpyxl import Workbook
    from openpyxl.styles import Font

    wb = Workbook()
    sheets = [
        ("Bajas", ["Fecha", "Cliente", "Cédula", "Motivo", "Meses restantes", "Cargo calculado", "Cargo cobrado",
                   "Exonerado", "Motivo del ajuste", "Deuda al retirarse", "Registró"],
         [[t["terminated_at"], t["client_name"], t["cedula"], t["reason_label"], t["months_remaining"],
           t["fee_calculated"], t["fee_charged"], t["fee_waived"], t["fee_reason"] or "", t["open_balance"],
           t["created_by_name"] or ""] for t in report["terminations"]]),
        ("Permanencias por vencer", ["Cliente", "Cédula", "Termina", "Días", "Cargo hoy", "Beneficios"],
         [[r["client_name"], r["cedula"], r["end"], r["days_left"], r["fee_today"], r["benefits"]]
          for r in report["commitments_ending"]]),
        ("Promociones que terminan", ["Cliente", "Cédula", "Promoción", "Ciclos aplicados", "Ciclos totales", "Vence"],
         [[r["client_name"], r["cedula"], r["name"], r["cycles_applied"], r["cycles_total"] or "", r["end_date"] or ""]
          for r in report["promotions_ending"]]),
    ]
    for i, (title, headers, rows) in enumerate(sheets):
        ws = wb.active if i == 0 else wb.create_sheet()
        ws.title = title
        ws.append(headers)
        for cell in ws[1]:
            cell.font = Font(bold=True)
        for row in rows:
            ws.append(row)
        for col in ws.columns:
            ws.column_dimensions[col[0].column_letter].width = max(12, min(40, max(len(str(c.value or "")) for c in col) + 2))
    buffer = io.BytesIO()
    wb.save(buffer)
    return buffer.getvalue()
