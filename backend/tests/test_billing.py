import uuid
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool
from unittest.mock import ANY, AsyncMock, patch
from datetime import datetime, timedelta, timezone

from app.core import database as db_module
from app.core.database import Base
from app.core.deps import get_db
from app.core.security import hash_password
from app.main import app
from app.models.user import User
from app.models.plan import Plan
from app.models.router import Router
from app.models.client import Client
from app.models.client_plan import ClientPlan
from app.models.static_ip import StaticIP
from app.models.invoice import Invoice
from app.models.payment import ClientPayment
from app.models.suspension_log import SuspensionLog
from app.workers.billing import generate_monthly_invoices, check_overdue_invoices

engine_test = create_engine(
    "sqlite://",
    connect_args={"check_same_thread": False},
    poolclass=StaticPool,
)
TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine_test)


def override_get_db():
    db = TestingSessionLocal()
    try:
        yield db
    finally:
        db.close()


def make_redis_mock() -> AsyncMock:
    mock = AsyncMock()
    mock.setex = AsyncMock(return_value=True)
    mock.get = AsyncMock(return_value=None)
    mock.delete = AsyncMock(return_value=True)
    return mock


@pytest.fixture(autouse=True)
def setup_db(monkeypatch):
    monkeypatch.setattr(db_module, "engine", engine_test)
    monkeypatch.setattr(db_module, "SessionLocal", TestingSessionLocal)
    monkeypatch.setattr("app.api.auth.sessions_client", make_redis_mock())

    Base.metadata.create_all(bind=engine_test)

    db = TestingSessionLocal()
    # Agregar un administrador
    db.add(User(
        name="Test Admin",
        email="admin@test.com",
        hashed_password=hash_password("adminpass123"),
        role="admin",
        active=True,
    ))
    # Agregar un router
    r = Router(
        name="Router Central",
        ip="10.0.0.1",
        api_port=8728,
        api_username="admin",
        password_enc="enc_pass",
        active=True,
    )
    db.add(r)
    # Agregar un plan
    p = Plan(
        name="Plan Fibra 20M",
        speed_down_mbps=20,
        speed_up_mbps=10,
        speed_down_kbps=20000,
        speed_up_kbps=10000,
        price=25.00,
    )
    db.add(p)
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


def test_generate_monthly_invoices_task():
    db = TestingSessionLocal()
    router = db.query(Router).first()
    plan = db.query(Plan).first()

    # Crear cliente activo con plan activo (de alta hace tiempo, para que el
    # periodo en curso no sea su primer periodo y así no se prorratee)
    c = Client(
        full_name="Cliente Activo",
        cedula="1724024888",
        phone="0999999999",
        address="Quito",
        router_id=router.id,
        access_method="static",
        active=True,
        created_at=datetime(2020, 1, 1),
    )
    db.add(c)
    db.flush()
    db.add(ClientPlan(cliente_id=c.id, plan_id=plan.id, estado="activo"))
    db.commit()

    # Ejecutar tarea de facturación mensual
    res = generate_monthly_invoices(force=True)
    assert res["status"] == "success"
    assert res["invoices_created"] == 1

    # Verificar que se creó la factura
    invoice = db.query(Invoice).filter(Invoice.client_id == c.id).first()
    assert invoice is not None
    assert invoice.amount == 25.00
    assert invoice.status == "pending"
    assert invoice.period == datetime.now().strftime("%m/%Y")

    # Ejecutar de nuevo para comprobar protección de duplicados
    res2 = generate_monthly_invoices(force=True)
    assert res2["invoices_created"] == 0
    db.close()


