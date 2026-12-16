"""
Cambios de precio y velocidad de planes y servicios adicionales con modo de aplicación (Fase 2 de
docs/PLAN_INSTALACION_SERVICIOS.md, ver `app.models.plan_change`).

- `preview_*`: impacto antes de guardar (clientes afectados e ingreso mensual antes y después).
- `lock_old_prices`: en next_cycle y new_clients_only, fija a cada cliente actual el precio anterior como
  precio pactado con fecha de fin (su siguiente periodo, o la fecha elegida). La facturación lo respeta
  hasta esa fecha y luego lo borra (`billing_cycle.expire_price_locks`).
- `run_change`: aplica un cambio programado al catálogo y sincroniza MikroTik; corre en segundo plano
  (`app.workers.plan_changes`) o en la tarea diaria de cambios programados.
"""
from __future__ import annotations

import logging
import uuid
from datetime import date, datetime, timezone
from decimal import Decimal

from dateutil.relativedelta import relativedelta
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.models.client import Client, client_custom_services_association
from app.models.client_plan import ClientPlan
from app.models.custom_service import CustomService
from app.models.plan import Plan
from app.models.plan_change import PlanChange
from app.models.system_settings import SystemSettings
from app.services.billing_cycle import (
    current_period_bounds,
    effective_price,
    item_price,
    price_lock_active,
    rate_for,
)
from app.services.plan_sync import NETWORK_FIELDS, sync_plan_to_routers

logger = logging.getLogger(__name__)

PRICE_FIELDS = ("price", "price_includes_tax")
SPEED_FIELDS = ("speed_down_kbps", "speed_up_kbps")
PLAN_SCHEDULED_FIELDS = PRICE_FIELDS + SPEED_FIELDS
SERVICE_SCHEDULED_FIELDS = PRICE_FIELDS
DEFAULT_LOCK_MONTHS = 12
ACTIVE_STATES = ("activo", "suspendido")


class PlanChangeError(Exception):
    def __init__(self, status_code: int, detail: str):
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


def _cfg(db: Session) -> SystemSettings:
    return db.query(SystemSettings).first() or SystemSettings()


def _num(value):
    """Decimal e int a float para comparar y guardar en JSON; el resto queda igual."""
    if isinstance(value, bool) or not isinstance(value, (int, float, Decimal)):
        return value
    return float(value)


def diff_values(target, update_data: dict, fields) -> tuple[dict, dict]:
    """(anteriores, nuevos) de los campos de `fields` que cambian de valor."""
    old, new = {}, {}
    for key in fields:
        if key in update_data and _num(update_data[key]) != _num(getattr(target, key, None)):
            old[key] = _num(getattr(target, key, None))
            new[key] = _num(update_data[key])
    return old, new


def lock_datetime(day: date) -> datetime:
    # Mediodía UTC: al leerlo en la zona local (UTC-5) sigue siendo el mismo día.
    return datetime(day.year, day.month, day.day, 12, tzinfo=timezone.utc)


def default_lock_until(today: date | None = None) -> date:
    return (today or date.today()) + relativedelta(months=DEFAULT_LOCK_MONTHS)


def _price_in_new_mode(item, old: dict, new: dict, tax_rate: float):
    """El precio anterior expresado en el modo de impuesto nuevo (si `price_includes_tax` cambió)."""
    old_price = old.get("price", _num(item.price))
    old_includes = old.get("price_includes_tax", item.price_includes_tax)
    new_includes = new.get("price_includes_tax", item.price_includes_tax)
    if old_includes == new_includes:
        return old_price
    rate = rate_for(item, tax_rate)
    total = effective_price(old_price, rate, "included" if old_includes else "excluded")
    return total if new_includes else round(total / (1 + rate / 100), 2)


def _catalog_amount(item, values: dict, tax_rate: float) -> float:
    price = values.get("price", item.price)
    includes = values.get("price_includes_tax", item.price_includes_tax)
    return effective_price(price, rate_for(item, tax_rate), "included" if includes else "excluded")


# ---------------------------------------------------------------- clientes afectados

