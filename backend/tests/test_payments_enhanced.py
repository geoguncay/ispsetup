"""
Tests para la renovación de Pagos (Fase B):
- filtro por cobrador (user_id) y resumen `collectors`
- búsqueda por cliente, cédula y notas/referencia
- `include_voided=true` sin contaminar `total_collected` ni `breakdown`
- métodos de pago personalizados en `breakdown`
- exportación de Cierre de Caja en PDF, Excel (2 hojas) y CSV
"""
import io
from datetime import datetime, timedelta
from unittest.mock import AsyncMock

import pytest
from fastapi.testclient import TestClient
from openpyxl import load_workbook
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core import database as db_module
from app.core.database import Base
from app.core.deps import get_db
from app.core.security import hash_password
from app.main import app
from app.models.client import Client
from app.models.company import Company
from app.models.invoice import Invoice
from app.models.plan import Plan
from app.models.router import Router
from app.models.system_settings import SystemSettings
from app.models.user import User
from app.services.billing_ledger import sync_items_with_amount

engine_test = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine_test)


def override_get_db():
    db = TestingSessionLocal()
    try:
        yield db
    finally:
        db.close()


@pytest.fixture(autouse=True)
def setup_db(monkeypatch):
    monkeypatch.setattr(db_module, "engine", engine_test)
    monkeypatch.setattr(db_module, "SessionLocal", TestingSessionLocal)
    redis = AsyncMock()
    redis.get = AsyncMock(return_value=None)
    monkeypatch.setattr("app.api.auth.sessions_client", redis)
    Base.metadata.create_all(bind=engine_test)

    db = TestingSessionLocal()
    admin = User(
        name="Admin Caja", email="admin@test.com",
        hashed_password=hash_password("adminpass123"), role="admin", active=True,
    )
    tech = User(
        name="Cajero Norte", email="cajero@test.com",
        hashed_password=hash_password("cajeropass123"), role="technician", active=True,
    )
    db.add_all([admin, tech])
    db.add(Company(name="Fibra Test S.A.", ruc="1790012345001", address="Quito", phone="0999999999"))
    db.add(SystemSettings(
        fiscal_tax_rate=15.0,
        loc_currency_symbol="$",
        payment_methods=[
            {"value": "cash", "label": "Efectivo", "isSystem": True},
            {"value": "transfer", "label": "Transferencia", "isSystem": True},
            {"value": "card", "label": "Tarjeta", "isSystem": True},
            {"value": "deposit", "label": "Depósito", "isSystem": True},
            {"value": "deuna", "label": "Deuna!", "isSystem": False},
        ],
    ))
    r1 = Router(name="R1", ip="10.0.0.1", api_port=8728, api_username="admin", password_enc="x", active=True)
    p1 = Plan(name="Fibra 50M", speed_down_mbps=50, speed_up_mbps=25, speed_down_kbps=50000, speed_up_kbps=25000, price=30.00)
    db.add_all([r1, p1])
    db.flush()

    c1 = Client(full_name="María Ruiz", cedula="0911223344", phone="0991111111", address="Centro", router_id=r1.id, access_method="static", active=True)
    c2 = Client(full_name="Pedro Castro", cedula="1755667788", phone="0992222222", address="Norte", router_id=r1.id, access_method="static", active=True)
    db.add_all([c1, c2])
    db.flush()

    now = datetime.now()
    inv1 = Invoice(client_id=c1.id, plan_id=p1.id, period="12/2026", amount=30.00, issue_date=now - timedelta(days=1), due_date=now + timedelta(days=9))
    inv2 = Invoice(client_id=c2.id, plan_id=p1.id, period="12/2026", amount=40.00, issue_date=now - timedelta(days=1), due_date=now + timedelta(days=9))
    sync_items_with_amount(inv1, 15.0)
    sync_items_with_amount(inv2, 15.0)
    db.add_all([inv1, inv2])
    db.commit()
    db.close()

    yield
    Base.metadata.drop_all(bind=engine_test)


def _client_with_token(email: str, password: str) -> TestClient:
    app.dependency_overrides[get_db] = override_get_db
    c = TestClient(app)
    token = c.post("/api/auth/login", json={"email": email, "password": password}).json()["access_token"]
    c.headers["Authorization"] = f"Bearer {token}"
    return c


