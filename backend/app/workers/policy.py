"""
Política de ejecución de las tareas periódicas: cola, límites de tiempo y caducidad.

Fuente única: `celery_app` construye `task_routes`, `task_annotations` y las
opciones de Beat desde aquí, y `locks.single_instance` calcula el TTL del lock
a partir del límite duro. Sin dependencias de la app para poder importarse
desde cualquier sitio.

Colas (ver docs/ARQUITECTURA_ROLES.md):
  poll    sondeo de equipos: health checks y tráfico (cada 5–30 s, sensible a latencia)
  default facturación, suspensiones y resúmenes en BD (largas, no deben competir con el sondeo)
  device  reservada para acciones interactivas sobre equipos (Fase 4); aún sin tareas
"""
from dataclasses import dataclass

QUEUE_POLL = "poll"
QUEUE_DEFAULT = "default"
QUEUE_DEVICE = "device"
ALL_QUEUES = (QUEUE_POLL, QUEUE_DEFAULT, QUEUE_DEVICE)

# Margen entre el límite duro y la caducidad del lock (el lock nunca debe expirar con la tarea viva).
LOCK_TTL_MARGIN_SECONDS = 10


@dataclass(frozen=True)
class TaskPolicy:
    queue: str
    soft_time_limit: int          # segundos: lanza SoftTimeLimitExceeded dentro de la tarea
    time_limit: int               # segundos: el proceso hijo se mata
    expires: float | None = None  # segundos: Beat descarta el mensaje si nadie lo consumió a tiempo

    @property
    def lock_ttl(self) -> int:
        return self.time_limit + LOCK_TTL_MARGIN_SECONDS


TASK_POLICY: dict[str, TaskPolicy] = {
    # Sondeo cada 5 s: si un tick no se consumió en 5 s ya no sirve (se descarta, no se acumula).
    "app.workers.traffic.poll_traffic": TaskPolicy(QUEUE_POLL, 20, 30, expires=10),
    "app.workers.lb_traffic.poll_lb_interfaces": TaskPolicy(QUEUE_POLL, 20, 30, expires=5),
    # Health checks cada 30 s.
    "app.workers.health_check.check_all_routers": TaskPolicy(QUEUE_POLL, 50, 60, expires=30),
    "app.workers.lb_health.check_all_load_balancers": TaskPolicy(QUEUE_POLL, 50, 60, expires=30),
    # Recursos de los routers (CPU, memoria, temperatura) cada minuto y muestreo inmediato al crear/editar.
    "app.workers.router_resources.sample_router_resources": TaskPolicy(QUEUE_POLL, 50, 60, expires=60),
    "app.workers.router_resources.sample_single_device_resources": TaskPolicy(QUEUE_POLL, 25, 30, expires=30),
    # Presencia de clientes (PPP activo, ARP, ping desde el router) cada minuto.
    "app.workers.client_presence.check_client_presence": TaskPolicy(QUEUE_POLL, 50, 60, expires=60),
    # SNMP de las antenas/CPE: tick cada minuto; la ronda corre según el intervalo de Ajustes.
    "app.workers.cpe_snmp.poll_cpe_snmp": TaskPolicy(QUEUE_POLL, 100, 120, expires=60),
    # SNMP de los puntos de acceso (APs PtP/PtMP): tick cada minuto si el módulo está activo.
    "app.workers.ap_snmp.poll_ap_snmp": TaskPolicy(QUEUE_POLL, 100, 120, expires=60),
    # Resúmenes y reactivaciones/aplazos (cada 1–5 min).
    "app.workers.lb_traffic.rollup_lb_samples": TaskPolicy(QUEUE_DEFAULT, 240, 270, expires=300),
    "app.workers.suspension.process_scheduled_reactivations": TaskPolicy(QUEUE_DEFAULT, 50, 60, expires=60),
    "app.workers.suspension.process_scheduled_suspensions": TaskPolicy(QUEUE_DEFAULT, 50, 60, expires=60),
    # Bajo demanda (la API lo encola y espera el resultado); no es periódica.
    "app.workers.backup.run_backup": TaskPolicy(QUEUE_DEFAULT, 330, 360),
    "app.workers.backup.run_router_backup": TaskPolicy(QUEUE_DEFAULT, 110, 120),
    # Respaldos automáticos (BD y configuración de routers): tick horario, una vez al día.
    "app.workers.backup.scheduled_backups": TaskPolicy(QUEUE_DEFAULT, 1500, 1800, expires=3600),
    # Resumen periódico de alertas: tick horario, envía según frecuencia y hora configuradas.
    "app.workers.alerts.send_alert_digest": TaskPolicy(QUEUE_DEFAULT, 110, 120, expires=3600),
    # Despacho de alertas salientes (Telegram, correo, webhook) — nunca compite con el sondeo.
    "app.workers.notifications.send_alert": TaskPolicy(QUEUE_DEFAULT, 50, 60),
    # Reglas de umbral (consumo de clientes, saturación de enlaces) cada minuto.
    "app.workers.alerts.evaluate_alert_rules": TaskPolicy(QUEUE_DEFAULT, 50, 60, expires=60),
    # Importación masiva de clientes (la API la encola; el asistente consulta el avance).
    "app.workers.client_import.run_client_import": TaskPolicy(QUEUE_DEFAULT, 3300, 3600),
    # Trabajos largos (hora / día).
    "app.workers.traffic.rollup_traffic": TaskPolicy(QUEUE_DEFAULT, 240, 270, expires=300),
    "app.workers.traffic.purge_traffic_data": TaskPolicy(QUEUE_DEFAULT, 1500, 1800),
    # Historial de presencia de clientes: resumen cada 10 min y retención diaria.
    "app.workers.client_history.rollup_client_status": TaskPolicy(QUEUE_DEFAULT, 240, 270, expires=600),
    "app.workers.client_history.purge_client_status_history": TaskPolicy(QUEUE_DEFAULT, 1500, 1800),
    "app.workers.audit.purge_audit_logs": TaskPolicy(QUEUE_DEFAULT, 1500, 1800),
    "app.workers.client_history.record_client_health": TaskPolicy(QUEUE_DEFAULT, 1500, 1800, expires=3600),
    "app.workers.traffic.ensure_traffic_partitions": TaskPolicy(QUEUE_DEFAULT, 50, 60, expires=3600),
    "app.workers.suspension.daily_suspension_check": TaskPolicy(QUEUE_DEFAULT, 1500, 1800),
    "app.workers.billing.generate_monthly_invoices": TaskPolicy(QUEUE_DEFAULT, 1500, 1800, expires=3600),
    "app.workers.billing.check_overdue_invoices": TaskPolicy(QUEUE_DEFAULT, 1500, 1800),
    # Cambios de precio y velocidad de planes (sincronización con MikroTik) y los programados del día.
    "app.workers.plan_changes.run_plan_change": TaskPolicy(QUEUE_DEFAULT, 1500, 1800),
    "app.workers.plan_changes.apply_scheduled_plan_changes": TaskPolicy(QUEUE_DEFAULT, 1500, 1800),
}