def affected_client_plans(db: Session, plan: Plan) -> list[ClientPlan]:
    return (
        db.query(ClientPlan)
        .filter(ClientPlan.plan_id == plan.id, ClientPlan.estado.in_(ACTIVE_STATES))
        .all()
    )


def _service_rows(db: Session, cs: CustomService) -> list:
    t = client_custom_services_association
    return db.execute(
        select(t.c.client_id, t.c.unit_price, t.c.price_locked_until).where(t.c.custom_service_id == cs.id)
    ).all()


def affected_count(db: Session, target_type: str, target) -> int:
    if target_type == "plan":
        return len(affected_client_plans(db, target))
    return len(_service_rows(db, target))


def pending_scheduled(db: Session, target_type: str, target_id) -> PlanChange | None:
    column = PlanChange.plan_id if target_type == "plan" else PlanChange.custom_service_id
    return db.query(PlanChange).filter(column == target_id, PlanChange.status == "scheduled").first()


# ---------------------------------------------------------------- vista previa

def preview(db: Session, target_type: str, target, new_values: dict) -> dict:
    """Clientes afectados e ingreso mensual (con impuesto) antes y después del cambio de catálogo. Los
    clientes con precio pactado vigente no cambian de precio."""
    cfg = _cfg(db)
    rate = cfg.fiscal_tax_rate
    today = date.today()
    _, new = diff_values(target, new_values, PLAN_SCHEDULED_FIELDS if target_type == "plan" else SERVICE_SCHEDULED_FIELDS)
    current_catalog = item_price(target, rate)
    new_catalog = _catalog_amount(target, new, rate)

    if target_type == "plan":
        rows = [(cp.agreed_price, cp.price_locked_until) for cp in affected_client_plans(db, target)]
    else:
        rows = [(unit, until) for _, unit, until in _service_rows(db, target)]

    before = after = 0.0
    with_agreed = 0
    for agreed, until in rows:
        if price_lock_active(agreed, until, today):
            amount = effective_price(
                agreed, rate_for(target, rate), "included" if target.price_includes_tax else "excluded"
            )
            with_agreed += 1
            before += amount
            after += amount
        else:
            before += current_catalog
            after += new_catalog
    return {
        "affected": len(rows),
        "with_agreed_price": with_agreed,
        "price_changed": any(k in new for k in PRICE_FIELDS),
        "speed_changed": any(k in new for k in SPEED_FIELDS),
        "current_price": round(current_catalog, 2),
        "new_price": round(new_catalog, 2),
        "monthly_before": round(before, 2),
        "monthly_after": round(after, 2),
        "default_lock_until": default_lock_until(today).isoformat(),
        "pending_scheduled": pending_scheduled(db, target_type, target.id) is not None,
    }


# ---------------------------------------------------------------- precio anterior conservado

def lock_old_prices(
    db: Session, target_type: str, target, old: dict, new: dict, mode: str, lock_until: date | None,
    now: datetime | None = None,
) -> int:
    """Fija el precio anterior como precio pactado a los clientes actuales sin precio pactado vigente.
    next_cycle: hasta el inicio del siguiente periodo de cada cliente; new_clients_only: hasta `lock_until`.
    Devuelve cuántos clientes quedaron con el precio anterior. No hace commit."""
    if not any(k in new for k in PRICE_FIELDS):
        return 0
    cfg = _cfg(db)
    now = now or datetime.now()
    agreed = _price_in_new_mode(target, old, new, cfg.fiscal_tax_rate)

    def until_for(client: Client) -> date:
        if mode == "next_cycle":
            return current_period_bounds(client, cfg, now)[1].date()
        return lock_until

    locked = 0
    if target_type == "plan":
        for cp in affected_client_plans(db, target):
            if price_lock_active(cp.agreed_price, cp.price_locked_until, now):
                continue  # ya tiene un precio pactado propio: no cambia
            cp.agreed_price = agreed
            cp.price_locked_until = lock_datetime(until_for(cp.client))
            locked += 1
        return locked

    t = client_custom_services_association
    for client_id, unit, until in _service_rows(db, target):
        if price_lock_active(unit, until, now):
            continue
        client = db.get(Client, client_id)
        db.execute(
            update(t).where(t.c.client_id == client_id, t.c.custom_service_id == target.id)
            .values(unit_price=agreed, price_locked_until=lock_datetime(until_for(client)))
        )
        locked += 1
    return locked