def test_generate_monthly_invoices_adds_tax_when_plan_price_excludes_tax():
    from app.models.system_settings import SystemSettings

    db = TestingSessionLocal()
    router = db.query(Router).first()
    plan = db.query(Plan).first()  # price = 25.00

    db.add(SystemSettings(fiscal_tax_rate=15.0))
    plan.price_includes_tax = False  # el precio del plan es la base sin impuesto

    c = Client(
        full_name="Cliente Precio Excluido",
        cedula="1724024892",
        phone="0999999999",
        address="Quito",
        router_id=router.id,
        access_method="static",
        active=True,
        created_at=datetime(2020, 1, 1),
    )
    db.add(c)
    db.flush()
    db.add(ClientPlan(cliente_id=c.id, plan_id=plan.id, estado="activo"))
    db.commit()

    res = generate_monthly_invoices(force=True)
    assert res["status"] == "success"
    assert res["invoices_created"] == 1

    invoice = db.query(Invoice).filter(Invoice.client_id == c.id).first()
    assert invoice is not None
    assert float(invoice.amount) == 28.75  # 25.00 * 1.15
    db.close()


def test_check_overdue_invoices_task():
    db = TestingSessionLocal()
    router = db.query(Router).first()
    plan = db.query(Plan).first()

    c = Client(
        full_name="Cliente Con Mora",
        cedula="1724024888",
        phone="0999999999",
        address="Quito",
        router_id=router.id,
        access_method="static",
        active=True
    )
    db.add(c)
    db.flush()

    # Crear factura pendiente vencida
    past_due = datetime.now() - timedelta(days=2)
    inv = Invoice(
        client_id=c.id,
        plan_id=plan.id,
        period="05/2026",
        amount=25.00,
        issue_date=datetime.now() - timedelta(days=12),
        due_date=past_due,
        status="pending"
    )
    db.add(inv)
    db.commit()

    # Ejecutar la verificación de vencidos
    res = check_overdue_invoices()
    assert res["status"] == "success"
    assert res["updated_count"] == 1

    # Comprobar actualización de estado
    db.refresh(inv)
    assert inv.status == "overdue"
    db.close()


@patch("app.api.payments.unsuspend_ip_in_firewall")
@patch("app.api.payments.toggle_client_queue")
def test_register_payment_and_reactivation_flow(mock_toggle_queue, mock_unsuspend_fw, client: TestClient):
    # Obtener token de admin
    login = client.post(
        "/api/auth/login",
        json={"email": "admin@test.com", "password": "adminpass123"},
    )
    token = login.json()["access_token"]
    headers = {"Authorization": f"Bearer {token}"}

    db = TestingSessionLocal()
    router = db.query(Router).first()
    plan = db.query(Plan).first()

    # Crear cliente suspendido
    c = Client(
        full_name="Cliente Suspendido",
        cedula="1724024888",
        phone="0999999999",
        address="Quito",
        router_id=router.id,
        access_method="static",
        active=False
    )
    db.add(c)
    db.flush()
    db.add(StaticIP(client_id=c.id, ip="10.0.0.50", router_id=router.id))
    db.add(ClientPlan(cliente_id=c.id, plan_id=plan.id, estado="suspendido"))

    # Crear log de suspensión activo (reactivated_at es nulo)
    log = SuspensionLog(
        client_id=c.id,
        reason="Mora de pago",
        suspended_at=datetime.now() - timedelta(days=5),
        reactivated_at=None
    )
    db.add(log)

    # Crear factura vencida
    inv = Invoice(
        client_id=c.id,
        plan_id=plan.id,
        period="05/2026",
        amount=25.00,
        issue_date=datetime.now() - timedelta(days=15),
        due_date=datetime.now() - timedelta(days=5),
        status="overdue"
    )
    db.add(inv)
    db.commit()

    inv_id = inv.id
    client_id = c.id
    db.close()

    # Pagar la factura a través del endpoint POST /api/payments
    response = client.post(
        "/api/payments",
        json={
            "invoice_id": str(inv_id),
            "amount": 25.00,
            "method": "cash",
            "notes": "Pago en oficina principal"
        },
        headers=headers
    )

    assert response.status_code == 200
    res_data = response.json()
    assert res_data["status"] == "completed"
    assert res_data["method"] == "cash"
    assert res_data["notes"] == "Pago en oficina principal"

    # Comprobar reactivación de entidades en BD
    db2 = TestingSessionLocal()
    client_db = db2.get(Client, client_id)
    assert client_db.active is True

    client_plan_db = db2.query(ClientPlan).filter(ClientPlan.cliente_id == client_id).first()
    assert client_plan_db.estado == "activo"

    log_db = db2.query(SuspensionLog).filter(SuspensionLog.client_id == client_id).first()
    assert log_db.reactivated_at is not None

    invoice_db = db2.get(Invoice, inv_id)
    assert invoice_db.status == "paid"

    # Comprobar llamadas a MikroTik y Notificación
    mock_unsuspend_fw.assert_called_once_with(ANY, "10.0.0.50")
    mock_toggle_queue.assert_called_once_with(ANY, "10.0.0.50", disabled=False)
    db2.close()


