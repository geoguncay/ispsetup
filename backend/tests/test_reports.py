"""Tests del módulo de Reportes (Fase 4.3): ingresos, clientes, consumo y mora."""
import uuid
from datetime import date, datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool
from unittest.mock import AsyncMock

from app.core import database as db_module
from app.core.database import Base
from app.core.deps import get_db
from app.core.security import hash_password
from app.main import app
from app.models.client import Client
from app.models.client_plan import ClientPlan
from app.models.client_termination import ClientTermination
from app.models.invoice import Invoice
from app.models.payment import ClientPayment
from app.models.plan import Plan
from app.models.router import Router
from app.models.site import Site
from app.models.suspension_log import SuspensionLog
from app.models.traffic_sample import TrafficSample
from app.models.user import User
from app.services.reports.queries import (
    get_clients_report,
    get_consumption_report,
    get_overdue_report,
    get_revenue_period_detail,
    get_revenue_report,
)

engine_test = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine_test)


def override_get_db():
    db = TestingSessionLocal()
    try:
        yield db
    finally:
        db.close()


def _client(db, router, name="Cliente", cedula="1710000001", active=True) -> Client:
    c = Client(
        full_name=name, cedula=cedula, phone="0999999999", address="Quito",
        router_id=router.id, access_method="static", active=active,
    )
    db.add(c)
    db.flush()
    return c


@pytest.fixture(autouse=True)
def setup_db(monkeypatch):
    monkeypatch.setattr(db_module, "engine", engine_test)
    monkeypatch.setattr(db_module, "SessionLocal", TestingSessionLocal)
    monkeypatch.setattr("app.api.auth.sessions_client", AsyncMock())
    Base.metadata.create_all(bind=engine_test)

    db = TestingSessionLocal()
    db.add(User(
        name="Admin", email="admin@test.com", hashed_password=hash_password("adminpass123"),
        role="admin", active=True,
    ))
    db.commit()
    db.close()
    yield
    Base.metadata.drop_all(bind=engine_test)


@pytest.fixture
def client():
    app.dependency_overrides[get_db] = override_get_db
    with TestClient(app) as c:
        yield c
    app.dependency_overrides.clear()


def _token(client: TestClient) -> str:
    r = client.post("/api/auth/login", json={"email": "admin@test.com", "password": "adminpass123"})
    return r.json()["access_token"]


# ── Reporte de ingresos ──────────────────────────────────────────────────────
def test_revenue_report_aggregates_by_period_plan_and_site():
    db = TestingSessionLocal()
    site = Site(name="Sitio Norte")
    db.add(site)
    db.flush()
    router = Router(name="R1", ip="10.0.0.1", api_port=8728, api_username="a", password_enc="x", site_id=site.id)
    db.add(router)
    db.flush()
    plan_a = Plan(name="Plan A", speed_down_mbps=10, speed_up_mbps=5, price=20.0)
    plan_b = Plan(name="Plan B", speed_down_mbps=20, speed_up_mbps=10, price=30.0)
    db.add_all([plan_a, plan_b])
    db.flush()

    c1 = _client(db, router, "Cliente Uno", "1710000001")
    c2 = _client(db, router, "Cliente Dos", "1710000002")

    inv1 = Invoice(client_id=c1.id, plan_id=plan_a.id, period="01/2026", amount=20.0, due_date=datetime.now(timezone.utc), status="paid")
    inv2 = Invoice(client_id=c2.id, plan_id=plan_b.id, period="02/2026", amount=30.0, due_date=datetime.now(timezone.utc), status="paid")
    db.add_all([inv1, inv2])
    db.flush()

    jan = datetime(2026, 1, 15, tzinfo=timezone.utc)
    feb = datetime(2026, 2, 10, tzinfo=timezone.utc)
    db.add(ClientPayment(client_id=c1.id, invoice_id=inv1.id, amount=20.0, payment_date=jan, method="cash", status="completed"))
    db.add(ClientPayment(client_id=c2.id, invoice_id=inv2.id, amount=30.0, payment_date=feb, method="cash", status="completed"))
    # Pago fallido: no debe contarse.
    db.add(ClientPayment(client_id=c2.id, invoice_id=inv2.id, amount=30.0, payment_date=feb, method="card", status="failed"))
    db.commit()

    report = get_revenue_report(
        db, "month", datetime(2026, 1, 1, tzinfo=timezone.utc), datetime(2026, 2, 28, tzinfo=timezone.utc)
    )
    assert report.total_amount == 50.0
    assert report.total_payments == 2
    assert [p.label for p in report.by_period] == ["2026-01", "2026-02"]
    assert {p.plan_name for p in report.by_plan} == {"Plan A", "Plan B"}
    assert report.by_site[0].site_name == "Sitio Norte"
    assert sum(s.amount for s in report.by_site) == 50.0
    db.close()