# ---------------------------------------------------------------- registro y aplicación

def apply_catalog(target, values: dict) -> None:
    for key, value in values.items():
        setattr(target, key, value)
    if isinstance(target, Plan):
        if "speed_down_kbps" in values:
            target.speed_down_mbps = int(values["speed_down_kbps"]) // 1000
        if "speed_up_kbps" in values:
            target.speed_up_mbps = int(values["speed_up_kbps"]) // 1000


def needs_router_sync(change: PlanChange) -> bool:
    return change.target_type == "plan" and bool(NETWORK_FIELDS.intersection(change.new_values or {}))


def new_change(
    target_type: str, target, *, old: dict, new: dict, mode: str, status: str, affected: int,
    user=None, effective_at: date | None = None, lock_until: date | None = None, locked: int = 0,
) -> PlanChange:
    return PlanChange(
        id=uuid.uuid4(),
        target_type=target_type,
        plan_id=target.id if target_type == "plan" else None,
        custom_service_id=target.id if target_type == "service" else None,
        old_values=old, new_values=new, apply_mode=mode, status=status,
        effective_at=effective_at, price_locked_until=lock_until,
        affected_count=affected, locked_count=locked, errors=[],
        created_by_id=getattr(user, "id", None), created_by_name=getattr(user, "name", None),
        applied_at=datetime.now(timezone.utc) if status == "applied" else None,
    )


def _enqueue(change_id: uuid.UUID) -> None:
    from app.workers.plan_changes import run_plan_change

    run_plan_change.apply_async(args=[str(change_id)])


def dispatch(db: Session, change: PlanChange) -> None:
    """Lanza la sincronización con MikroTik en segundo plano; si Celery no está disponible, la hace aquí."""
    try:
        _enqueue(change.id)
    except Exception:
        logger.warning("No se pudo encolar el cambio de plan %s; se aplica en línea.", change.id, exc_info=True)
        run_change(db, change.id)


def run_change(db: Session, change_id) -> PlanChange | None:
    """Aplica un cambio: si está programado, primero actualiza el catálogo; luego sincroniza MikroTik si el
    cambio toca la red. Los errores por cliente quedan en `errors` sin detener al resto."""
    from app.services.audit_service import AuditAction, audit_detail, log_event

    change = db.get(PlanChange, change_id)
    if change is None or change.status in ("cancelled", "applied"):
        return change
    target = change.plan if change.target_type == "plan" else change.custom_service
    if target is None:
        change.status = "failed"
        change.errors = ["El plan o servicio ya no existe."]
        db.commit()
        return change

    was_scheduled = change.status == "scheduled"
    old_name = (change.old_values or {}).get("name") or getattr(target, "name", None)
    if was_scheduled:
        change.old_values = {key: _num(getattr(target, key, None)) for key in change.new_values}
        change.affected_count = affected_count(db, change.target_type, target)
        apply_catalog(target, change.new_values)
    change.status = "applying"
    db.commit()

    try:
        if needs_router_sync(change):
            result = sync_plan_to_routers(db, target, old_name=old_name)
            change.synced_count = result.static_synced + result.pppoe_secrets_synced + result.pppoe_routers_synced
            change.errors = list(result.errors)[:200]
        change.status = "applied"
    except Exception as exc:  # pragma: no cover - defensivo: el sync ya aísla errores por cliente
        logger.exception("Fallo al aplicar el cambio de plan %s", change.id)
        db.rollback()
        change = db.get(PlanChange, change_id)
        change.status = "failed"
        change.errors = [str(exc)]
    change.applied_at = datetime.now(timezone.utc)
    db.commit()

    if was_scheduled:
        action = AuditAction.UPDATE_PLAN if change.target_type == "plan" else AuditAction.UPDATE_CUSTOM_SERVICE
        log_event(
            db, action,
            entity_type="Plan" if change.target_type == "plan" else "CustomService",
            entity_id=target.id, entity_name=target.name,
            detail=audit_detail(
                "Cambio programado aplicado", source="apply_scheduled_plan_changes",
                old=change.old_values, new=change.new_values, status=change.status,
            ),
        )
    return change