def test_get_daily_cash(client: TestClient):
    login = client.post(
        "/api/auth/login",
        json={"email": "admin@test.com", "password": "adminpass123"},
    )
    token = login.json()["access_token"]
    headers = {"Authorization": f"Bearer {token}"}

    db = TestingSessionLocal()
    router = db.query(Router).first()
    plan = db.query(Plan).first()

    c = Client(
        full_name="Cliente Transaccion",
        cedula="1724024888",
        phone="0999999999",
        address="Quito",
        router_id=router.id,
        access_method="static",
        active=True
    )
    db.add(c)
    db.flush()

    # Crear factura
    inv = Invoice(
        client_id=c.id,
        plan_id=plan.id,
        period="06/2026",
        amount=25.00,
        due_date=datetime.now() + timedelta(days=10),
        status="pending"
    )
    db.add(inv)
    db.commit()

    # Crear pago de hoy
    p = ClientPayment(
        client_id=c.id,
        invoice_id=inv.id,
        amount=25.00,
        method="transfer",
        status="completed",
        payment_date=datetime.now()
    )
    db.add(p)
    db.commit()
    db.close()

    # Consultar caja diaria
    response = client.get("/api/payments/today", headers=headers)
    assert response.status_code == 200
    res_data = response.json()
    assert res_data["total_collected"] == 25.00
    assert res_data["breakdown"]["transfer"] == 25.00
    assert len(res_data["transactions"]) == 1


def test_generate_monthly_invoices_with_custom_services():
    from app.models.custom_service import CustomService
    db = TestingSessionLocal()
    router = db.query(Router).first()
    plan = db.query(Plan).first()

    # Agregar servicio personalizado
    cs = CustomService(
        name="IP Publica",
        price=10.00,
        description="IP Fija Publica",
        active=True
    )
    db.add(cs)
    db.flush()

    # Crear cliente activo con plan activo y servicio personalizado
    c = Client(
        full_name="Cliente Premium",
        cedula="1724024888",
        phone="0999999999",
        address="Quito",
        router_id=router.id,
        access_method="static",
        active=True,
        created_at=datetime(2020, 1, 1),
    )
    db.add(c)
    db.flush()
    db.add(ClientPlan(cliente_id=c.id, plan_id=plan.id, estado="activo"))

    # Asociar custom service al cliente
    c.custom_services.append(cs)
    db.commit()

    # Ejecutar tarea de facturación mensual
    res = generate_monthly_invoices(force=True)
    assert res["status"] == "success"
    assert res["invoices_created"] == 1

    # Verificar que el monto de la factura sume plan (25.00) + custom service (10.00) = 35.00
    invoice = db.query(Invoice).filter(Invoice.client_id == c.id).first()
    assert invoice is not None
    assert float(invoice.amount) == 35.00
    db.close()