def test_revenue_report_groups_by_quarter_and_year():
    db = TestingSessionLocal()
    router = Router(name="R1", ip="10.0.0.1", api_port=8728, api_username="a", password_enc="x")
    db.add(router)
    db.flush()
    c1 = _client(db, router)
    db.add(ClientPayment(
        client_id=c1.id, amount=15.0, payment_date=datetime(2026, 5, 1, tzinfo=timezone.utc),
        method="cash", status="completed",
    ))
    db.commit()

    q_report = get_revenue_report(
        db, "quarter", datetime(2026, 1, 1, tzinfo=timezone.utc), datetime(2026, 12, 31, tzinfo=timezone.utc)
    )
    assert q_report.by_period[0].label == "2026-Q2"

    y_report = get_revenue_report(
        db, "year", datetime(2026, 1, 1, tzinfo=timezone.utc), datetime(2026, 12, 31, tzinfo=timezone.utc)
    )
    assert y_report.by_period[0].label == "2026"
    db.close()


def test_revenue_report_rejects_invalid_group_by():
    db = TestingSessionLocal()
    with pytest.raises(ValueError):
        get_revenue_report(db, "week", datetime.now(timezone.utc) - timedelta(days=1), datetime.now(timezone.utc))
    db.close()


def test_revenue_period_detail_simple_and_accumulated():
    db = TestingSessionLocal()
    router = Router(name="R1", ip="10.0.0.1", api_port=8728, api_username="a", password_enc="x")
    db.add(router)
    db.flush()
    c1 = _client(db, router)
    for amount, when in [(10.0, datetime(2026, 1, 5, tzinfo=timezone.utc)),
                         (20.0, datetime(2026, 2, 5, tzinfo=timezone.utc)),
                         (5.0, datetime(2026, 2, 20, tzinfo=timezone.utc)),
                         (99.0, datetime(2026, 3, 1, tzinfo=timezone.utc))]:
        db.add(ClientPayment(client_id=c1.id, amount=amount, payment_date=when, method="cash", status="completed"))
    db.commit()

    detail = get_revenue_period_detail(db, "2026-02", "month", datetime(2026, 1, 1, tzinfo=timezone.utc))
    assert detail.simple.total_amount == 25.0
    assert [p.label for p in detail.simple.series] == ["2026-02-05", "2026-02-20"]
    assert detail.accumulated.total_amount == 35.0
    acc = {p.label: p.amount for p in detail.accumulated.series}
    assert len(acc) == 31 + 28  # 1-ene a 28-feb, día a día
    assert acc["2026-01-04"] == 0.0 and acc["2026-01-05"] == 10.0
    assert acc["2026-02-05"] == 30.0 and acc["2026-02-28"] == 35.0

    with pytest.raises(ValueError):
        get_revenue_period_detail(db, "xx", "month", datetime(2026, 1, 1, tzinfo=timezone.utc))
    db.close()


# ── Reporte de clientes ───────────────────────────────────────────────────────
def test_clients_report_counts_new_suspended_and_churned():
    db = TestingSessionLocal()
    router = Router(name="R1", ip="10.0.0.1", api_port=8728, api_username="a", password_enc="x")
    db.add(router)
    db.flush()
    plan = Plan(name="Plan A", speed_down_mbps=10, speed_up_mbps=5, price=20.0)
    db.add(plan)
    db.flush()

    active_client = _client(db, router, "Activo", "1710000010", active=True)
    suspended_client = _client(db, router, "Suspendido", "1710000011", active=False)
    db.flush()
    # created_at tiene server_default=now(); lo forzamos a enero para el test de evolución.
    active_client.created_at = datetime(2026, 1, 5, tzinfo=timezone.utc)
    suspended_client.created_at = datetime(2026, 1, 6, tzinfo=timezone.utc)

    db.add(SuspensionLog(
        client_id=suspended_client.id, reason="mora",
        suspended_at=datetime(2026, 1, 20, tzinfo=timezone.utc),
    ))
    # Un plan cancelado por un cambio de plan no es una baja.
    db.add(ClientPlan(
        cliente_id=active_client.id, plan_id=plan.id, estado="cancelado",
        fecha_fin=datetime(2026, 1, 25, tzinfo=timezone.utc),
    ))
    # Una baja del servicio sí lo es, y el retirado ya no cuenta como suspendido.
    retired = _client(db, router, "Retirado", "1710000012", active=False)
    db.flush()
    retired.created_at = datetime(2025, 6, 1, tzinfo=timezone.utc)
    retired.terminated_at = datetime(2026, 1, 28, 12, tzinfo=timezone.utc)
    db.add(ClientTermination(client_id=retired.id, terminated_at=date(2026, 1, 28), reason="moving"))
    db.commit()

    report = get_clients_report(
        db, datetime(2026, 1, 1, tzinfo=timezone.utc), datetime(2026, 1, 31, tzinfo=timezone.utc)
    )
    assert report.total_clients == 2
    assert report.active_clients == 1
    assert report.suspended_clients == 1
    jan_point = next(p for p in report.evolution if p.label == "2026-01")
    assert jan_point.new_clients == 2
    assert jan_point.suspended_events == 1
    assert jan_point.churned_clients == 1
    db.close()


