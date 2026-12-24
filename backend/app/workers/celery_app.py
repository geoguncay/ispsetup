"""
Celery application y tareas programadas (Beat).
"""
from celery import Celery
from celery.schedules import crontab
from celery.signals import setup_logging
from kombu import Queue

from app.core.config import settings
from app.core.logging_config import configure_logging
from app.workers.policy import QUEUE_DEFAULT, QUEUE_DEVICE, QUEUE_POLL, TASK_POLICY

celery_app = Celery(
    "isp_platform",
    broker=settings.redis_broker_url,
    backend=settings.redis_broker_url,
    include=[
        "app.workers.health_check",
        "app.workers.lb_health",
        "app.workers.suspension",
        "app.workers.traffic",
        "app.workers.lb_traffic",
        "app.workers.billing",
        "app.workers.backup",
        "app.workers.client_import",
        "app.workers.router_resources",
        "app.workers.client_presence",
        "app.workers.cpe_snmp",
        "app.workers.ap_snmp",
        "app.workers.client_history",
        "app.workers.audit",
        "app.workers.notifications",
        "app.workers.alerts",
        "app.workers.plan_changes",
    ],
)

@setup_logging.connect
def _configure_worker_logging(**_kwargs):
    # Evita que Celery reemplace el formato común (JSON con role/task_id) de logging_config.
    configure_logging()