def test_create_manual_invoice_endpoint(client: TestClient):
    # Obtener token de admin
    login = client.post(
        "/api/auth/login",
        json={"email": "admin@test.com", "password": "adminpass123"},
    )
    token = login.json()["access_token"]
    headers = {"Authorization": f"Bearer {token}"}

    db = TestingSessionLocal()
    router = db.query(Router).first()
    plan = db.query(Plan).first()

    c = Client(
        full_name="Cliente Facturacion Manual",
        cedula="1724024888",
        phone="0999999999",
        address="Quito",
        router_id=router.id,
        access_method="static",
        active=True
    )
    db.add(c)
    db.commit()

    client_id = c.id
    plan_id = plan.id
    db.close()

    # Crear factura manual
    due_date = (datetime.now() + timedelta(days=10)).isoformat()
    response = client.post(
        "/api/invoices",
        json={
            "client_id": str(client_id),
            "plan_id": str(plan_id),
            "period": "07/2026",
            "amount": 50.00,
            "due_date": due_date
        },
        headers=headers
    )

    assert response.status_code == 201
    res_data = response.json()
    assert res_data["period"] == "07/2026"
    assert res_data["amount"] == 50.00
    assert res_data["client_id"] == str(client_id)
    assert res_data["plan_id"] == str(plan_id)
    assert res_data["status"] == "pending"


def test_create_manual_invoice_rejects_due_date_before_issue_date(client: TestClient):
    login = client.post(
        "/api/auth/login",
        json={"email": "admin@test.com", "password": "adminpass123"},
    )
    token = login.json()["access_token"]
    headers = {"Authorization": f"Bearer {token}"}

    db = TestingSessionLocal()
    router = db.query(Router).first()
    plan = db.query(Plan).first()

    c = Client(
        full_name="Cliente Vencimiento Invalido",
        cedula="1724024893",
        phone="0999999999",
        address="Quito",
        router_id=router.id,
        access_method="static",
        active=True
    )
    db.add(c)
    db.commit()
    client_id = c.id
    plan_id = plan.id
    db.close()

    past_due_date = (datetime.now() - timedelta(days=5)).isoformat()
    response = client.post(
        "/api/invoices",
        json={
            "client_id": str(client_id),
            "plan_id": str(plan_id),
            "period": "07/2026",
            "amount": 50.00,
            "due_date": past_due_date
        },
        headers=headers
    )

    assert response.status_code == 400
    assert "anterior a la fecha de emisión" in response.json()["detail"]


def test_generate_monthly_invoices_with_non_recurring_custom_services(client: TestClient):
    from app.models.custom_service import CustomService
    db = TestingSessionLocal()

    # 1. Limpiar o buscar datos base
    router = db.query(Router).first()
    plan = db.query(Plan).first()

    # 2. Crear servicios adicionales: uno recurrente y uno no recurrente
    cs_recurring = CustomService(
        name="Soporte VIP Recurrente",
        price=15.00,
        recurring=True,
        active=True
    )
    cs_non_recurring = CustomService(
        name="Visita Instalacion Unica",
        price=60.00,
        recurring=False,
        active=True
    )
    db.add(cs_recurring)
    db.add(cs_non_recurring)
    db.commit()

    # 3. Crear cliente con plan y ambos servicios personalizados
    c = Client(
        full_name="Cliente Con Recurrencia Mix",
        cedula="0999888777",
        phone="0987654321",
        address="Guayaquil",
        router_id=router.id,
        access_method="static",
        active=True,
        created_at=datetime(2020, 1, 1),
    )
    c.custom_services.append(cs_recurring)
    c.custom_services.append(cs_non_recurring)
    db.add(c)
    db.commit()

    # Activar plan del cliente
    cp = ClientPlan(
        cliente_id=c.id,
        plan_id=plan.id,
        fecha_inicio=datetime.now(),
        estado="activo"
    )
    db.add(cp)
    db.commit()

    client_id = c.id
    db.close()

    # 4. Ejecutar facturación mensual
    login = client.post(
        "/api/auth/login",
        json={"email": "admin@test.com", "password": "adminpass123"},
    )
    token = login.json()["access_token"]
    headers = {"Authorization": f"Bearer {token}"}

    res = client.post("/api/invoices/generate-monthly", headers=headers)
    assert res.status_code == 200

    # 5. Verificar factura generada y desasociación en DB
    db = TestingSessionLocal()
    inv = db.query(Invoice).filter(Invoice.client_id == client_id).first()
    assert inv is not None
    # Monto debe ser: plan.price (25.00) + cs_recurring.price (15.00) + cs_non_recurring.price (60.00) = 100.00
    assert float(inv.amount) == 100.00

    # Los servicios asociados a la factura deben ser ambos
    assert len(inv.custom_services) == 2
    service_names = [s.name for s in inv.custom_services]
    assert "Soporte VIP Recurrente" in service_names
    assert "Visita Instalacion Unica" in service_names

    # El cliente debe haber conservado el servicio recurrente pero perdido el no recurrente
    updated_client = db.get(Client, client_id)
    assert len(updated_client.custom_services) == 1
    assert updated_client.custom_services[0].name == "Soporte VIP Recurrente"

    db.close()