def test_clients_report_evolution_has_no_gaps():
    db = TestingSessionLocal()
    report = get_clients_report(
        db, datetime(2026, 1, 1, tzinfo=timezone.utc), datetime(2026, 3, 31, tzinfo=timezone.utc)
    )
    assert [p.label for p in report.evolution] == ["2026-01", "2026-02", "2026-03"]
    db.close()


# ── Reporte de consumo ────────────────────────────────────────────────────────
def test_consumption_report_top_consumers_and_peak_hours():
    db = TestingSessionLocal()
    router = Router(name="R1", ip="10.0.0.1", api_port=8728, api_username="a", password_enc="x")
    db.add(router)
    db.flush()
    plan = Plan(name="Plan A", speed_down_mbps=10, speed_up_mbps=5, price=20.0)
    db.add(plan)
    db.flush()
    c1 = _client(db, router, "Cliente Grande", "1710000020")
    c2 = _client(db, router, "Cliente Chico", "1710000021")
    db.add(ClientPlan(cliente_id=c1.id, plan_id=plan.id, estado="activo"))
    db.add(ClientPlan(cliente_id=c2.id, plan_id=plan.id, estado="activo"))
    db.flush()

    base = datetime(2026, 3, 1, 10, 0, tzinfo=timezone.utc)
    peak = datetime(2026, 3, 1, 20, 0, tzinfo=timezone.utc)
    db.add(TrafficSample(router_id=router.id, client_id=c1.id, rx_delta_bytes=1000, tx_delta_bytes=1000, timestamp=base))
    db.add(TrafficSample(router_id=router.id, client_id=c1.id, rx_delta_bytes=5000, tx_delta_bytes=5000, timestamp=peak))
    db.add(TrafficSample(router_id=router.id, client_id=c2.id, rx_delta_bytes=100, tx_delta_bytes=100, timestamp=base))
    db.commit()

    report = get_consumption_report(
        db, datetime(2026, 3, 1, tzinfo=timezone.utc), datetime(2026, 3, 2, tzinfo=timezone.utc), limit=5
    )
    assert report.top_consumers[0].client_name == "Cliente Grande"
    assert report.top_consumers[0].total_bytes == 12000
    assert report.top_consumers[0].plan_name == "Plan A"
    assert report.peak_hours[0].hour == 20
    assert report.peak_hours[0].total_bytes == 10000
    assert report.by_plan[0].plan_name == "Plan A"
    assert report.by_plan[0].clients_count == 2
    db.close()


