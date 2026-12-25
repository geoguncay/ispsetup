"""
Tests de autenticación — endpoints /auth/* incluyendo /auth/setup.

La clave es usar StaticPool de SQLAlchemy, que garantiza que todos los threads
comparten la misma conexión SQLite en memoria (evita el problema de tablas
vacías cuando FastAPI usa anyio.to_thread.run_sync).
"""
from unittest.mock import AsyncMock

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core import database as db_module
from app.core.database import Base
from app.core.deps import get_db
from app.core.security import hash_password

# Importar app primero
from app.main import app
from app.models.company import Company
from app.models.system_settings import SystemSettings
from app.models.user import User  # noqa: F401 — necesario para que Base conozca el modelo

# ── Engine SQLite con StaticPool (misma conexión en todos los threads) ────────
engine_test = create_engine(
    "sqlite://",  # ":memory:" implícito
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
    """Redis mock asíncrono — no requiere servidor real."""
    mock = AsyncMock()
    mock.setex = AsyncMock(return_value=True)
    mock.get = AsyncMock(return_value=None)
    mock.delete = AsyncMock(return_value=True)
    mock.incr = AsyncMock(return_value=1)
    mock.expire = AsyncMock(return_value=True)
    return mock


class FakeAsyncRedis:
    """Redis asíncrono en memoria: contadores y claves con TTL para probar el bloqueo."""

    def __init__(self):
        self.store: dict[str, str] = {}
        self.ttl: dict[str, int] = {}

    async def get(self, key):
        return self.store.get(key)

    async def setex(self, key, ttl, value):
        self.store[key] = str(value)
        self.ttl[key] = ttl
        return True

    async def incr(self, key):
        self.store[key] = str(int(self.store.get(key, 0)) + 1)
        return int(self.store[key])

    async def expire(self, key, _seconds):
        return True

    async def delete(self, *keys):
        return sum(self.store.pop(k, None) is not None for k in keys)


@pytest.fixture(autouse=True)
def setup_db(monkeypatch):
    """Crea tablas, inserta usuario de prueba y mockea Redis antes de cada test."""
    # Parchear engine global para que main.py y deps usen el mismo SQLite
    monkeypatch.setattr(db_module, "engine", engine_test)
    monkeypatch.setattr(db_module, "SessionLocal", TestingSessionLocal)

    Base.metadata.create_all(bind=engine_test)

    db = TestingSessionLocal()
    db.add(User(
        name="Test Admin",
        email="admin@test.com",
        hashed_password=hash_password("testpassword123"),
        role="admin",
        active=True,
    ))
    db.commit()
    db.close()

    # Mock de Redis en el módulo auth
    monkeypatch.setattr("app.api.auth.sessions_client", make_redis_mock())

    yield

    Base.metadata.drop_all(bind=engine_test)


@pytest.fixture
def client():
    app.dependency_overrides[get_db] = override_get_db
    with TestClient(app) as c:
        yield c
    app.dependency_overrides.clear()


# ── Tests de login ────────────────────────────────────────────────────────────
def test_login_success(client: TestClient):
    response = client.post(
        "/api/auth/login",
        json={"email": "admin@test.com", "password": "testpassword123"},
    )
    assert response.status_code == 200
    data = response.json()
    assert "access_token" in data
    assert data["token_type"] == "bearer"


def test_login_wrong_password(client: TestClient):
    response = client.post(
        "/api/auth/login",
        json={"email": "admin@test.com", "password": "wrongpassword"},
    )
    assert response.status_code == 401


def test_login_unknown_email(client: TestClient):
    response = client.post(
        "/api/auth/login",
        json={"email": "noexiste@test.com", "password": "anypassword"},
    )
    assert response.status_code == 401


def test_me_without_token(client: TestClient):
    response = client.get("/api/users/me")
    # Diferentes versiones de FastAPI devuelven 401 o 403
    assert response.status_code in (401, 403)


def test_me_with_token(client: TestClient):
    login = client.post(
        "/api/auth/login",
        json={"email": "admin@test.com", "password": "testpassword123"},
    )
    token = login.json()["access_token"]
    response = client.get(
        "/api/auth/me", headers={"Authorization": f"Bearer {token}"}
    )
    assert response.status_code == 200
    assert response.json()["email"] == "admin@test.com"
    assert response.json()["role"] == "admin"


def test_health_endpoint(client: TestClient):
    response = client.get("/api/health")
    assert response.status_code == 200
    assert response.json()["status"] == "ok"


# ── Tests de /auth/setup ──────────────────────────────────────────────────────
def test_setup_no_seed_key_configured(client: TestClient, monkeypatch):
    """ADMIN_SEED_KEY no configurada → 501."""
    monkeypatch.setattr("app.api.auth.settings.ADMIN_SEED_KEY", None)
    response = client.post("/api/auth/setup", json={"seed_key": "cualquier"})
    assert response.status_code == 501
    assert "ADMIN_SEED_KEY" in response.json()["detail"]


def test_setup_wrong_key(client: TestClient, monkeypatch):
    """Clave incorrecta → 403."""
    monkeypatch.setattr("app.api.auth.settings.ADMIN_SEED_KEY", "correcta")
    response = client.post("/api/auth/setup", json={"seed_key": "incorrecta"})
    assert response.status_code == 403


def test_setup_idempotent_same_email(client: TestClient, monkeypatch):
    """Email del admin ya existe → created=False, sin error."""
    monkeypatch.setattr("app.api.auth.settings.ADMIN_SEED_KEY", "test-key")
    response = client.post(
        "/api/auth/setup",
        json={"seed_key": "test-key", "email": "admin@test.com"},
    )
    assert response.status_code == 200
    data = response.json()
    assert data["created"] is False
    assert "ya existe" in data["message"]


def test_setup_conflict_different_admin_exists(client: TestClient, monkeypatch):
    """Admin activo con otro email → 409 Conflict."""
    monkeypatch.setattr("app.api.auth.settings.ADMIN_SEED_KEY", "test-key")
    response = client.post(
        "/api/auth/setup",
        json={"seed_key": "test-key", "email": "otro@admin.com", "password": "pass1234"},
    )
    assert response.status_code == 409
    assert "administrador activo" in response.json()["detail"]


def test_setup_creates_admin_when_no_admin_exists(monkeypatch):
    """BD vacía (sin admin) → crea el usuario, created=True."""
    engine_empty = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    EmptySession = sessionmaker(autocommit=False, autoflush=False, bind=engine_empty)
    Base.metadata.create_all(bind=engine_empty)

    def empty_db():
        db = EmptySession()
        try:
            yield db
        finally:
            db.close()

    monkeypatch.setattr("app.api.auth.settings.ADMIN_SEED_KEY", "test-key")
    monkeypatch.setattr("app.api.auth.sessions_client", make_redis_mock())

    app.dependency_overrides[get_db] = empty_db  # type: ignore
    with TestClient(app) as c:
        response = c.post(
            "/api/auth/setup",
            json={
                "seed_key": "test-key",
                "email": "nuevo@admin.com",
                "password": "securepass123",
                "name": "Nuevo Admin",
            },
        )
    app.dependency_overrides.clear()
    Base.metadata.drop_all(bind=engine_empty)

    assert response.status_code == 200
    data = response.json()
    assert data["created"] is True
    assert data["email"] == "nuevo@admin.com"


def test_inactivity_timeout_flow(client: TestClient):
    # 1. Obtener token de administrador
    login = client.post(
        "/api/auth/login",
        json={"email": "admin@test.com", "password": "testpassword123"},
    )
    token = login.json()["access_token"]

    # 2. Consultar perfil actual y verificar valor por defecto (0)
    response = client.get(
        "/api/auth/me", headers={"Authorization": f"Bearer {token}"}
    )
    assert response.status_code == 200
    user_data = response.json()
    assert "inactivity_timeout" in user_data
    assert user_data["inactivity_timeout"] == 0

    # 3. Actualizar timeout de inactividad
    user_id = user_data["id"]
    response_update = client.put(
        f"/api/users/{user_id}",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "name": "Test Admin Modified",
            "email": "admin@test.com",
            "inactivity_timeout": 15,
        }
    )
    assert response_update.status_code == 200
    assert response_update.json()["inactivity_timeout"] == 15

    # 4. Consultar /auth/me nuevamente y verificar el valor actualizado
    response_me = client.get(
        "/api/auth/me", headers={"Authorization": f"Bearer {token}"}
    )
    assert response_me.status_code == 200
    assert response_me.json()["inactivity_timeout"] == 15


