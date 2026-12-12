"""
Tests para el listado paginado de facturas (GET /api/invoices/list) y exportación
(GET /api/invoices/export en XLSX y CSV).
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
from app.models.invoice import Invoice
from app.models.plan import Plan
from app.models.router import Router
from app.models.site import Site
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
    db.add(User(
        name="Admin",
        email="admin@test.com",
        hashed_password=hash_password("adminpass123"),
        role="admin",
        active=True,
    ))
    s1 = Site(name="Torre Norte")
    s2 = Site(name="Torre Sur")
    db.add_all([s1, s2])
    db.flush()

    r1 = Router(name="R-Norte", ip="10.0.0.1", api_port=8728, api_username="admin", password_enc="x", active=True, site_id=s1.id)
    r2 = Router(name="R-Sur", ip="10.0.0.2", api_port=8728, api_username="admin", password_enc="x", active=True, site_id=s2.id)
    db.add_all([r1, r2])
    db.flush()

    p1 = Plan(name="Fibra 50M", speed_down_mbps=50, speed_up_mbps=25, speed_down_kbps=50000, speed_up_kbps=25000, price=30.00)
    db.add(p1)
    db.add(SystemSettings(fiscal_tax_rate=15.0, loc_currency_symbol="$"))
    db.flush()

    c1 = Client(full_name="Ana Gómez", cedula="0912345678", phone="0991111111", address="Norte", router_id=r1.id, access_method="static", active=True)
    c2 = Client(full_name="Luis Paredes", cedula="1723456789", phone="0992222222", address="Sur", router_id=r2.id, access_method="static", active=True)
    db.add_all([c1, c2])
    db.flush()

    now = datetime.now()
    invs = [
        # Pagada
        Invoice(
            client_id=c1.id, plan_id=p1.id, period="11/2026", amount=30.00, amount_paid=30.00,
            status="paid", issue_date=now - timedelta(days=35), due_date=now - timedelta(days=25),
            paid_at=now - timedelta(days=26), concept="Mensualidad Nov",
        ),
        # Parcial (abono 10 de 30 -> saldo 20)
        Invoice(
            client_id=c1.id, plan_id=p1.id, period="12/2026", amount=30.00, amount_paid=10.00,
            status="partial", issue_date=now - timedelta(days=2), due_date=now + timedelta(days=8),
            concept="Mensualidad Dic",
        ),
        # Pendiente sin pagos
        Invoice(
            client_id=c2.id, plan_id=p1.id, period="12/2026", amount=40.00, amount_paid=0.00,
            status="pending", issue_date=now - timedelta(days=1), due_date=now + timedelta(days=9),
            concept="Instalación Fibra",
        ),
        # Vencida con abono parcial (abono 5 de 25 -> saldo 20)
        Invoice(
            client_id=c2.id, plan_id=p1.id, period="11/2026", amount=25.00, amount_paid=5.00,
            status="overdue", issue_date=now - timedelta(days=40), due_date=now - timedelta(days=10),
            concept="Mensualidad Nov",
        ),
        # Anulada (no debe sumar a facturado ni recaudado)
        Invoice(
            client_id=c1.id, plan_id=p1.id, period="10/2026", amount=50.00, amount_paid=0.00,
            status="cancelled", issue_date=now - timedelta(days=60), due_date=now - timedelta(days=50),
            cancel_reason="Duplicada",
        ),
    ]
    for inv in invs:
        sync_items_with_amount(inv, 15.0)
        db.add(inv)
    db.commit()
    db.close()

    yield
    Base.metadata.drop_all(bind=engine_test)


@pytest.fixture
def api():
    app.dependency_overrides[get_db] = override_get_db
    with TestClient(app) as c:
        token = c.post("/api/auth/login", json={"email": "admin@test.com", "password": "adminpass123"}).json()["access_token"]
        c.headers["Authorization"] = f"Bearer {token}"
        yield c
    app.dependency_overrides.clear()


def test_list_invoices_summary_and_pagination(api: TestClient):
    res = api.get("/api/invoices/list", params={"page": 1, "page_size": 2})
    assert res.status_code == 200
    data = res.json()

    assert data["total"] == 5
    assert len(data["items"]) == 2
    assert data["periods"] == ["12/2026", "11/2026", "10/2026"]

    s = data["summary"]
    assert s["count_all"] == 5
    assert s["count_paid"] == 1
    assert s["count_partial"] == 1
    assert s["count_pending"] == 1
    assert s["count_overdue"] == 1
    assert s["count_cancelled"] == 1
    assert s["billable_count"] == 4
    # Facturado excluye anulada: 30 + 30 + 40 + 25 = 125
    assert s["total_billed"] == 125.0
    # Recaudado real incluye abonos parciales: 30 + 10 + 0 + 5 = 45
    assert s["total_collected"] == 45.0
    # Pendiente (pending + partial): 40 + 20 = 60
    assert s["total_pending"] == 60.0
    # Vencido (overdue): 20
    assert s["total_overdue"] == 20.0

    # Segunda página
    res2 = api.get("/api/invoices/list", params={"page": 2, "page_size": 2})
    assert len(res2.json()["items"]) == 2
    assert res2.json()["items"][0]["id"] != data["items"][0]["id"]


def test_list_invoices_filters_and_sorting(api: TestClient):
    # Filtrar por estado partial mantiene conteos de los demás estados
    r_partial = api.get("/api/invoices/list", params={"status": "partial"}).json()
    assert r_partial["total"] == 1
    assert r_partial["items"][0]["status"] == "partial"
    assert r_partial["items"][0]["amount_paid"] == 10.0
    assert r_partial["items"][0]["balance_due"] == 20.0
    assert r_partial["items"][0]["router_name"] == "R-Norte"
    assert r_partial["summary"]["count_all"] == 5

    # Buscar por concepto
    r_search = api.get("/api/invoices/list", params={"search": "Instalación"}).json()
    assert r_search["total"] == 1
    assert r_search["items"][0]["client_name"] == "Luis Paredes"

    # Filtrar por periodo
    r_period = api.get("/api/invoices/list", params={"period": "12/2026"}).json()
    assert r_period["total"] == 2

    # Filtrar por sitio (Torre Sur -> solo Luis Paredes -> 2 facturas)
    db = TestingSessionLocal()
    sur_site = db.query(Site).filter(Site.name == "Torre Sur").first()
    sur_id = str(sur_site.id)
    db.close()

    r_site = api.get("/api/invoices/list", params={"site_id": sur_id}).json()
    assert r_site["total"] == 2
    assert all(i["router_name"] == "R-Sur" for i in r_site["items"])

    # Ordenar por saldo descendente
    r_sort = api.get("/api/invoices/list", params={"sort_by": "balance_due", "sort_dir": "desc"}).json()
    balances = [i["balance_due"] for i in r_sort["items"]]
    assert balances == sorted(balances, reverse=True)


def test_export_invoices_csv_and_xlsx(api: TestClient):
    r_csv = api.get("/api/invoices/export", params={"format": "csv", "period": "12/2026"})
    assert r_csv.status_code == 200
    assert "text/csv" in r_csv.headers["content-type"]
    text = r_csv.content.decode("utf-8-sig")
    lines = [line for line in text.strip().splitlines() if line]
    assert len(lines) == 3  # encabezado + 2 facturas de 12/2026
    assert "Ana Gómez" in text
    assert "Luis Paredes" in text

    r_xlsx = api.get("/api/invoices/export", params={"format": "xlsx"})
    assert r_xlsx.status_code == 200
    assert "spreadsheetml" in r_xlsx.headers["content-type"]
    wb = load_workbook(io.BytesIO(r_xlsx.content))
    ws = wb["Facturas"]
    assert ws.cell(row=1, column=1).value == "Listado de Facturas"
    # Fila 4 encabezados, 5..9 datos (5 facturas), 10 fila de totales
    assert ws.cell(row=4, column=1).value == "Periodo"
    assert ws.cell(row=10, column=9).value == 125.0
    assert ws.cell(row=10, column=10).value == 45.0
    assert ws.cell(row=10, column=11).value == 80.0