def test_consumption_report_desde_rollups_coincide_con_el_crudo(monkeypatch):
    from app.core.config import settings
    from app.services import traffic_rollups

    db = TestingSessionLocal()
    router = Router(name="R1", ip="10.0.0.1", api_port=8728, api_username="a", password_enc="x")
    db.add(router)
    db.flush()
    plan = Plan(name="Plan A", speed_down_mbps=10, speed_up_mbps=5, price=20.0)
    db.add(plan)
    db.flush()
    c1 = _client(db, router, "Cliente Grande", "1710000040")
    c2 = _client(db, router, "Cliente Chico", "1710000041")
    db.add(ClientPlan(cliente_id=c1.id, plan_id=plan.id, estado="activo"))
    db.add(ClientPlan(cliente_id=c2.id, plan_id=plan.id, estado="activo"))
    db.flush()
    # Muestras en bordes de hora y de bucket, y otra pasada la marca de agua.
    for client, minute, rx in ((c1, 0, 1000), (c1, 7, 300), (c1, 59, 40), (c2, 5, 100),
                               (c1, 600, 5000), (c2, 1200, 70)):
        db.add(TrafficSample(router_id=router.id, client_id=client.id, rx_delta_bytes=rx,
                             tx_delta_bytes=rx, timestamp=datetime(2026, 3, 1, 0, 0, tzinfo=timezone.utc)
                             + timedelta(minutes=minute)))
    db.commit()
    date_from = datetime(2026, 3, 1, 0, 7, tzinfo=timezone.utc)
    date_to = datetime(2026, 3, 1, 20, 0, tzinfo=timezone.utc)

    expected = get_consumption_report(db, date_from, date_to, limit=5)
    traffic_rollups.run_rollup(db, datetime(2026, 3, 1, 21, 0, tzinfo=timezone.utc))
    monkeypatch.setattr(settings, "TRAFFIC_ROLLUP_READS", True)
    actual = get_consumption_report(db, date_from, date_to, limit=5)

    assert actual.model_dump() == expected.model_dump()
    assert actual.top_consumers[0].total_bytes == 2 * (300 + 40 + 5000)
    db.close()


# ── Reporte de mora ────────────────────────────────────────────────────────────
def test_overdue_report_computes_days_overdue_and_totals():
    db = TestingSessionLocal()
    router = Router(name="R1", ip="10.0.0.1", api_port=8728, api_username="a", password_enc="x")
    db.add(router)
    db.flush()
    plan = Plan(name="Plan A", speed_down_mbps=10, speed_up_mbps=5, price=20.0)
    db.add(plan)
    db.flush()
    c1 = _client(db, router, "Moroso Uno", "1710000030")
    c2 = _client(db, router, "Moroso Dos", "1710000031")
    db.add(Invoice(
        client_id=c1.id, plan_id=plan.id, period="01/2026", amount=20.0,
        due_date=datetime.now(timezone.utc) - timedelta(days=10), status="overdue",
    ))
    db.add(Invoice(
        client_id=c2.id, plan_id=plan.id, period="02/2026", amount=30.0,
        due_date=datetime.now(timezone.utc) - timedelta(days=3), status="overdue",
    ))
    db.add(Invoice(
        client_id=c1.id, plan_id=plan.id, period="02/2026", amount=20.0,
        due_date=datetime.now(timezone.utc) + timedelta(days=5), status="pending",
    ))
    db.commit()

    report = get_overdue_report(db)
    assert report.total_invoices == 2
    assert report.total_clients == 2
    assert report.total_amount == 50.0
    assert report.items[0].days_overdue >= 9  # el más antiguo primero (due_date asc)
    db.close()


# ── API ──────────────────────────────────────────────────────────────────────
def test_reports_endpoints_require_auth(client: TestClient):
    for path in (
        "/api/reports/revenue",
        "/api/reports/clients",
        "/api/reports/consumption",
        "/api/reports/overdue",
        "/api/reports/network-health",
    ):
        assert client.get(path).status_code == 401


def test_reports_json_endpoints_return_200(client: TestClient):
    headers = {"Authorization": f"Bearer {_token(client)}"}
    assert client.get("/api/reports/revenue", headers=headers).status_code == 200
    assert client.get("/api/reports/clients", headers=headers).status_code == 200
    assert client.get("/api/reports/consumption", headers=headers).status_code == 200
    assert client.get("/api/reports/overdue", headers=headers).status_code == 200
    assert client.get("/api/reports/network-health", headers=headers).status_code == 200


def test_reports_rejects_invalid_group_by_at_api_level(client: TestClient):
    headers = {"Authorization": f"Bearer {_token(client)}"}
    r = client.get("/api/reports/revenue?group_by=week", headers=headers)
    assert r.status_code == 422


@pytest.mark.parametrize("report", ["revenue", "clients", "consumption", "overdue", "network-health"])
def test_reports_pdf_export(client: TestClient, report: str):
    headers = {"Authorization": f"Bearer {_token(client)}"}
    r = client.get(f"/api/reports/{report}/pdf", headers=headers)
    assert r.status_code == 200
    assert r.headers["content-type"] == "application/pdf"
    assert r.content[:4] == b"%PDF"


@pytest.mark.parametrize("report", ["revenue", "clients", "consumption", "overdue", "network-health"])
def test_reports_excel_export(client: TestClient, report: str):
    headers = {"Authorization": f"Bearer {_token(client)}"}
    r = client.get(f"/api/reports/{report}/excel", headers=headers)
    assert r.status_code == 200
    assert r.headers["content-type"] == "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    assert len(r.content) > 0