celery_app.conf.update(
    task_serializer="json",
    accept_content=["json"],
    result_serializer="json",
    timezone="America/Guayaquil",
    enable_utc=True,
    # Las tareas periódicas no devuelven nada útil: no guardar un resultado por tick (eran ~70k
    # claves/día en Redis). Las que se esperan con .get() (backup) lo activan con ignore_result=False.
    task_ignore_result=True,
    task_track_started=False,
    # ── Aislamiento por colas (app/workers/policy.py) ──
    task_default_queue=QUEUE_DEFAULT,
    task_create_missing_queues=False,
    task_queues=[Queue(q) for q in (QUEUE_DEFAULT, QUEUE_POLL, QUEUE_DEVICE)],
    task_routes={name: {"queue": p.queue} for name, p in TASK_POLICY.items()},
    task_annotations={
        name: {"soft_time_limit": p.soft_time_limit, "time_limit": p.time_limit}
        for name, p in TASK_POLICY.items()
    },
    # Un mensaje por proceso a la vez: un tick lento no deja tareas "reservadas" detrás.
    worker_prefetch_multiplier=1,
    task_acks_late=True,
    worker_redirect_stdouts_level="INFO",
    beat_schedule={
        # Reglas de alerta por umbral (consumo de clientes, saturación de enlaces) cada minuto
        "evaluate-alert-rules": {
            "task": "app.workers.alerts.evaluate_alert_rules",
            "schedule": 60.0,  # segundos
        },
        # Resumen periódico de alertas (decide la tarea según frecuencia y hora)
        "send-alert-digest": {
            "task": "app.workers.alerts.send_alert_digest",
            "schedule": crontab(minute=2),
        },
        # Respaldos automáticos de la BD y de la configuración de los routers
        "scheduled-backups": {
            "task": "app.workers.backup.scheduled_backups",
            "schedule": crontab(minute=15),
        },
        # Health check de todos los routers cada 30 segundos
        "check-all-routers-health": {
            "task": "app.workers.health_check.check_all_routers",
            "schedule": 30.0,  # segundos
        },
        # Health check de todos los balanceadores de carga cada 30 segundos
        "check-all-load-balancers-health": {
            "task": "app.workers.lb_health.check_all_load_balancers",
            "schedule": 30.0,  # segundos
        },
        # Recursos de los routers (CPU, memoria, disco, temperatura, sesiones) cada minuto
        "sample-router-resources": {
            "task": "app.workers.router_resources.sample_router_resources",
            "schedule": 60.0,  # segundos
        },
        # Estado de conexión de los clientes (PPP activo, ARP, leases, ping) cada minuto
        "check-client-presence": {
            "task": "app.workers.client_presence.check_client_presence",
            "schedule": 60.0,  # segundos
        },
        # Señal, CCQ y tasas de las antenas/CPE por SNMP. Beat la dispara cada minuto y la tarea
        # solo corre cuando toca según el intervalo de Ajustes (snmp_interval_minutes).
        "poll-cpe-snmp": {
            "task": "app.workers.cpe_snmp.poll_cpe_snmp",
            "schedule": 60.0,  # segundos
        },
        # Monitoreo SNMP de los puntos de acceso (APs PtP y PtMP) cuando el módulo está activo.
        "poll-ap-snmp": {
            "task": "app.workers.ap_snmp.poll_ap_snmp",
            "schedule": 60.0,  # segundos
        },
        # Historial de presencia de clientes: resumen por hora y día, y retención del detalle
        "rollup-client-status": {
            "task": "app.workers.client_history.rollup_client_status",
            "schedule": 600.0,  # segundos
        },
        # Auditoría: borra los eventos más antiguos que la retención configurada (Ajustes → Auditoría)
        "purge-audit-logs": {
            "task": "app.workers.audit.purge_audit_logs",
            "schedule": crontab(hour=3, minute=15),
        },
        "purge-client-status-history": {
            "task": "app.workers.client_history.purge_client_status_history",
            "schedule": crontab(hour=3, minute=45),
        },
        # Puntaje de salud y alertas de los clientes (el día en curso se recalcula cada hora)
        "record-client-health": {
            "task": "app.workers.client_history.record_client_health",
            "schedule": crontab(minute=20),
        },
        # Verificación diaria de suspensiones a la 1:00 AM
        "daily-suspension-check": {
            "task": "app.workers.suspension.daily_suspension_check",
            "schedule": crontab(hour=1, minute=0),
        },
        # Reactivaciones programadas (suspensión "hasta" una fecha), revisadas cada minuto
        "process-scheduled-reactivations": {
            "task": "app.workers.suspension.process_scheduled_reactivations",
            "schedule": 60.0,  # segundos
        },
        # Suspensiones aplazadas ("Aplazar"), revisadas cada minuto
        "process-scheduled-suspensions": {
            "task": "app.workers.suspension.process_scheduled_suspensions",
            "schedule": 60.0,  # segundos
        },
        # El sondeo de tráfico tarda entre 4 y 8 s en CCR con conntrack amplio.
        "poll-traffic-10s": {
            "task": "app.workers.traffic.poll_traffic",
            "schedule": 10.0,  # segundos
        },
        # Monitoreo de interfaces de balanceadores de carga cada 5 segundos
        "poll-lb-interfaces-5s": {
            "task": "app.workers.lb_traffic.poll_lb_interfaces",
            "schedule": 5.0,  # segundos
        },
        # Resumen por hora de las interfaces de balanceadores y retención del detalle
        "rollup-lb-samples-5m": {
            "task": "app.workers.lb_traffic.rollup_lb_samples",
            "schedule": 300.0,  # segundos
        },
        # Retención de tráfico: particiones de crudo vencidas y agregados antiguos
        "purge-traffic-data": {
            "task": "app.workers.traffic.purge_traffic_data",
            "schedule": crontab(hour=3, minute=30),
        },
        # Agregados de tráfico (5 min y 1 h) a partir del crudo
        "rollup-traffic-5m": {
            "task": "app.workers.traffic.rollup_traffic",
            "schedule": 300.0,  # segundos
        },
        # Particiones mensuales de tráfico creadas por adelantado (sin DDL en cada tick)
        "ensure-traffic-partitions": {
            "task": "app.workers.traffic.ensure_traffic_partitions",
            "schedule": crontab(hour=0, minute=30),
        },
        # Generación de facturas: se evalúa cada hora; el día y la hora reales
        # de generación de cada cliente se resuelven en la tarea según
        # Ajustes > Facturación (día fijo o día de corte del cliente).
        "generate-monthly-invoices": {
            "task": "app.workers.billing.generate_monthly_invoices",
            "schedule": crontab(minute=0),
        },
        # Cambios de precio o velocidad programados para hoy, antes de la generación de facturas
        "apply-scheduled-plan-changes": {
            "task": "app.workers.plan_changes.apply_scheduled_plan_changes",
            "schedule": crontab(hour=0, minute=5),
        },
        # Verificación diaria de facturas vencidas a las 2:00 AM
        "check-overdue-invoices": {
            "task": "app.workers.billing.check_overdue_invoices",
            "schedule": crontab(hour=2, minute=0),
        },
    },
)

# Caducidad de cada tick periódico: si nadie lo consume a tiempo se descarta, no se acumula.
for _entry in celery_app.conf.beat_schedule.values():
    _policy = TASK_POLICY[_entry["task"]]
    if _policy.expires is not None:
        _entry.setdefault("options", {})["expires"] = _policy.expires