def _login_headers(client: TestClient) -> dict:
    login = client.post(
        "/api/auth/login",
        json={"email": "admin@test.com", "password": "adminpass123"},
    )
    token = login.json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


def test_generate_client_invoice_endpoint(client: TestClient):
    """Botón "Generar Factura" del modal de cliente: genera la factura del
    periodo vigente al instante, sin esperar al día configurado en Ajustes."""
    headers = _login_headers(client)

    db = TestingSessionLocal()
    router = db.query(Router).first()
    plan = db.query(Plan).first()

    # De alta desde el día 1 del mes en curso (antes del día de corte por
    # defecto, el 5): mismo periodo que "ahora", sin atrasos ni prorrateo.
    c = Client(
        full_name="Cliente Boton Generar Factura",
        cedula="1724024899",
        phone="0999999999",
        address="Quito",
        router_id=router.id,
        access_method="static",
        active=True,
        created_at=datetime.now().replace(day=1, hour=0, minute=0, second=0, microsecond=0),
    )
    db.add(c)
    db.flush()
    db.add(ClientPlan(cliente_id=c.id, plan_id=plan.id, estado="activo"))
    db.commit()
    client_id = c.id
    db.close()

    response = client.post(f"/api/clients/{client_id}/generate-invoice", headers=headers)
    assert response.status_code == 201
    res_data = response.json()
    assert res_data["client_id"] == str(client_id)
    assert res_data["amount"] == 25.00
    assert res_data["status"] == "pending"
    assert res_data["period"] == datetime.now().strftime("%m/%Y")

    # Reintentar en el mismo periodo debe rechazarse (ya existe factura no anulada)
    again = client.post(f"/api/clients/{client_id}/generate-invoice", headers=headers)
    assert again.status_code == 400


def test_generate_client_invoice_endpoint_requires_active_plan(client: TestClient):
    headers = _login_headers(client)

    db = TestingSessionLocal()
    router = db.query(Router).first()

    c = Client(
        full_name="Cliente Sin Plan",
        cedula="1724024900",
        phone="0999999999",
        address="Quito",
        router_id=router.id,
        access_method="static",
        active=True,
    )
    db.add(c)
    db.commit()
    client_id = c.id
    db.close()

    response = client.post(f"/api/clients/{client_id}/generate-invoice", headers=headers)
    assert response.status_code == 400


def test_compute_invoice_amount_prorates_first_period_only():
    """El monto de la primera factura se prorratea si el cliente arrancó a
    mitad del periodo de facturación; los periodos siguientes van completos."""
    from app.models.system_settings import SystemSettings
    from app.services.billing_cycle import compute_invoice_amount

    db = TestingSessionLocal()
    router = db.query(Router).first()
    plan = db.query(Plan).first()  # price = 25.00

    cfg = SystemSettings(billing_generation_mode="fixed_day", billing_default_payment_day=5)
    db.add(cfg)

    # Periodo de corte día 5: el ciclo 04/2026 va del 05/04 al 05/05 (30 días).
    c = Client(
        full_name="Cliente Prorrateo",
        cedula="1724024950",
        phone="0999999999",
        address="Quito",
        router_id=router.id,
        access_method="static",
        active=True,
        billing_start=datetime(2026, 4, 20),
    )
    db.add(c)
    db.commit()

    # Arranca el día 20: le quedan 15 de los 30 días del periodo → mitad del plan.
    amount, is_prorated = compute_invoice_amount(c, plan, cfg, "04/2026")
    assert is_prorated is True
    assert amount == 12.50

    # El periodo siguiente ya es un mes completo, sin prorratear.
    amount2, is_prorated2 = compute_invoice_amount(c, plan, cfg, "05/2026")
    assert is_prorated2 is False
    assert amount2 == 25.00

    db.close()