def test_date_from_after_date_to_is_rejected(client: TestClient):
    headers = {"Authorization": f"Bearer {_token(client)}"}
    r = client.get("/api/reports/revenue?date_from=2026-06-01&date_to=2026-01-01", headers=headers)
    assert r.status_code == 400


def test_pdf_title_escapes_company_name():
    """Un "&" o "<" en el nombre de la empresa no debe romper el PDF (los Paragraph interpretan marcado)."""
    from types import SimpleNamespace

    from app.schemas.reports import OverdueReport
    from app.services.reports.pdf_export import generate_overdue_pdf

    report = OverdueReport(generated_at=datetime(2026, 12, 10, tzinfo=timezone.utc), items=[], total_clients=0,
                           total_invoices=0, total_amount=0)
    pdf = generate_overdue_pdf(report, SimpleNamespace(name="Redes & Fibra <Norte>")).getvalue()
    assert pdf.startswith(b"%PDF")


# ── Nuevas pruebas de mejoras ─────────────────────────────────────────────────
def test_revenue_report_uses_payment_allocations_invoiced_and_methods():
    from app.models.billing_ledger import PaymentAllocation

    db = TestingSessionLocal()
    site = Site(name="Sitio Centro")
    db.add(site)
    db.flush()
    router = Router(name="R1", ip="10.0.0.1", api_port=8728, api_username="a", password_enc="x", site_id=site.id)
    db.add(router)
    db.flush()
    plan_a = Plan(name="Fibra 50", speed_down_mbps=50, speed_up_mbps=25, price=25.0)
    plan_b = Plan(name="Fibra 100", speed_down_mbps=100, speed_up_mbps=50, price=40.0)
    db.add_all([plan_a, plan_b])
    db.flush()

    c1 = _client(db, router, "Cliente Multi", "1710000100")
    mar_1 = datetime(2026, 3, 1, 10, 0, tzinfo=timezone.utc)
    inv_a = Invoice(client_id=c1.id, plan_id=plan_a.id, period="03/2026", amount=25.0, issue_date=mar_1, due_date=mar_1, status="paid")
    inv_b = Invoice(client_id=c1.id, plan_id=plan_b.id, period="03/2026", amount=40.0, issue_date=mar_1, due_date=mar_1, status="paid")
    db.add_all([inv_a, inv_b])
    db.flush()

    # Pago único de $70 que cubre ambas facturas ($25 + $40) y deja $5 de anticipo
    pay = ClientPayment(
        client_id=c1.id, invoice_id=inv_a.id, amount=70.0,
        payment_date=datetime(2026, 3, 5, 12, 0, tzinfo=timezone.utc),
        method="transfer", status="completed",
    )
    db.add(pay)
    db.flush()
    db.add(PaymentAllocation(payment_id=pay.id, invoice_id=inv_a.id, amount=25.0))
    db.add(PaymentAllocation(payment_id=pay.id, invoice_id=inv_b.id, amount=40.0))
    # Pago en período anterior para comparar crecimiento
    db.add(ClientPayment(
        client_id=c1.id, amount=35.0,
        payment_date=datetime(2026, 2, 10, 12, 0, tzinfo=timezone.utc),
        method="cash", status="completed",
    ))
    db.commit()

    report = get_revenue_report(
        db, "day", datetime(2026, 3, 1, tzinfo=timezone.utc), datetime(2026, 3, 31, 23, 59, tzinfo=timezone.utc)
    )
    assert report.total_amount == 70.0
    assert report.total_invoiced == 65.0
    assert report.collection_rate_pct == round(70.0 / 65.0 * 100, 1)
    assert report.previous_period_amount == 35.0
    assert report.growth_pct == 100.0
    plan_totals = {p.plan_name: p.amount for p in report.by_plan}
    assert plan_totals == {"Fibra 50": 25.0, "Fibra 100": 40.0, "Saldo a favor / anticipo": 5.0}
    assert report.by_method[0].method == "transfer"
    assert report.by_method[0].label == "Transferencia"
    assert report.by_period[0].label == "2026-03-01"
    db.close()