# ── Sign-up del primer arranque ───────────────────────────────────────────────
def _empty_users():
    db = TestingSessionLocal()
    db.query(User).delete()
    db.commit()
    db.close()


def test_setup_status_with_users(client: TestClient):
    r = client.get("/api/auth/setup-status")
    assert r.status_code == 200
    assert r.json() == {"needs_setup": False}


def test_first_run_creates_admin_once(client: TestClient):
    _empty_users()
    assert client.get("/api/auth/setup-status").json() == {"needs_setup": True}

    body = {"name": "Dueño ISP", "email": "owner@isp.com", "password": "supersecret1", "company_name": "Mi Red"}
    r = client.post("/api/auth/first-run", json=body)
    assert r.status_code == 201
    assert "access_token" in r.json()

    me = client.get("/api/auth/me", headers={"Authorization": f"Bearer {r.json()['access_token']}"})
    assert me.status_code == 200 and me.json()["role"] == "admin"

    assert client.get("/api/auth/setup-status").json() == {"needs_setup": False}
    again = client.post("/api/auth/first-run", json={**body, "email": "otro@isp.com"})
    assert again.status_code == 409


def test_first_run_rejected_when_users_exist(client: TestClient):
    r = client.post(
        "/api/auth/first-run",
        json={"name": "Intruso", "email": "x@isp.com", "password": "supersecret1"},
    )
    assert r.status_code == 409