def _months_ago(dt: datetime, months: int) -> datetime:
    month = dt.month - months
    year = dt.year
    while month < 1:
        month += 12
        year -= 1
    return dt.replace(year=year, month=month, day=1)


def test_generate_client_invoice_endpoint_backfills_oldest_pending_period(client: TestClient):
    """Cliente con periodos atrasados sin facturar (ej. se le asignó el plan
    varios meses después de su alta): el botón debe generar el periodo más
    antiguo pendiente, aunque el periodo actual ya esté facturado."""
    headers = _login_headers(client)
    now = datetime.now()
    two_months_ago = _months_ago(now, 2)

    db = TestingSessionLocal()
    router = db.query(Router).first()
    plan = db.query(Plan).first()

    c = Client(
        full_name="Cliente Con Atraso",
        cedula="1724024901",
        phone="0999999999",
        address="Quito",
        router_id=router.id,
        access_method="static",
        active=True,
        created_at=two_months_ago,
        billing_start=two_months_ago,
    )
    db.add(c)
    db.flush()
    db.add(ClientPlan(cliente_id=c.id, plan_id=plan.id, estado="activo"))
    # El periodo actual ya está facturado (ej. lo generó el batch automático).
    db.add(Invoice(
        client_id=c.id, plan_id=plan.id, period=now.strftime("%m/%Y"),
        amount=25.00, issue_date=now, due_date=now + timedelta(days=10), status="pending",
    ))
    db.commit()
    client_id = c.id
    db.close()

    response = client.post(f"/api/clients/{client_id}/generate-invoice", headers=headers)
    assert response.status_code == 201
    res_data = response.json()
    assert res_data["period"] == two_months_ago.strftime("%m/%Y")
    assert res_data["amount"] == 25.00

    # Siguiente click: el periodo intermedio (mes pasado), no el actual (ya facturado).
    one_month_ago = _months_ago(now, 1)
    response2 = client.post(f"/api/clients/{client_id}/generate-invoice", headers=headers)
    assert response2.status_code == 201
    assert response2.json()["period"] == one_month_ago.strftime("%m/%Y")

    # Ya no quedan periodos atrasados: el actual está facturado, se rechaza.
    response3 = client.post(f"/api/clients/{client_id}/generate-invoice", headers=headers)
    assert response3.status_code == 400
    assert now.strftime("%m/%Y") in response3.json()["detail"]