def test_clients_report_breakdowns_reactivations_and_filters():
    from app.models.client_status import ClientStatus

    db = TestingSessionLocal()
    site = Site(name="Norte")
    db.add(site)
    db.flush()
    router = Router(name="R-Norte", ip="10.0.0.10", api_port=8728, api_username="a", password_enc="x", site_id=site.id)
    db.add(router)
    db.flush()
    plan = Plan(name="Hogar 30", speed_down_mbps=30, speed_up_mbps=15, price=25.0)
    db.add(plan)
    db.flush()

    c1 = _client(db, router, "Fibra Activo", "1710000201", active=True)
    c1.medium = "fiber"
    c1.access_method = "pppoe"
    c2 = _client(db, router, "Radio Susp", "1710000202", active=False)
    c2.medium = "radio"
    db.flush()
    c1.created_at = datetime(2026, 4, 2, tzinfo=timezone.utc)
    c2.created_at = datetime(2026, 4, 3, tzinfo=timezone.utc)

    db.add(ClientPlan(cliente_id=c1.id, plan_id=plan.id, estado="activo"))
    db.add(ClientPlan(cliente_id=c2.id, plan_id=plan.id, estado="activo"))
    db.add(ClientStatus(client_id=c1.id, router_id=router.id, online=True, checked_at=datetime.now(timezone.utc)))
    db.add(SuspensionLog(
        client_id=c2.id, reason="Corte manual",
        suspended_at=datetime(2026, 4, 10, tzinfo=timezone.utc),
        reactivated_at=datetime(2026, 4, 12, tzinfo=timezone.utc),
    ))
    db.commit()

    report = get_clients_report(
        db, datetime(2026, 4, 1, tzinfo=timezone.utc), datetime(2026, 4, 30, tzinfo=timezone.utc)
    )
    assert report.online_clients == 1
    assert report.estimated_mrr == 25.0
    assert report.reactivated_in_period == 1
    assert report.by_plan[0].plan_name == "Hogar 30"
    assert report.by_site[0].name == "Norte"
    assert {m.key: m.count for m in report.by_medium} == {"fiber": 1, "radio": 1}

    only_fiber = get_clients_report(
        db, datetime(2026, 4, 1, tzinfo=timezone.utc), datetime(2026, 4, 30, tzinfo=timezone.utc), medium="fiber"
    )
    assert only_fiber.total_clients == 1
    assert only_fiber.active_clients == 1
    db.close()


def test_consumption_report_local_timezone_offset_matches_rollups(monkeypatch):
    from app.core.config import settings
    from app.services import traffic_rollups

    db = TestingSessionLocal()
    router = Router(name="R1", ip="10.0.0.1", api_port=8728, api_username="a", password_enc="x")
    db.add(router)
    db.flush()
    c1 = _client(db, router, "Heavy", "1710000301")
    # 20:00 UTC equivale a 15:00 en UTC-5 (-300 min)
    ts = datetime(2026, 3, 1, 20, 15, tzinfo=timezone.utc)
    db.add(TrafficSample(router_id=router.id, client_id=c1.id, rx_delta_bytes=4000, tx_delta_bytes=1000, rx_rate=2_000_000, tx_rate=500_000, timestamp=ts))
    db.commit()

    d_from = datetime(2026, 3, 1, 0, 0, tzinfo=timezone.utc)
    d_to = datetime(2026, 3, 2, 0, 0, tzinfo=timezone.utc)

    raw_report = get_consumption_report(db, d_from, d_to, tz_offset_minutes=-300)
    assert raw_report.peak_hour == 15
    assert raw_report.total_rx_bytes == 4000
    assert raw_report.total_tx_bytes == 1000
    assert raw_report.top_consumers[0].peak_rate_bps == 2_000_000
    assert raw_report.by_router[0].router_name == "R1"
    assert raw_report.daily_trend[0].date == "2026-03-01"

    traffic_rollups.run_rollup(db, datetime(2026, 3, 2, 2, 0, tzinfo=timezone.utc))
    monkeypatch.setattr(settings, "TRAFFIC_ROLLUP_READS", True)
    rollup_report = get_consumption_report(db, d_from, d_to, tz_offset_minutes=-300)
    assert rollup_report.model_dump() == raw_report.model_dump()
    db.close()


