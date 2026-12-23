"""
Agregados del dashboard.

Todo se calcula con COUNT/SUM/GROUP BY en la base de datos; el estado de routers y
balanceadores llega ya resuelto (health check cacheado en Redis) desde la capa API.
"""
from __future__ import annotations

from collections import Counter
from datetime import datetime, timedelta

from sqlalchemy import case, func
from sqlalchemy.orm import Session, selectinload

from app.models.ap_monitoring import AccessPointSnmpStatus
from app.models.audit_log import AuditLog
from app.models.client import Client
from app.models.inventory import InventoryItem
from app.models.invoice import Invoice
from app.models.load_balancer import LoadBalancer
from app.models.map_topology import MapAccessPoint, MapLink
from app.models.payment import ClientPayment
from app.models.router import Router
from app.models.suspension_log import SuspensionLog
from app.models.system_settings import SystemSettings
from app.schemas.dashboard import (
    ActivityFeed,
    ActivityItem,
    ClientsSummary,
    DashboardAlert,
    FinanceSummary,
    MapPoint,
    NetworkSummary,
    RevenueTrend,
    RevenueTrendPoint,
    StatusCounts,
)
from app.services.audit_service import AuditAction
from app.services.map_coords import resolve_device_coordinates

KNOWN_STATUSES = ("online", "offline", "tunnel_down", "degraded", "no_internet")
CLIENT_MEDIA = ("radio", "fiber", "unspecified")
CLIENT_ACCESS_METHODS = ("static", "pppoe")
# Solo cuentan los pagos efectivamente cobrados, igual que el reporte de ingresos.
PAYMENT_OK = "completed"
# Ruido de sesión: no aporta al feed de actividad operativa.
ACTIVITY_EXCLUDED_ACTIONS = (AuditAction.USER_LOGIN, AuditAction.USER_LOGIN_FAILED, AuditAction.USER_LOGOUT)


def now_local() -> datetime:
    """Ahora con la zona horaria del servidor (los límites de 'hoy'/'mes' son locales)."""
    return datetime.now().astimezone()


def month_start(dt: datetime) -> datetime:
    return dt.replace(day=1, hour=0, minute=0, second=0, microsecond=0)


