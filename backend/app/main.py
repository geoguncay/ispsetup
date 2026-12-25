"""
Punto de entrada principal de FastAPI.
"""
import logging
import os
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI
from fastapi.concurrency import run_in_threadpool
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from prometheus_client import CONTENT_TYPE_LATEST, generate_latest
from sqlalchemy import text

from app.api import (
    access_points_api,
    alerts_api,
    audit_logs_api,
    auth,
    backups_api,
    client_billing,
    client_contract,
    client_discounts,
    client_termination,
    clients,
    company,
    connections_map_api,
    custom_services,
    dashboard_api,
    diagnostics_api,
    installation_types,
    inventory_api,
    invoices,
    load_balancers_api,
    map_topology_api,
    payments,
    plan_changes,
    plans,
    promotions,
    reports_api,
    routers_api,
    sites_api,
    speedtest,
    suppliers_api,
    system_settings_api,
    traffic_api,
    users,
    zerotier_api,
)
from app.core.config import settings
from app.core.database import engine
from app.core.logging_config import configure_logging
from app.core.metrics import build_registry
from app.core.migrations import schema_is_current
from app.core.redis import redis_client
from app.services.ip_whitelist import verificar_lista_blanca

configure_logging("api")
logger = logging.getLogger(__name__)


def _warn_if_schema_outdated() -> None:
    if engine.dialect.name != "postgresql":
        return
    try:
        if not schema_is_current(engine):
            logger.warning("El esquema de la BD no está al día: ejecuta `python -m app.run migrate`.")
    except Exception as exc:  # no impedir el arranque por una comprobación informativa
        logger.warning("No se pudo comprobar la versión del esquema: %s", exc)


# ── Lifespan (reemplaza on_event, compatible con FastAPI 0.93+) ───────────────
@asynccontextmanager
async def lifespan(app: FastAPI):
    # ── Startup ──────────────────────────────────────────────────────────────
    logger.info(f"🚀 {settings.APP_NAME} iniciando en modo {settings.ENVIRONMENT}")

    # El esquema y el seed los gestiona el rol `migrate` (python -m app.run migrate);
    # la API ya no migra al arrancar. Solo avisa si la BD no está al día.
    _warn_if_schema_outdated()

    yield  # La app corre aquí

    # ── Shutdown ─────────────────────────────────────────────────────────────
    logger.info(f"🛑 {settings.APP_NAME} detenido")


app = FastAPI(
    title=settings.APP_NAME,
    version="1.0.0",
    description="Gestión centralizada para ISP — routers MikroTik, PPPoE, ZeroTier, Facturación SRI",
    # La documentación interactiva solo existe fuera de producción.
    docs_url=None if settings.ENVIRONMENT == "production" else "/api/docs",
    redoc_url=None if settings.ENVIRONMENT == "production" else "/api/redoc",
    openapi_url=None if settings.ENVIRONMENT == "production" else "/api/openapi.json",
    lifespan=lifespan,
    # Lista blanca de IPs (Ajustes > Seguridad): se aplica a todas las rutas.
    dependencies=[Depends(verificar_lista_blanca)],
)

# Ensure upload directory exists
os.makedirs("static", exist_ok=True)
os.makedirs(settings.UPLOAD_DIR, exist_ok=True)
# Los archivos subidos pueden vivir en un volumen compartido (UPLOAD_DIR); se monta antes que /static.
app.mount("/static/uploads", StaticFiles(directory=settings.UPLOAD_DIR), name="uploads")
app.mount("/static", StaticFiles(directory="static"), name="static")

# ── CORS ─────────────────────────────────────────────────────────────────────
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    # El frontend lee el nombre de los archivos descargados (PDF/Excel) de esta cabecera.
    expose_headers=["Content-Disposition"],
)

# ── Routers ───────────────────────────────────────────────────────────────────
app.include_router(auth.router, prefix="/api")
app.include_router(users.router, prefix="/api")
app.include_router(routers_api.router, prefix="/api")
app.include_router(load_balancers_api.router, prefix="/api")
app.include_router(access_points_api.router, prefix="/api")
app.include_router(company.router, prefix="/api")
app.include_router(clients.router, prefix="/api")
app.include_router(client_billing.router, prefix="/api")
app.include_router(plans.router, prefix="/api")
app.include_router(traffic_api.router, prefix="/api")
app.include_router(custom_services.router, prefix="/api")
app.include_router(installation_types.router, prefix="/api")
app.include_router(promotions.router, prefix="/api")
app.include_router(plan_changes.router, prefix="/api")
app.include_router(client_discounts.router, prefix="/api")
app.include_router(client_contract.router, prefix="/api")
app.include_router(client_termination.router, prefix="/api")
app.include_router(sites_api.router, prefix="/api")
app.include_router(map_topology_api.router, prefix="/api")
app.include_router(connections_map_api.router, prefix="/api")
app.include_router(invoices.router, prefix="/api")
app.include_router(payments.router, prefix="/api")
app.include_router(suppliers_api.router, prefix="/api")
app.include_router(inventory_api.router, prefix="/api")
app.include_router(system_settings_api.router, prefix="/api")
app.include_router(audit_logs_api.router, prefix="/api")
app.include_router(zerotier_api.router, prefix="/api")
app.include_router(reports_api.router, prefix="/api")
app.include_router(dashboard_api.router, prefix="/api")
app.include_router(alerts_api.router, prefix="/api")
app.include_router(backups_api.router, prefix="/api")
app.include_router(diagnostics_api.router, prefix="/api")
app.include_router(speedtest.router, prefix="/api")



@app.get("/api/health", tags=["health"])
async def health_check():
    """Liveness: el proceso responde. No toca BD ni Redis (para no reiniciar contenedores por una caída ajena)."""
    return {"status": "ok", "app": settings.APP_NAME, "env": settings.ENVIRONMENT}


@app.get("/api/ready", tags=["health"])
async def readiness_check():
    """Readiness: la API puede atender tráfico (BD, Redis y esquema migrado). 503 si algo falla."""
    checks: dict[str, str] = {}

    def _db() -> str:
        with engine.connect() as conn:
            conn.execute(text("SELECT 1"))
        if engine.dialect.name == "postgresql" and not schema_is_current(engine):
            return "esquema desactualizado: ejecuta `python -m app.run migrate`"
        return "ok"

    for name, probe in (("database", lambda: run_in_threadpool(_db)), ("redis", redis_client.ping)):
        try:
            checks[name] = await probe()
            if checks[name] is True:
                checks[name] = "ok"
        except Exception as exc:
            checks[name] = f"error: {type(exc).__name__}"
    ready = all(v == "ok" for v in checks.values())
    return JSONResponse(
        status_code=200 if ready else 503, content={"status": "ready" if ready else "not_ready", "checks": checks}
    )


if settings.METRICS_ENABLED:
    _metrics_registry = build_registry()

    @app.get("/api/metrics", include_in_schema=False)
    def metrics():
        """Formato Prometheus. No requiere sesión: bloquéalo hacia fuera en el proxy (nginx)."""
        return Response(generate_latest(_metrics_registry), media_type=CONTENT_TYPE_LATEST)
