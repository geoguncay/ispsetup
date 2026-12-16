"""
Test de humo por rol: cada punto de entrada del monolito debe importarse y
exponer lo que su rol necesita. Protege la separación en roles (ver
docs/ARQUITECTURA_ROLES.md) contra imports rotos o tareas sin registrar.
"""
import importlib

EXPECTED_TASKS = {
    "app.workers.health_check.check_all_routers",
    "app.workers.lb_health.check_all_load_balancers",
    "app.workers.router_resources.sample_router_resources",
    "app.workers.client_presence.check_client_presence",
    "app.workers.cpe_snmp.poll_cpe_snmp",
    "app.workers.ap_snmp.poll_ap_snmp",
    "app.workers.alerts.evaluate_alert_rules",
    "app.workers.alerts.send_alert_digest",
    "app.workers.backup.scheduled_backups",
    "app.workers.client_history.rollup_client_status",
    "app.workers.client_history.purge_client_status_history",
    "app.workers.client_history.record_client_health",
    "app.workers.suspension.daily_suspension_check",
    "app.workers.suspension.process_scheduled_reactivations",
    "app.workers.suspension.process_scheduled_suspensions",
    "app.workers.traffic.poll_traffic",
    "app.workers.traffic.ensure_traffic_partitions",
    "app.workers.traffic.rollup_traffic",
    "app.workers.traffic.purge_traffic_data",
    "app.workers.lb_traffic.poll_lb_interfaces",
    "app.workers.lb_traffic.rollup_lb_samples",
    "app.workers.billing.generate_monthly_invoices",
    "app.workers.billing.check_overdue_invoices",
    "app.workers.plan_changes.apply_scheduled_plan_changes",
}


def test_api_role_imports_and_serves_routes():
    main = importlib.import_module("app.main")
    paths = {route.path for route in main.app.routes}
    assert "/api/health" in paths


def test_worker_role_registers_all_tasks():
    celery_module = importlib.import_module("app.workers.celery_app")
    celery_app = celery_module.celery_app
    celery_app.loader.import_default_modules()
    registered = set(celery_app.tasks.keys())
    assert EXPECTED_TASKS <= registered


def test_beat_schedule_only_references_registered_tasks():
    celery_module = importlib.import_module("app.workers.celery_app")
    celery_app = celery_module.celery_app
    celery_app.loader.import_default_modules()
    scheduled = {entry["task"] for entry in celery_app.conf.beat_schedule.values()}
    assert scheduled <= set(celery_app.tasks.keys())
    assert scheduled == EXPECTED_TASKS


def test_collector_role_imports():
    collector = importlib.import_module("app.services.netflow.collector")
    assert collector is not None