def shift_month(dt: datetime, delta: int) -> datetime:
    """Primer día del mes `delta` meses antes/después de `dt` (dt debe ser día 1)."""
    index = dt.year * 12 + (dt.month - 1) + delta
    return dt.replace(year=index // 12, month=index % 12 + 1, day=1)


def count_statuses(statuses: list[str | None]) -> StatusCounts:
    counter = Counter(s if s in KNOWN_STATUSES else "unknown" for s in statuses)
    return StatusCounts(
        total=len(statuses),
        online=counter["online"],
        offline=counter["offline"],
        tunnel_down=counter["tunnel_down"],
        degraded=counter["degraded"],
        no_internet=counter["no_internet"],
        unknown=counter["unknown"],
    )


def _sum_payments(db: Session, start: datetime, end: datetime) -> tuple[float, int]:
    total, count = (
        db.query(func.coalesce(func.sum(ClientPayment.amount), 0), func.count(ClientPayment.id))
        .filter(ClientPayment.status == PAYMENT_OK)
        .filter(ClientPayment.payment_date >= start, ClientPayment.payment_date < end)
        .one()
    )
    return round(float(total), 2), int(count)


def get_clients_summary(db: Session, now: datetime) -> ClientsSummary:
    total, active, scheduled, pending_plan, without_location = db.query(
        func.count(Client.id),
        func.coalesce(func.sum(case((Client.active.is_(True), 1), else_=0)), 0),
        func.count(Client.scheduled_suspension),
        func.count(Client.pending_plan_id),
        func.coalesce(
            func.sum(case(((Client.latitude.is_(None)) | (Client.longitude.is_(None)), 1), else_=0)),
            0,
        ),
    ).one()
    total, active = int(total), int(active)

    by_medium = dict.fromkeys(CLIENT_MEDIA, 0)
    for medium, n in db.query(Client.medium, func.count(Client.id)).group_by(Client.medium).all():
        by_medium[medium if medium in by_medium else "unspecified"] += n

    by_access = dict.fromkeys(CLIENT_ACCESS_METHODS, 0)
    for method, n in db.query(Client.access_method, func.count(Client.id)).group_by(Client.access_method).all():
        by_access[method] = by_access.get(method, 0) + n

    return ClientsSummary(
        total=total,
        active=active,
        suspended=total - active,
        scheduled_suspensions=int(scheduled),
        pending_plan_changes=int(pending_plan),
        by_medium=by_medium,
        by_access_method=by_access,
        without_location=int(without_location),
    )


def get_finance_summary(db: Session, now: datetime) -> FinanceSummary:
    today = now.replace(hour=0, minute=0, second=0, microsecond=0)
    this_month = month_start(now)
    prev_month = shift_month(this_month, -1)
    next_month = shift_month(this_month, 1)

    collected_today, _ = _sum_payments(db, today, today + timedelta(days=1))
    collected_month, _ = _sum_payments(db, this_month, next_month)
    collected_prev, _ = _sum_payments(db, prev_month, this_month)

    def invoice_totals(*statuses: str) -> tuple[int, float, int]:
        # Suma el saldo pendiente (monto - aplicado), no el monto: una factura parcial solo debe lo que falta.
        n, amount, clients = (
            db.query(
                func.count(Invoice.id),
                func.coalesce(func.sum(Invoice.amount - Invoice.amount_paid), 0),
                func.count(func.distinct(Invoice.client_id)),
            )
            .filter(Invoice.status.in_(statuses))
            .one()
        )
        return int(n), round(float(amount), 2), int(clients)

    pending_n, pending_amount, _c = invoice_totals("pending", "partial")
    overdue_n, overdue_amount, overdue_clients = invoice_totals("overdue")

    return FinanceSummary(
        collected_today=collected_today,
        collected_month=collected_month,
        collected_previous_month=collected_prev,
        pending_invoices=pending_n,
        pending_amount=pending_amount,
        overdue_invoices=overdue_n,
        overdue_amount=overdue_amount,
        overdue_clients=overdue_clients,
    )


def get_network_summary(db: Session) -> NetworkSummary:
    roles = dict(
        db.query(MapAccessPoint.role, func.count(MapAccessPoint.id))
        .filter(MapAccessPoint.active.is_(True))
        .group_by(MapAccessPoint.role)
        .all()
    )
    kinds = dict(db.query(MapLink.kind, func.count(MapLink.id)).group_by(MapLink.kind).all())
    radio_clients = int(db.query(func.count(Client.id)).filter(Client.medium == "radio").scalar() or 0)
    return NetworkSummary(
        access_points=int(roles.get("ap", 0)),
        # Los clientes con medio "radio" cuentan automáticamente como estaciones.
        stations=int(roles.get("station", 0)) + radio_clients,
        radio_clients=radio_clients,
        ptp_links=int(kinds.get("ptp", 0)),
    )


def get_map_points(
    db: Session,
    router_status: dict[str, str],
    lb_status: dict[str, str],
) -> list[MapPoint]:
    """Routers, balanceadores, APs y estaciones con coordenadas propias o heredadas de su sitio."""
    routers = (
        db.query(Router)
        .options(selectinload(Router.site))
        .filter(Router.active.is_(True))
        .all()
    )
    lbs = (
        db.query(LoadBalancer)
        .options(selectinload(LoadBalancer.site))
        .filter(LoadBalancer.active.is_(True))
        .all()
    )
    aps = (
        db.query(MapAccessPoint)
        .options(selectinload(MapAccessPoint.site), selectinload(MapAccessPoint.snmp_status))
        .filter(MapAccessPoint.active.is_(True))
        .all()
    )
    coords = resolve_device_coordinates(lbs, routers, aps)

    points: list[MapPoint] = []
    for r in routers:
        pos = coords.get(f"router:{r.id}")
        if not pos:
            continue
        points.append(MapPoint(
            id=r.id, name=r.name, latitude=pos[0], longitude=pos[1],
            kind="router", status=router_status.get(str(r.id), "unknown"),
        ))
    for lb in lbs:
        pos = coords.get(f"load_balancer:{lb.id}")
        if not pos:
            continue
        points.append(MapPoint(
            id=lb.id, name=lb.name, latitude=pos[0], longitude=pos[1],
            kind="load_balancer", status=lb_status.get(str(lb.id), "unknown"),
        ))
    for ap in aps:
        pos = coords.get(f"ap:{ap.id}")
        if not pos:
            continue
        points.append(MapPoint(
            id=ap.id, name=ap.name, latitude=pos[0], longitude=pos[1],
            kind="station" if ap.role == "station" else "ap",
            status=ap.snmp_status.status if ap.snmp_status else None,
        ))
    return points


def build_alerts(
    db: Session,
    infra_routers: StatusCounts,
    infra_lbs: StatusCounts,
    clients: ClientsSummary,
    finance: FinanceSummary | None,
    now: datetime,
    *,
    user=None,
) -> list[DashboardAlert]:
    from app.models.alert import CHANNEL_IN_APP, RULE_TYPES, AlertEvent, AlertRule
    from app.services.alerts.digest import ALERT_TYPE_LABELS
    from app.services.notifications.preferences import is_in_app_event_visible

    alerts: list[DashboardAlert] = []
    cfg = db.query(SystemSettings).first()
    if cfg is not None and not bool(getattr(cfg, "in_app_notifications_enabled", True)):
        return []

    show_router_down = is_in_app_event_visible(cfg, "router_down", user=user)
    show_no_internet = is_in_app_event_visible(cfg, "no_internet", user=user)

    r_off = (infra_routers.offline + infra_routers.tunnel_down) if show_router_down else 0
    r_no_net = infra_routers.no_internet if show_no_internet else 0
    routers_down = r_off + r_no_net
    if routers_down:
        parts = []
        if show_router_down and infra_routers.offline:
            parts.append(f"{infra_routers.offline} sin respuesta")
        if show_router_down and infra_routers.tunnel_down:
            parts.append(f"{infra_routers.tunnel_down} con túnel caído")
        if show_no_internet and infra_routers.no_internet:
            parts.append(f"{infra_routers.no_internet} sin Internet")
        alerts.append(DashboardAlert(
            code="routers_down", severity="critical", title="Routers sin conexión o sin Internet",
            count=routers_down,
            detail=", ".join(parts) or None,
            link="/routers",
        ))

    lbs_enabled = True if cfg is None else bool(cfg.devices_load_balancers_enabled)
    show_lb_down = is_in_app_event_visible(cfg, "lb_down", user=user)
    lb_off = (infra_lbs.offline + infra_lbs.tunnel_down) if show_lb_down else 0
    lb_no_net = infra_lbs.no_internet if show_no_internet else 0
    lbs_down = lb_off + lb_no_net
    if lbs_enabled and lbs_down:
        lb_parts = []
        if show_lb_down and infra_lbs.offline:
            lb_parts.append(f"{infra_lbs.offline} sin respuesta")
        if show_lb_down and infra_lbs.tunnel_down:
            lb_parts.append(f"{infra_lbs.tunnel_down} con túnel caído")
        if show_no_internet and infra_lbs.no_internet:
            lb_parts.append(f"{infra_lbs.no_internet} sin Internet")
        alerts.append(DashboardAlert(
            code="load_balancers_down", severity="critical", title="Balanceadores sin conexión o sin Internet",
            count=lbs_down,
            detail=", ".join(lb_parts) or None,
            link="/load-balancers",
        ))
    if lbs_enabled and infra_lbs.degraded and is_in_app_event_visible(cfg, "wan_degraded", user=user):
        alerts.append(DashboardAlert(
            code="load_balancers_degraded", severity="warning", title="Balanceadores con WAN caída",
            count=infra_lbs.degraded,
            detail="Una o más WAN sin salida a Internet; el tráfico sigue por las demás",
            link="/load-balancers",
        ))
    if cfg and cfg.devices_aps_enabled and is_in_app_event_visible(cfg, "ap_down", user=user):
        aps_down = (
            db.query(func.count(AccessPointSnmpStatus.ap_id))
            .join(MapAccessPoint, MapAccessPoint.id == AccessPointSnmpStatus.ap_id)
            .filter(MapAccessPoint.active.is_(True), AccessPointSnmpStatus.status == "offline")
            .scalar()
        )
        if aps_down:
            alerts.append(DashboardAlert(
                code="aps_down", severity="warning", title="APs sin conexión",
                count=int(aps_down), link="/access-points",
            ))

    # Alertas abiertas de reglas configurables: solo cuentan las reglas con canal `ispsetup` (o legacy)
    rules_by_id = {r.id: r for r in db.query(AlertRule).all()}
    open_rule_events = (
        db.query(AlertEvent.alert_type, AlertEvent.severity, AlertEvent.rule_id)
        .filter(AlertEvent.resolved_at.is_(None), AlertEvent.alert_type.in_(RULE_TYPES))
        .all()
    )
    grouped_rules: dict[tuple[str, str], int] = {}
    for alert_type, severity, rule_id in open_rule_events:
        rule_obj = rules_by_id.get(rule_id) if rule_id else None
        r_channels = list(rule_obj.channels or []) if rule_obj is not None else [CHANNEL_IN_APP]
        if not is_in_app_event_visible(cfg, alert_type, user=user, rule_channels=r_channels):
            continue
        grouped_rules[(alert_type, severity)] = grouped_rules.get((alert_type, severity), 0) + 1

    for (alert_type, severity), count in sorted(grouped_rules.items(), key=lambda item: (item[0][1] != "critical", item[0][0])):
        alerts.append(DashboardAlert(
            code=alert_type, severity=severity, title=ALERT_TYPE_LABELS.get(alert_type, alert_type),
            count=int(count), link="/notificaciones",
        ))
    if finance and finance.overdue_invoices and is_in_app_event_visible(cfg, "overdue_invoices", user=user):
        alerts.append(DashboardAlert(
            code="overdue_invoices", severity="warning", title="Facturas vencidas",
            count=finance.overdue_invoices,
            detail=f"{finance.overdue_clients} clientes en mora por ${finance.overdue_amount:,.2f}",
            link="/reports/overdue",
        ))

    if is_in_app_event_visible(cfg, "low_stock", user=user):
        low_stock = (
            db.query(func.count(InventoryItem.id))
            .filter(InventoryItem.quantity <= InventoryItem.min_alert)
            .scalar()
        )
        if low_stock:
            alerts.append(DashboardAlert(
                code="low_stock", severity="warning", title="Stock bajo en inventario",
                count=int(low_stock), link="/inventory",
            ))

    if is_in_app_event_visible(cfg, "suspensions_due", user=user):
        due_suspensions = (
            db.query(func.count(Client.id))
            .filter(Client.active.is_(True), Client.scheduled_suspension.isnot(None), Client.scheduled_suspension <= now)
            .scalar()
        )
        if due_suspensions:
            alerts.append(DashboardAlert(
                code="suspensions_due", severity="info", title="Suspensiones programadas por ejecutar",
                count=int(due_suspensions), link="/clients",
        ))
    if clients.without_location:
        alerts.append(DashboardAlert(
            code="clients_without_location", severity="info", title="Clientes sin ubicación en el mapa",
            count=clients.without_location, link="/clients",
        ))
    return alerts


def get_revenue_trend(db: Session, months: int, now: datetime) -> RevenueTrend:
    first = shift_month(month_start(now), -(months - 1))
    points: list[RevenueTrendPoint] = []
    for i in range(months):
        start = shift_month(first, i)
        amount, count = _sum_payments(db, start, shift_month(start, 1))
        points.append(RevenueTrendPoint(label=start.strftime("%Y-%m"), amount=amount, payments_count=count))
    return RevenueTrend(points=points)


def get_activity(db: Session, include_audit: bool, limit: int) -> ActivityFeed:
    """
    Admin: últimas acciones auditadas. Resto de roles: solo suspensiones/reactivaciones
    (el registro de auditoría es exclusivo de admin).
    """
    items: list[ActivityItem] = []
    if include_audit:
        rows = (
            db.query(AuditLog)
            .filter(AuditLog.action.notin_(ACTIVITY_EXCLUDED_ACTIONS))
            .order_by(AuditLog.created_at.desc())
            .limit(limit)
            .all()
        )
        for row in rows:
            summary = row.detail.get("summary") if isinstance(row.detail, dict) else None
            items.append(ActivityItem(
                id=str(row.id), kind="audit", action=row.action,
                title=summary or row.action, entity_type=row.entity_type,
                entity_name=row.entity_name, user_name=row.user_name, created_at=row.created_at,
            ))
        return ActivityFeed(items=items)

    logs = (
        db.query(SuspensionLog, Client.full_name)
        .join(Client, SuspensionLog.client_id == Client.id)
        .order_by(func.coalesce(SuspensionLog.reactivated_at, SuspensionLog.suspended_at).desc())
        .limit(limit)
        .all()
    )
    for log, client_name in logs:
        reactivated = log.reactivated_at is not None
        items.append(ActivityItem(
            id=str(log.id),
            kind="reactivation" if reactivated else "suspension",
            action="CLIENT_REACTIVATE" if reactivated else "CLIENT_SUSPEND",
            title="Cliente reactivado" if reactivated else f"Cliente suspendido: {log.reason}",
            entity_type="Client", entity_name=client_name, user_name=log.user_name,
            created_at=log.reactivated_at or log.suspended_at,
        ))
    return ActivityFeed(items=items)