def test_next_invoice_preview_advances_only_once_paid(client: TestClient):
    """La "Primera factura" del modal: mientras el periodo más antiguo no esté
    PAGADO se sigue mostrando (con su estado real si ya fue generada); recién
    al pagarla, la vista avanza al siguiente periodo proyectado."""
    headers = _login_headers(client)
    now = datetime.now()
    start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)

    db = TestingSessionLocal()
    router = db.query(Router).first()
    plan = db.query(Plan).first()  # price = 25.00

    c = Client(
        full_name="Cliente Preview Factura",
        cedula="1724024902",
        phone="0999999999",
        address="Quito",
        router_id=router.id,
        access_method="static",
        active=True,
        created_at=start,
        billing_start=start,
    )
    db.add(c)
    db.flush()
    db.add(ClientPlan(cliente_id=c.id, plan_id=plan.id, estado="activo"))
    db.commit()
    client_id = c.id
    db.close()

    current_period = now.strftime("%m/%Y")

    # 1. Sin ninguna factura todavía: la actual es el periodo en curso y se puede generar.
    preview = client.get(f"/api/clients/{client_id}/next-invoice-preview", headers=headers)
    assert preview.status_code == 200
    data = preview.json()
    assert data["current"]["period"] == current_period
    assert data["current"]["can_generate"] is True
    assert data["current"]["amount"] == 25.00

    # 2. Se genera la factura (pendiente de pago): sigue siendo "la actual",
    #    pero ya no se puede volver a generar.
    gen = client.post(f"/api/clients/{client_id}/generate-invoice", headers=headers)
    assert gen.status_code == 201
    invoice_id = gen.json()["id"]

    preview2 = client.get(f"/api/clients/{client_id}/next-invoice-preview", headers=headers)
    data2 = preview2.json()
    assert data2["current"]["period"] == current_period
    assert data2["current"]["can_generate"] is False
    assert data2["current"]["invoice_status"] == "pending"

    # 3. Se marca como pagada: la vista avanza al periodo siguiente.
    db = TestingSessionLocal()
    inv = db.get(Invoice, uuid.UUID(invoice_id))
    inv.status = "paid"
    db.commit()
    db.close()

    preview3 = client.get(f"/api/clients/{client_id}/next-invoice-preview", headers=headers)
    data3 = preview3.json()
    assert data3["current"]["period"] != current_period
    # Es el mes siguiente (todavía no vigente): se muestra como proyección,
    # sin botón de generar hasta que llegue su periodo.
    assert data3["current"]["can_generate"] is False
    assert data3["current"]["invoice_status"] is None


def test_create_payment_with_backdated_payment_date(client: TestClient):
    """"Registrar Pago Manual" con fecha de pago distinta a hoy: se guarda tal
    cual (para las estadísticas de caja) y no aparece en la caja de HOY."""
    headers = _login_headers(client)

    db = TestingSessionLocal()
    router = db.query(Router).first()
    plan = db.query(Plan).first()

    c = Client(
        full_name="Cliente Pago Atrasado", cedula="1724024903", phone="0999999999",
        address="Quito", router_id=router.id, access_method="static", active=True,
    )
    db.add(c)
    db.flush()
    inv = Invoice(
        client_id=c.id, plan_id=plan.id, period="08/2026", amount=25.00,
        due_date=datetime.now() + timedelta(days=10), status="pending",
    )
    db.add(inv)
    db.commit()
    invoice_id = inv.id
    db.close()

    three_days_ago = (datetime.now() - timedelta(days=3)).isoformat()
    response = client.post(
        "/api/payments",
        json={
            "invoice_id": str(invoice_id), "amount": 25.00, "method": "cash",
            "payment_date": three_days_ago,
        },
        headers=headers,
    )
    assert response.status_code == 200
    res_data = response.json()
    assert res_data["payment_date"][:10] == three_days_ago[:10]

    # No debe contarse en la caja de hoy: el cobro real fue hace 3 días.
    today_cash = client.get("/api/payments/today", headers=headers)
    assert today_cash.json()["total_collected"] == 0.0


def test_create_payment_rejects_future_payment_date(client: TestClient):
    headers = _login_headers(client)

    db = TestingSessionLocal()
    router = db.query(Router).first()
    plan = db.query(Plan).first()

    c = Client(
        full_name="Cliente Pago Futuro", cedula="1724024904", phone="0999999999",
        address="Quito", router_id=router.id, access_method="static", active=True,
    )
    db.add(c)
    db.flush()
    inv = Invoice(
        client_id=c.id, plan_id=plan.id, period="08/2026", amount=25.00,
        due_date=datetime.now() + timedelta(days=10), status="pending",
    )
    db.add(inv)
    db.commit()
    invoice_id = inv.id
    db.close()

    tomorrow = (datetime.now() + timedelta(days=1)).isoformat()
    response = client.post(
        "/api/payments",
        json={
            "invoice_id": str(invoice_id), "amount": 25.00, "method": "cash",
            "payment_date": tomorrow,
        },
        headers=headers,
    )
    assert response.status_code == 400