def test_payments_collectors_voided_search_and_exports():
    admin_api = _client_with_token("admin@test.com", "adminpass123")
    tech_api = _client_with_token("cajero@test.com", "cajeropass123")
    try:
        db = TestingSessionLocal()
        invs = db.query(Invoice).order_by(Invoice.amount.asc()).all()
        inv1_id, inv2_id = str(invs[0].id), str(invs[1].id)
        tech_id = str(db.query(User).filter(User.email == "cajero@test.com").first().id)
        db.close()

        # Admin cobra inv1 con sobrepago (35 en factura de 30 -> 5 a favor) usando método custom "deuna"
        p1 = admin_api.post("/api/payments", json={
            "invoice_id": inv1_id, "amount": 35.0, "method": "deuna", "notes": "Ref DU-991",
        })
        assert p1.status_code == 200
        assert p1.json()["credit_amount"] == 5.0

        # Cajero cobra parcial en inv2 (20 en efectivo) y otro pago que luego se anulará (10 en transferencia)
        p2 = tech_api.post("/api/payments", json={
            "invoice_id": inv2_id, "amount": 20.0, "method": "cash", "notes": "Caja ventanilla",
        })
        assert p2.status_code == 200

        p3 = tech_api.post("/api/payments", json={
            "invoice_id": inv2_id, "amount": 10.0, "method": "transfer", "notes": "Error duplicado",
        })
        assert p3.status_code == 200
        p3_id = p3.json()["id"]

        # Admin anula p3
        v = admin_api.post(f"/api/payments/{p3_id}/void")
        assert v.status_code == 200

        # Listado sin anulados
        res = admin_api.get("/api/payments", params={"period": "day"}).json()
        assert res["total_collected"] == 55.0
        assert res["count"] == 2
        assert res["voided_count"] == 1
        assert res["voided_total"] == 10.0
        assert res["breakdown"]["deuna"] == 35.0
        assert res["breakdown"]["cash"] == 20.0
        assert res["breakdown"]["transfer"] == 0.0
        assert len(res["collectors"]) == 2
        assert len(res["transactions"]) == 2

        # Listado incluyendo anulados: muestra 3 filas, pero total_collected sigue en 55.0
        res_v = admin_api.get("/api/payments", params={"period": "day", "include_voided": True}).json()
        assert res_v["total_collected"] == 55.0
        assert res_v["count"] == 2
        assert res_v["voided_count"] == 1
        assert len(res_v["transactions"]) == 3

        # Filtro por cobrador (Cajero Norte)
        res_tech = admin_api.get("/api/payments", params={"period": "day", "user_id": tech_id}).json()
        assert res_tech["total_collected"] == 20.0
        assert res_tech["count"] == 1
        assert len(res_tech["collectors"]) == 2  # mantiene todos los cobradores del periodo

        # Búsqueda por cédula y por referencia en notas
        assert admin_api.get("/api/payments", params={"period": "day", "search": "0911223344"}).json()["count"] == 1
        assert admin_api.get("/api/payments", params={"period": "day", "search": "DU-991"}).json()["count"] == 1

        # Export PDF (Cierre de caja)
        pdf = admin_api.get("/api/payments/export", params={"format": "pdf", "period": "day", "include_voided": True})
        assert pdf.status_code == 200
        assert "application/pdf" in pdf.headers["content-type"]
        assert pdf.content.startswith(b"%PDF-")

        # Export XLSX (2 hojas)
        xlsx = admin_api.get("/api/payments/export", params={"format": "xlsx", "period": "day", "include_voided": True})
        assert xlsx.status_code == 200
        wb = load_workbook(io.BytesIO(xlsx.content))
        assert wb.sheetnames == ["Pagos", "Resumen de Caja"]
        ws_pagos = wb["Pagos"]
        # 4 encabezado + 3 filas (5, 6, 7) + fila 8 total recaudado (55.0)
        assert ws_pagos.cell(row=8, column=9).value == 55.0

        # Export CSV
        csv_res = admin_api.get("/api/payments/export", params={"format": "csv", "period": "day"})
        assert csv_res.status_code == 200
        csv_text = csv_res.content.decode("utf-8-sig")
        assert "Deuna!" in csv_text
        assert "María Ruiz" in csv_text
    finally:
        admin_api.close()
        tech_api.close()
        app.dependency_overrides.clear()