def test_overdue_report_effective_status_aging_and_promises():
    from datetime import date
    from app.models.payment_promise import PaymentPromise

    db = TestingSessionLocal()
    router = Router(name="R1", ip="10.0.0.1", api_port=8728, api_username="a", password_enc="x")
    db.add(router)
    db.flush()
    c1 = _client(db, router, "Cliente Promesa", "1710000401", active=True)
    c2 = _client(db, router, "Cliente Antiguo", "1710000402", active=False)
    now = datetime.now(timezone.utc)

    # Factura pending ya vencida (worker nocturno aún no la marcó overdue) -> debe aparecer
    db.add(Invoice(client_id=c1.id, period="11/2026", amount=25.0, due_date=now - timedelta(days=5), status="pending"))
    # Dos facturas de c2 en distintos tramos (45d y 100d)
    db.add(Invoice(client_id=c2.id, period="10/2026", amount=30.0, due_date=now - timedelta(days=45), status="overdue"))
    db.add(Invoice(client_id=c2.id, period="08/2026", amount=30.0, due_date=now - timedelta(days=100), status="overdue"))
    db.add(PaymentPromise(client_id=c1.id, promised_date=date.today() + timedelta(days=3), amount=25.0, status="active"))
    db.commit()

    report = get_overdue_report(db)
    assert report.total_invoices == 3
    assert report.total_clients == 2
    assert report.total_amount == 85.0
    assert report.promised_clients_count == 1
    assert report.promised_amount == 25.0
    aging_map = {a.bucket: a.amount for a in report.aging}
    assert aging_map["1_30"] == 25.0
    assert aging_map["31_60"] == 30.0
    assert aging_map["90_plus"] == 30.0
    assert report.by_client[0].client_name == "Cliente Antiguo"
    assert report.by_client[0].invoices_count == 2
    assert report.by_client[0].total_amount == 60.0

    only_promised = get_overdue_report(db, has_promise=True)
    assert only_promised.total_clients == 1
    assert only_promised.by_client[0].promise_status == "active"

    only_90_plus = get_overdue_report(db, aging_bucket="90_plus")
    assert only_90_plus.total_invoices == 1
    assert only_90_plus.total_amount == 30.0
    db.close()


def test_excel_exports_have_multiple_sheets(client: TestClient):
    from io import BytesIO
    from openpyxl import load_workbook

    headers = {"Authorization": f"Bearer {_token(client)}"}
    expected_sheets = {
        "revenue": ["Resumen", "Desgloses"],
        "clients": ["Resumen", "Distribución"],
        "consumption": ["Resumen", "Planes y Routers", "Tendencia y Horas Pico"],
        "overdue": ["Resumen y Aging", "Por Cliente", "Facturas Vencidas"],
        "network-health": ["Resumen", "Routers", "Clientes Afectados", "Cortes"],
    }
    for rep, sheets in expected_sheets.items():
        r = client.get(f"/api/reports/{rep}/excel", headers=headers)
        assert r.status_code == 200
        wb = load_workbook(BytesIO(r.content))
        assert wb.sheetnames == sheets