def test_period_bounds():
    from datetime import date
    from app.api.payments import _period_bounds

    ref = date(2026, 10, 15)  # jueves
    assert _period_bounds("day", ref, None, None) == (ref, ref)
    assert _period_bounds("week", ref, None, None) == (date(2026, 10, 12), date(2026, 10, 18))
    assert _period_bounds("month", ref, None, None) == (date(2026, 10, 1), date(2026, 10, 31))
    assert _period_bounds("quarter", ref, None, None) == (date(2026, 10, 1), date(2026, 12, 31))
    assert _period_bounds("semester", ref, None, None) == (date(2026, 7, 1), date(2026, 12, 31))
    assert _period_bounds("year", ref, None, None) == (date(2026, 1, 1), date(2026, 12, 31))
    assert _period_bounds("semester", date(2026, 3, 2), None, None) == (date(2026, 1, 1), date(2026, 6, 30))


def test_list_payments_by_period(client: TestClient):
    login = client.post(
        "/api/auth/login",
        json={"email": "admin@test.com", "password": "adminpass123"},
    )
    headers = {"Authorization": f"Bearer {login.json()['access_token']}"}

    db = TestingSessionLocal()
    router = db.query(Router).first()
    c = Client(
        full_name="Cliente Periodos", cedula="1724024999", phone="0999999998",
        address="Quito", router_id=router.id, access_method="static", active=True,
    )
    db.add(c)
    db.flush()
    now = datetime.now()
    db.add_all([
        ClientPayment(client_id=c.id, amount=10.00, method="cash", status="completed", payment_date=now),
        ClientPayment(client_id=c.id, amount=5.00, method="transfer", status="completed", payment_date=now),
        ClientPayment(client_id=c.id, amount=99.00, method="cash", status="cancelled", payment_date=now),
        ClientPayment(client_id=c.id, amount=7.00, method="cash", status="completed",
                      payment_date=now - timedelta(days=400)),
    ])
    db.commit()
    db.close()

    r = client.get("/api/payments?period=year", headers=headers)
    assert r.status_code == 200
    data = r.json()
    assert data["total_collected"] == 15.00
    assert data["count"] == 2
    assert data["breakdown"]["cash"] == 10.00
    assert data["breakdown"]["transfer"] == 5.00

    r = client.get("/api/payments?period=year&method=cash&page_size=1", headers=headers)
    assert r.json()["total_collected"] == 10.00
    assert len(r.json()["transactions"]) == 1

    r = client.get("/api/payments?period=year&search=periodos", headers=headers)
    assert r.json()["count"] == 2
    r = client.get("/api/payments?period=year&search=zzzz", headers=headers)
    assert r.json()["count"] == 0

    assert client.get("/api/payments?period=custom", headers=headers).status_code == 400


def _suspended_client(db, router_id, plan_id, cedula, stop_billing):
    c = Client(
        full_name=f"Suspendido {cedula}", cedula=cedula, phone="0999999999", address="Quito",
        router_id=router_id, access_method="static", active=False,
        stop_billing_when_suspended=stop_billing, created_at=datetime(2020, 1, 1),
    )
    db.add(c)
    db.flush()
    db.add(ClientPlan(cliente_id=c.id, plan_id=plan_id, estado="suspendido"))
    db.commit()
    return c.id


def test_suspended_client_is_not_billed_by_default():
    db = TestingSessionLocal()
    router = db.query(Router).first()
    plan = db.query(Plan).first()
    cid = _suspended_client(db, router.id, plan.id, "1724024892", stop_billing=True)

    res = generate_monthly_invoices(force=True)
    assert res["status"] == "success"
    assert db.query(Invoice).filter(Invoice.client_id == cid).count() == 0
    db.close()


def test_suspended_client_is_billed_when_policy_allows():
    db = TestingSessionLocal()
    router = db.query(Router).first()
    plan = db.query(Plan).first()
    cid = _suspended_client(db, router.id, plan.id, "1724024892", stop_billing=False)

    res = generate_monthly_invoices(force=True)
    assert res["status"] == "success"
    assert db.query(Invoice).filter(Invoice.client_id == cid).count() == 1
    db.close()
