"""
Documentos de facturación (Fase 4): factura en PDF y estado de cuenta en PDF/Excel, descarga y guardado
en Documentos del cliente.
"""
from datetime import datetime, timedelta
from io import BytesIO

import re

import pytest
from openpyxl import load_workbook
from reportlab import rl_config

from app.core.config import settings
from app.models.client_document import ClientDocument
from app.services.billing_documents import build_statement, generate_invoice_pdf, generate_statement_pdf, generate_statement_xlsx
from app.services.billing_ledger import add_credit, make_item, void_invoice
from tests.test_billing_ledger import (  # noqa: F401  (fixtures y ayudas compartidas)
    _client,
    _invoice,
    _pay,
    api,
    db,
    setup_db,
)


@pytest.fixture(autouse=True)
def plain_pdf(monkeypatch):
    # Sin compresión las cadenas de texto quedan legibles en el PDF (no hay parser de PDF en el entorno).
    monkeypatch.setattr(rl_config, "pageCompression", 0)


def _text(pdf: bytes) -> str:
    assert pdf.startswith(b"%PDF")
    strings = re.findall(rb"\(((?:\\.|[^\\)])*)\) Tj", pdf)
    decoded = [re.sub(rb"\\([0-7]{3})", lambda m: bytes([int(m.group(1), 8)]), s).replace(b"\\(", b"(")
               .replace(b"\\)", b")").decode("latin-1") for s in strings]
    return "\n".join(decoded)


@pytest.fixture
def documents_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "DOCUMENTS_DIR", str(tmp_path))
    return tmp_path


def test_invoice_pdf_lists_items_taxes_and_payments(db):
    c = _client(db, auto_apply=False, auto_credit=False)
    inv = _invoice(db, c, amount=28.75, period="10/2026")
    inv.items = [make_item(position=0, kind="plan", description="Plan de Internet: Hogar 30M", amount=23.0, tax_rate=15),
                 make_item(position=1, kind="service", description="IP fija", amount=5.75, tax_rate=15)]
    db.commit()
    _pay(db, c, 10.0, inv)
    db.refresh(inv)

    text = _text(generate_invoice_pdf(inv, None).getvalue())
    assert "FACTURA" in text and "Plan de Internet: Hogar 30M" in text and "IP fija" in text
    assert "$28.75" in text and "$3.75" in text          # total e IVA (15 % incluido)
    assert "Pagos aplicados" in text and "$18.75" in text  # saldo pendiente
    assert "Abonada" in text


def test_cancelled_invoice_pdf_is_marked(db):
    c = _client(db)
    inv = _invoice(db, c)
    _pay(db, c, 25.0, inv)
    void_invoice(db, inv, reason="Duplicada")
    db.commit()
    text = _text(generate_invoice_pdf(inv, None).getvalue())
    assert "FACTURA ANULADA" in text and "Duplicada" in text and "Saldo pendiente" not in text


def test_statement_range_balances_and_formats(db):
    c = _client(db, auto_apply=False, auto_credit=False)
    old = _invoice(db, c, period="08/2026", due_in_days=-40)
    old.issue_date = datetime.now() - timedelta(days=50)
    new = _invoice(db, c, period="09/2026", due_in_days=-5)
    _pay(db, c, 10.0, new)
    add_credit(db, c, 3.0, "adjustment", "Ajuste por cambio de plan")
    db.commit()

    since = (datetime.now() - timedelta(days=10)).date()
    st = build_statement(db, c, since, None)
    assert st.opening_balance == 25.0                      # la factura de agosto queda antes del rango
    assert sorted(r.type for r in st.rows) == ["credit", "invoice", "payment"]
    assert st.charges == 25.0 and st.credits == 13.0 and st.closing_balance == 37.0
    assert st.aging["31_60"] == 25.0 and st.aging["1_30"] == 15.0

    text = _text(generate_statement_pdf(st, None).getvalue())
    assert "ESTADO DE CUENTA" in text and "Saldo inicial" in text and "$37.00" in text
    assert "Antigüedad de la deuda" in text and "Ajuste por cambio de plan" in text

    wb = load_workbook(BytesIO(generate_statement_xlsx(st, None).getvalue()))
    ws = wb["Estado de cuenta"]
    assert ws["G5"].value == 25.0                          # saldo inicial
    assert sorted(ws.cell(row=r, column=2).value for r in (6, 7, 8)) == ["Ajuste", "Factura", "Pago"]
    assert ws["G8"].value == 37.0                          # saldo corrido de la última fila
    assert wb["Antigüedad"]["B5"].value == 25.0            # tramo 31–60


def test_api_downloads_and_save_to_documents(api, db, documents_dir):
    c = _client(db)
    other = _client(db, cedula="0102030405")
    inv = _invoice(db, c)
    foreign = _invoice(db, other)
    client_id, invoice_id, foreign_id = c.id, inv.id, foreign.id
    db.close()

    pdf = api.get(f"/api/invoices/{invoice_id}/pdf")
    assert pdf.status_code == 200 and pdf.headers["content-type"] == "application/pdf"
    assert pdf.content.startswith(b"%PDF")
    assert api.get(f"/api/clients/{client_id}/billing/invoices/{invoice_id}/pdf").status_code == 200
    assert api.get(f"/api/clients/{client_id}/billing/invoices/{foreign_id}/pdf").status_code == 404

    xlsx = api.get(f"/api/clients/{client_id}/billing/statement", params={"format": "xlsx"})
    assert xlsx.status_code == 200 and "spreadsheetml" in xlsx.headers["content-type"]
    assert 'filename="estado_cuenta_1724024888_' in xlsx.headers["content-disposition"]
    assert api.get(f"/api/clients/{client_id}/billing/statement",
                   params={"date_from": "2026-12-31", "date_to": "2026-01-01"}).status_code == 400

    saved = api.post(f"/api/clients/{client_id}/billing/documents",
                     json={"kind": "statement", "format": "pdf"})
    assert saved.status_code == 201 and saved.json()["filename"].endswith(".pdf")
    saved_inv = api.post(f"/api/clients/{client_id}/billing/documents",
                         json={"kind": "invoice", "invoice_id": str(invoice_id)})
    assert saved_inv.status_code == 201 and saved_inv.json()["filename"].startswith("factura_")
    assert api.post(f"/api/clients/{client_id}/billing/documents", json={"kind": "invoice"}).status_code == 400
    assert api.post(f"/api/clients/{client_id}/billing/documents",
                    json={"kind": "invoice", "invoice_id": str(foreign_id)}).status_code == 404

    docs = api.get(f"/api/clients/{client_id}/documents").json()
    assert len(docs) == 2
    download = api.get(f"/api/clients/{client_id}/documents/{saved_inv.json()['id']}/download")
    assert download.status_code == 200 and download.content.startswith(b"%PDF")
    assert len(list(documents_dir.rglob("*.pdf"))) == 2