def test_network_health_report_aggregates_uptime_quality_resources_and_outages():
    from datetime import date

    from app.models.client_status import ClientStatus
    from app.models.client_status_history import ClientHealthDaily, ClientOutage, ClientStatusSample
    from app.models.router_poll_tick import RouterPollTick
    from app.models.router_resource_sample import RouterResourceSample
    from app.services.reports.queries import get_network_health_report

    db = TestingSessionLocal()
    site = Site(name="Torre Sur")
    db.add(site)
    db.flush()
    router = Router(name="R-Sur", ip="10.1.0.1", api_port=8728, api_username="a", password_enc="x", site_id=site.id)
    db.add(router)
    db.flush()
    plan = Plan(name="Fibra 50", speed_down_mbps=50, speed_up_mbps=25, price=25.0)
    db.add(plan)
    db.flush()

    c1 = _client(db, router, "Cliente Sano", "1710000501", active=True)
    c2 = _client(db, router, "Cliente Caido", "1710000502", active=True)
    db.add(ClientPlan(cliente_id=c1.id, plan_id=plan.id, estado="activo"))
    db.add(ClientPlan(cliente_id=c2.id, plan_id=plan.id, estado="activo"))

    now = datetime(2026, 5, 10, 15, 0, tzinfo=timezone.utc)
    db.add(ClientStatus(client_id=c1.id, router_id=router.id, online=True, checked_at=now))
    db.add(ClientStatus(
        client_id=c2.id, router_id=router.id, online=False, mac_mismatch=True,
        offline_since=now - timedelta(hours=2), checked_at=now,
    ))

    # Ticks de router: 3 ok, 1 fail -> 75% uptime API
    for idx, ok_val in enumerate((True, True, True, False)):
        db.add(RouterPollTick(
            router_id=router.id, timestamp=now - timedelta(minutes=10 * (idx + 1)),
            ok=ok_val, duration_ms=100 if ok_val else None,
        ))
    # Recursos de router: CPU 40% y 80% -> prom 60%, max 80%; RAM 50% usada; Temp 58°C
    db.add(RouterResourceSample(
        router_id=router.id, timestamp=now - timedelta(minutes=20),
        cpu_load=40, free_memory=500, total_memory=1000, temperature=52.0,
    ))
    db.add(RouterResourceSample(
        router_id=router.id, timestamp=now - timedelta(minutes=10),
        cpu_load=80, free_memory=500, total_memory=1000, temperature=58.0,
    ))

    # Muestras de presencia: c1 2 online (lat 10ms, loss 0%), c2 1 online + 1 offline (lat 50ms, loss 10%)
    db.add(ClientStatusSample(client_id=c1.id, timestamp=now - timedelta(minutes=30), state="online", latency_ms=10.0, packet_loss=0, jitter_ms=2.0))
    db.add(ClientStatusSample(client_id=c1.id, timestamp=now - timedelta(minutes=20), state="online", latency_ms=10.0, packet_loss=0, jitter_ms=2.0))
    db.add(ClientStatusSample(client_id=c2.id, timestamp=now - timedelta(minutes=30), state="online", latency_ms=50.0, packet_loss=10, jitter_ms=8.0))
    db.add(ClientStatusSample(client_id=c2.id, timestamp=now - timedelta(minutes=20), state="offline"))

    # Cortes: uno cerrado y uno en curso
    db.add(ClientOutage(
        client_id=c1.id, router_id=router.id,
        started_at=now - timedelta(hours=5), ended_at=now - timedelta(hours=4, minutes=50),
        duration_seconds=600, end_reason="online",
    ))
    db.add(ClientOutage(
        client_id=c2.id, router_id=router.id,
        started_at=now - timedelta(hours=2), ended_at=None,
    ))

    # Salud diaria
    db.add(ClientHealthDaily(
        client_id=c1.id, day=date(2026, 5, 10), score=95.0, level="good",
        alerts=[], alert_count=0, computed_at=now,
    ))
    db.add(ClientHealthDaily(
        client_id=c2.id, day=date(2026, 5, 10), score=40.0, level="poor",
        alerts=[{"code": "outage", "severity": "critical", "message": "Fuera de línea hace 2h"}],
        alert_count=1, computed_at=now,
    ))
    db.commit()

    report = get_network_health_report(db, now - timedelta(days=1), now + timedelta(minutes=5))
    assert report.total_active_clients == 2
    assert report.online_clients == 1
    assert report.offline_clients == 1
    assert report.mac_mismatch_clients == 1
    assert report.client_availability_pct == 75.0       # 3 online / 4 total
    assert report.router_uptime_pct == 75.0             # 3 ok / 4 ticks
    assert report.avg_poll_ms == 100.0
    assert report.total_outages == 2
    assert report.ongoing_outages == 1
    assert report.avg_health_score == 67.5
    assert report.by_router[0].avg_cpu_pct == 60.0
    assert report.by_router[0].max_cpu_pct == 80
    assert report.by_router[0].avg_mem_pct == 50.0
    assert report.by_router[0].max_temp_c == 58.0
    # Corte en curso debe aparecer primero
    assert report.recent_outages[0].ongoing is True
    assert report.recent_outages[0].client_name == "Cliente Caido"
    # Cliente afectado más grave primero
    assert report.affected_clients[0].client_name == "Cliente Caido"
    assert report.affected_clients[0].top_alert == "Fuera de línea hace 2h"

    only_poor = get_network_health_report(db, now - timedelta(days=1), now + timedelta(minutes=5), health_level="poor")
    assert len(only_poor.affected_clients) == 1
    assert only_poor.affected_clients[0].client_id == c2.id
    assert only_poor.affected_clients_total == 1

    # Paginación de clientes afectados y cortes
    p1 = get_network_health_report(
        db,
        now - timedelta(days=1),
        now + timedelta(minutes=5),
        affected_page=1,
        affected_page_size=1,
        outages_page=1,
        outages_page_size=1,
    )
    p2 = get_network_health_report(
        db,
        now - timedelta(days=1),
        now + timedelta(minutes=5),
        affected_page=2,
        affected_page_size=1,
        outages_page=2,
        outages_page_size=1,
    )
    assert p1.affected_clients_total == 2
    assert p1.affected_page == 1 and p1.affected_page_size == 1
    assert [c.client_id for c in p1.affected_clients] == [c2.id]
    assert [c.client_id for c in p2.affected_clients] == [c1.id]
    assert p1.recent_outages_total == 2
    assert p1.outages_page == 1 and p1.outages_page_size == 1
    assert p1.recent_outages[0].ongoing is True
    assert p2.recent_outages[0].ongoing is False
    db.close()