def test_first_run_short_password(client: TestClient):
    _empty_users()
    r = client.post(
        "/api/auth/first-run",
        json={"name": "Dueño", "email": "owner@isp.com", "password": "short"},
    )
    assert r.status_code == 422


def test_first_run_full_initial_configuration(client: TestClient):
    db = TestingSessionLocal()
    db.query(User).delete()
    db.query(Company).delete()
    db.query(SystemSettings).delete()
    db.commit()
    db.close()

    r = client.post(
        "/api/auth/first-run",
        json={
            "name": "Carlos Admin",
            "email": "carlos@fibra.ec",
            "password": "PasswordSegura123",
            "company_name": "Fibra Norte S.A.",
            "company_ruc": "1790012345001",
            "company_phone": "+593 99 123 4567",
            "company_address": "Av. Amazonas 123, Quito",
            "company_email": "contacto@fibra.ec",
            "loc_timezone": "America/Guayaquil",
            "loc_locale": "es",
            "loc_currency_code": "usd",
            "loc_currency_symbol": "$",
            "loc_date_format": "DD/MM/YYYY",
            "loc_time_format": "24H",
            "fiscal_tax_name": "IVA",
            "fiscal_tax_rate": 15,
            "fiscal_invoice_prefix": "FNE-",
            "billing_generation_mode": "cutoff_date",
            "billing_default_payment_day": 1,
            "billing_default_grace_days": 5,
            "suspension_automatic": False,
        },
    )
    assert r.status_code == 201
    token = r.json()["access_token"]
    headers = {"Authorization": f"Bearer {token}"}

    comp = client.get("/api/company", headers=headers)
    assert comp.status_code == 200
    c = comp.json()
    assert c["name"] == "Fibra Norte S.A."
    assert c["ruc"] == "1790012345001"
    assert c["phone"] == "+593 99 123 4567"
    assert c["address"] == "Av. Amazonas 123, Quito"
    assert c["email"] == "contacto@fibra.ec"

    sys_cfg = client.get("/api/settings/system", headers=headers)
    assert sys_cfg.status_code == 200
    s = sys_cfg.json()
    assert s["localization"]["loc_timezone"] == "America/Guayaquil"
    assert s["localization"]["loc_currency_code"] == "USD"
    assert s["localization"]["loc_currency_symbol"] == "$"
    assert s["fiscal"]["fiscal_tax_name"] == "IVA"
    assert s["fiscal"]["fiscal_tax_rate"] == 15.0
    assert s["fiscal"]["fiscal_invoice_prefix"] == "FNE-"
    assert s["billing"]["billing_generation_mode"] == "cutoff_date"
    assert s["billing"]["billing_default_payment_day"] == 1
    assert s["billing"]["billing_default_grace_days"] == 5
    assert s["suspension"]["suspension_automatic"] is False
    method_values = [m["value"] for m in s["catalogs"]["payment_methods"]]
    assert method_values == ["cash", "transfer", "card", "deposit"]


def test_first_run_invalid_timezone(client: TestClient):
    _empty_users()
    r = client.post(
        "/api/auth/first-run",
        json={
            "name": "Dueño",
            "email": "owner@isp.com",
            "password": "PasswordSegura123",
            "loc_timezone": "Mars/Olympus_Mons",
        },
    )
    assert r.status_code == 422