def apply_due_changes(db: Session, today: date | None = None) -> int:
    """Aplica los cambios programados cuya fecha ya llegó. Devuelve cuántos se aplicaron."""
    today = today or date.today()
    due = (
        db.query(PlanChange.id)
        .filter(PlanChange.status == "scheduled", PlanChange.effective_at <= today)
        .order_by(PlanChange.effective_at.asc())
        .all()
    )
    applied = 0
    for (change_id,) in due:
        change = run_change(db, change_id)
        if change is not None and change.status == "applied":
            applied += 1
    return applied


# ---------------------------------------------------------------- edición desde la API

def validate_dates(mode: str, effective_at: date | None, lock_until: date | None) -> tuple[date | None, date | None]:
    today = date.today()
    if mode == "scheduled":
        if effective_at is None:
            raise PlanChangeError(422, "Indica la fecha en que se aplica el cambio.")
        if effective_at <= today:
            raise PlanChangeError(422, "La fecha del cambio programado debe ser posterior a hoy.")
        return effective_at, None
    if mode == "new_clients_only":
        lock_until = lock_until or default_lock_until(today)
        if lock_until <= today:
            raise PlanChangeError(422, "La fecha hasta la que se conserva el precio debe ser posterior a hoy.")
        return None, lock_until
    return None, None


def plan_change_for_update(
    db: Session, target_type: str, target, update_data: dict, *, mode: str | None,
    effective_at: date | None, lock_until: date | None, user,
) -> tuple[dict, PlanChange | None, PlanChange | None]:
    """Prepara la edición de un plan o servicio según el modo de aplicación (sin commit).

    Devuelve (campos que se aplican ya al catálogo, cambio programado, cambio aplicado ahora). Con el modo
    scheduled, los campos de precio y velocidad salen de `update_data` y quedan en el cambio programado.
    Sin modo, el cambio es inmediato (comportamiento anterior de la API)."""
    mode = mode or "immediate"
    fields = PLAN_SCHEDULED_FIELDS if target_type == "plan" else SERVICE_SCHEDULED_FIELDS
    old_sched, new_sched = diff_values(target, update_data, fields)
    if new_sched and pending_scheduled(db, target_type, target.id) is not None:
        raise PlanChangeError(
            409, "Ya hay un cambio de precio o velocidad programado. Cancélalo antes de hacer otro."
        )
    effective_at, lock_until = validate_dates(mode, effective_at, lock_until) if new_sched else (None, None)
    affected = affected_count(db, target_type, target)

    scheduled = None
    if mode == "scheduled" and new_sched:
        for key in new_sched:
            update_data.pop(key, None)
        scheduled = new_change(
            target_type, target, old=old_sched, new=new_sched, mode="scheduled", status="scheduled",
            affected=affected, user=user, effective_at=effective_at,
        )
        old_sched, new_sched = {}, {}

    locked = 0
    if mode in ("next_cycle", "new_clients_only") and affected:
        locked = lock_old_prices(db, target_type, target, old_sched, new_sched, mode, lock_until)

    network_fields = NETWORK_FIELDS if target_type == "plan" else frozenset()
    old_now, new_now = diff_values(target, update_data, network_fields - set(new_sched))
    old_now.update(old_sched)
    new_now.update(new_sched)
    applied_now = None
    if new_now and affected:
        applied_now = new_change(
            target_type, target, old=old_now, new=new_now,
            mode=mode if mode != "scheduled" else "immediate",
            status="applied", affected=affected, user=user, lock_until=lock_until, locked=locked,
        )
        if needs_router_sync(applied_now):
            applied_now.status = "applying"
            applied_now.applied_at = None
    return update_data, scheduled, applied_now