# ── Política de contraseñas (Ajustes > Seguridad) ─────────────────────────────
def _fijar_min_password(longitud: int):
    db = TestingSessionLocal()
    cfg = db.query(SystemSettings).first()
    if cfg is None:
        cfg = SystemSettings()
        db.add(cfg)
    cfg.sec_password_min_length = longitud
    db.commit()
    db.close()


def _token_admin(client: TestClient) -> str:
    r = client.post(
        "/api/auth/login",
        json={"email": "admin@test.com", "password": "testpassword123"},
    )
    return r.json()["access_token"]


def test_password_policy_crear_usuario_respeta_minimo_configurado(client: TestClient):
    _fijar_min_password(12)
    headers = {"Authorization": f"Bearer {_token_admin(client)}"}
    body = {"name": "Operador", "email": "op@isp.com", "role": "viewer"}

    r = client.post("/api/users", headers=headers, json={**body, "password": "ocho1234"})
    assert r.status_code == 422
    assert "12 caracteres" in r.text

    r = client.post("/api/users", headers=headers, json={**body, "password": "doceCaracteres"})
    assert r.status_code == 201


def test_password_policy_minimo_bajo_permite_contrasenas_cortas(client: TestClient):
    _fijar_min_password(4)
    headers = {"Authorization": f"Bearer {_token_admin(client)}"}
    body = {"name": "Operador", "email": "corto@isp.com", "role": "viewer"}

    r = client.post("/api/users", headers=headers, json={**body, "password": "abcd"})
    assert r.status_code == 201


def test_password_policy_piso_fijo_de_4_en_schema(client: TestClient):
    headers = {"Authorization": f"Bearer {_token_admin(client)}"}
    body = {"name": "Operador", "email": "tres@isp.com", "role": "viewer", "password": "abc"}
    r = client.post("/api/users", headers=headers, json=body)
    assert r.status_code == 422


def test_password_policy_actualizar_perfil_respeta_minimo(client: TestClient):
    _fijar_min_password(10)
    token = _token_admin(client)
    headers = {"Authorization": f"Bearer {token}"}
    me = client.get("/api/auth/me", headers=headers).json()

    r = client.put(f"/api/users/{me['id']}", headers=headers, json={"password": "nueveChar"})
    assert r.status_code == 422

    r = client.put(f"/api/users/{me['id']}", headers=headers, json={"password": "diezCaracteres"})
    assert r.status_code == 200


def test_password_policy_primer_arranque_respeta_minimo(client: TestClient):
    _empty_users()
    _fijar_min_password(10)
    body = {"name": "Dueño", "email": "owner@isp.com", "password": "nueveChar"}
    r = client.post("/api/auth/first-run", json=body)
    assert r.status_code == 422


# ── Bloqueo por intentos fallidos ─────────────────────────────────────────────
def _fijar_bloqueo(monkeypatch, intentos: int):
    db = TestingSessionLocal()
    cfg = db.query(SystemSettings).first()
    if cfg is None:
        cfg = SystemSettings()
        db.add(cfg)
    cfg.sec_max_login_attempts = intentos
    cfg.sec_lockout_duration_minutes = 15
    db.commit()
    db.close()
    fake = FakeAsyncRedis()
    monkeypatch.setattr("app.api.auth.sessions_client", fake)
    return fake


def _login(client: TestClient, email: str, password: str):
    return client.post("/api/auth/login", json={"email": email, "password": password})


def test_lockout_tras_maximo_de_fallos_bloquea_incluso_con_clave_correcta(client: TestClient, monkeypatch):
    _fijar_bloqueo(monkeypatch, 3)
    for _ in range(2):
        assert _login(client, "admin@test.com", "clavemala").status_code == 401
    assert _login(client, "admin@test.com", "clavemala").status_code == 401  # 3.º fallo: bloquea

    r = _login(client, "admin@test.com", "testpassword123")
    assert r.status_code == 423
    assert "bloqueada" in r.json()["detail"]


def test_lockout_acierto_antes_del_limite_reinicia_el_contador(client: TestClient, monkeypatch):
    _fijar_bloqueo(monkeypatch, 3)
    assert _login(client, "admin@test.com", "clavemala").status_code == 401
    assert _login(client, "admin@test.com", "clavemala").status_code == 401
    assert _login(client, "admin@test.com", "testpassword123").status_code == 200

    # Tras el acierto el contador vuelve a cero: dos fallos más no bloquean.
    assert _login(client, "admin@test.com", "clavemala").status_code == 401
    assert _login(client, "admin@test.com", "clavemala").status_code == 401
    assert _login(client, "admin@test.com", "testpassword123").status_code == 200


def test_lockout_cuenta_tambien_emails_inexistentes(client: TestClient, monkeypatch):
    _fijar_bloqueo(monkeypatch, 2)
    assert _login(client, "noexiste@test.com", "clavemala").status_code == 401
    assert _login(client, "noexiste@test.com", "clavemala").status_code == 401
    assert _login(client, "noexiste@test.com", "clavemala").status_code == 423


def test_lockout_no_afecta_a_otros_usuarios(client: TestClient, monkeypatch):
    _fijar_bloqueo(monkeypatch, 2)
    assert _login(client, "noexiste@test.com", "clavemala").status_code == 401
    assert _login(client, "noexiste@test.com", "clavemala").status_code == 401
    assert _login(client, "noexiste@test.com", "clavemala").status_code == 423
    assert _login(client, "admin@test.com", "testpassword123").status_code == 200


# ── Lista blanca de IPs (Ajustes > Seguridad) ─────────────────────────────────
def _request_desde(ip_socket: str, x_real_ip: str | None = None):
    from starlette.requests import Request

    headers = [(b"x-real-ip", x_real_ip.encode())] if x_real_ip else []
    return Request({"type": "http", "client": (ip_socket, 5555), "headers": headers, "path": "/"})


def test_ip_whitelist_logica_de_red_y_cidr():
    from app.services.ip_whitelist import ip_permitida

    assert ip_permitida("203.0.113.9", []) is True  # vacía: sin restricción
    assert ip_permitida("10.0.0.5", ["10.0.0.0/24"]) is True
    assert ip_permitida("10.0.1.5", ["10.0.0.0/24"]) is False
    assert ip_permitida("192.168.1.1", ["192.168.1.1"]) is True
    assert ip_permitida(None, ["10.0.0.0/24"]) is False
    assert ip_permitida("testclient", ["10.0.0.0/24"]) is False


def test_ip_whitelist_usa_x_real_ip_solo_desde_proxy_privado():
    from app.services.ip_whitelist import ip_del_cliente

    # Peer privado (nginx en docker): se confía en X-Real-IP.
    assert ip_del_cliente(_request_desde("172.18.0.7", "203.0.113.9")) == "203.0.113.9"
    # Peer público: la cabecera se ignora (no es falsificable desde fuera).
    assert ip_del_cliente(_request_desde("198.51.100.4", "10.0.0.1")) == "198.51.100.4"


def test_ip_whitelist_normaliza_y_rechaza_entradas_invalidas():
    from fastapi import HTTPException

    from app.services.ip_whitelist import normalizar_lista

    assert normalizar_lista([" 10.0.0.0/24 ", "", "192.168.1.1"]) == ["10.0.0.0/24", "192.168.1.1"]
    with pytest.raises(HTTPException) as exc:
        normalizar_lista(["999.1.1.1"])
    assert exc.value.status_code == 422


def test_ip_whitelist_no_permite_guardar_lista_que_excluye_al_admin(client: TestClient):
    headers = {"Authorization": f"Bearer {_token_admin(client)}"}
    r = client.put("/api/settings/system/security", headers=headers, json={"sec_ip_whitelist": ["10.9.9.0/24"]})
    assert r.status_code == 422
    assert "no incluye tu IP" in r.text


def test_ip_whitelist_bloquea_login_fuera_de_la_lista(client: TestClient, monkeypatch):
    _fijar_bloqueo(monkeypatch, 5)  # reutiliza el helper de bloqueo (también fija el resto)
    db = TestingSessionLocal()
    db.query(SystemSettings).first().sec_ip_whitelist = ["10.9.9.0/24"]
    db.commit()
    db.close()

    r = _login(client, "admin@test.com", "testpassword123")
    assert r.status_code == 403
    assert "IP" in r.json()["detail"]
    # Las sondas de salud no se bloquean.
    assert client.get("/api/health").status_code == 200


def test_ip_whitelist_vacia_no_bloquea(client: TestClient):
    r = _login(client, "admin@test.com", "testpassword123")
    assert r.status_code == 200


# ── Expiración de contraseña (Ajustes > Seguridad) ────────────────────────────
def _fijar_expiracion(dias: int):
    db = TestingSessionLocal()
    cfg = db.query(SystemSettings).first()
    if cfg is None:
        cfg = SystemSettings()
        db.add(cfg)
    cfg.sec_password_expiration_days = dias
    db.commit()
    db.close()


def _envejecer_contrasena(email: str, dias_atras: int):
    from datetime import UTC, datetime, timedelta

    db = TestingSessionLocal()
    user = db.query(User).filter(User.email == email).first()
    user.password_changed_at = datetime.now(UTC) - timedelta(days=dias_atras)
    db.commit()
    db.close()


def test_expiracion_bloquea_api_y_permite_cambiar_la_propia_contrasena(client: TestClient):
    _fijar_expiracion(90)
    _envejecer_contrasena("admin@test.com", 100)
    headers = {"Authorization": f"Bearer {_token_admin(client)}"}

    r = client.get("/api/users", headers=headers)
    assert r.status_code == 403
    assert r.headers.get("x-password-expired") == "1"

    assert client.get("/api/auth/me", headers=headers).status_code == 200
    me_id = client.get("/api/auth/me", headers=headers).json()["id"]
    assert client.put(f"/api/users/{me_id}", headers=headers, json={"password": "nuevaClave123"}).status_code == 200

    # El cambio reinicia el reloj: la API vuelve a responder.
    assert client.get("/api/users", headers=headers).status_code == 200


def test_expiracion_cero_no_expira_nunca(client: TestClient):
    _fijar_expiracion(0)
    _envejecer_contrasena("admin@test.com", 1000)
    headers = {"Authorization": f"Bearer {_token_admin(client)}"}
    assert client.get("/api/users", headers=headers).status_code == 200


def test_expiracion_contrasena_reciente_no_bloquea(client: TestClient):
    _fijar_expiracion(90)
    headers = {"Authorization": f"Bearer {_token_admin(client)}"}
    assert client.get("/api/users", headers=headers).status_code == 200


def test_expiracion_login_sigue_permitido_con_contrasena_vencida(client: TestClient):
    _fijar_expiracion(90)
    _envejecer_contrasena("admin@test.com", 100)
    r = _login(client, "admin@test.com", "testpassword123")
    assert r.status_code == 200


def test_expiracion_alta_de_usuario_registra_fecha_de_cambio(client: TestClient):
    headers = {"Authorization": f"Bearer {_token_admin(client)}"}
    r = client.post(
        "/api/users",
        headers=headers,
        json={"name": "Nuevo", "email": "nuevo@isp.com", "password": "claveNueva123", "role": "viewer"},
    )
    assert r.status_code == 201
    db = TestingSessionLocal()
    user = db.query(User).filter(User.email == "nuevo@isp.com").first()
    assert user.password_changed_at is not None
    db.close()


# ── Tiempo de sesión = caducidad del refresh token (Ajustes > Seguridad) ──────
def _fijar_sesion_minutos(minutos: int):
    db = TestingSessionLocal()
    cfg = db.query(SystemSettings).first()
    if cfg is None:
        cfg = SystemSettings()
        db.add(cfg)
    cfg.sec_default_session_timeout_minutes = minutos
    db.commit()
    db.close()


def _clave_refresh(fake) -> str:
    from app.core.redis import REFRESH_TOKEN_PREFIX

    return next(k for k in fake.store if k.startswith(REFRESH_TOKEN_PREFIX))


def test_sesion_login_guarda_refresh_con_el_tiempo_configurado(client: TestClient, monkeypatch):
    fake = _fijar_bloqueo(monkeypatch, 5)
    _fijar_sesion_minutos(2)
    assert _login(client, "admin@test.com", "testpassword123").status_code == 200
    assert fake.ttl[_clave_refresh(fake)] == 120


def test_sesion_refresh_renueva_el_tiempo_de_sesion(client: TestClient, monkeypatch):
    fake = _fijar_bloqueo(monkeypatch, 5)
    _fijar_sesion_minutos(2)
    refresh = _login(client, "admin@test.com", "testpassword123").json()["refresh_token"]

    r = client.post("/api/auth/refresh", json={"refresh_token": refresh})
    assert r.status_code == 200
    assert fake.ttl[_clave_refresh(fake)] == 120


def test_sesion_expirada_invalida_el_refresh(client: TestClient, monkeypatch):
    fake = _fijar_bloqueo(monkeypatch, 5)
    _fijar_sesion_minutos(2)
    refresh = _login(client, "admin@test.com", "testpassword123").json()["refresh_token"]

    # Simula la caducidad en Redis: la clave desaparece tras el tiempo de sesión.
    del fake.store[_clave_refresh(fake)]

    r = client.post("/api/auth/refresh", json={"refresh_token": refresh})
    assert r.status_code == 401
