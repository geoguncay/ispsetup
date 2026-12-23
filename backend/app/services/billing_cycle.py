"""
Cálculo de ciclos de facturación: día de generación, vencimiento y prorrateo
por cambio de plan a mitad de periodo.

`billing_day_for` y `resolve_due_date` vivían originalmente en
`app.workers.billing`; se movieron aquí para poder reutilizarlas también
desde `app.api.clients` (cambio de plan inmediato) sin acoplar la API al
paquete de tareas Celery.
"""
import calendar
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta

from sqlalchemy import select, update
from sqlalchemy.orm import object_session

from app.models.client import Client, client_custom_services_association
from app.models.invoice import Invoice, periodic_clause
from app.models.plan import Plan
from app.models.system_settings import SystemSettings
from app.services.billing_ledger import make_item, money, on_invoice_created, split_tax


def effective_price(price: float, tax_rate: float, price_mode: str) -> float:
    """
    Monto que corresponde cobrar por un precio según su modo (ver `item_price`):
    - "included" (default): `price` ya incluye el impuesto, se cobra tal cual.
    - "excluded": `price` es la base sin impuesto; se le suma la tasa fiscal
      global (Ajustes > Fiscal) para obtener el monto final a cobrar.
    """
    if price_mode == "excluded":
        return round(float(price) * (1 + float(tax_rate) / 100), 2)
    return float(price)


def rate_for(item, default_rate: float) -> float:
    """Tasa de impuesto de un plan o servicio: la propia (`tax_rate`) o, si no tiene, la global."""
    own = getattr(item, "tax_rate", None)
    return float(own) if own is not None else float(default_rate or 0)


def item_price(item, tax_rate: float) -> float:
    """
    Monto a cobrar por un plan o servicio personalizado según su propio modo de precio
    (`price_includes_tax`): True, el precio ya incluye el impuesto; False, es la base y se
    le suma la tasa. `tax_rate` es la tasa global (Ajustes > Fiscal); si el ítem tiene tasa
    propia (`tax_rate`), se usa esa.
    """
    mode = "included" if getattr(item, "price_includes_tax", True) else "excluded"
    return effective_price(item.price, rate_for(item, tax_rate), mode)


def _as_date(value) -> date | None:
    if value is None:
        return None
    return value.date() if isinstance(value, datetime) else value


def price_lock_active(agreed, locked_until, on) -> bool:
    """True si el precio pactado `agreed` sigue vigente en `on` (fecha o datetime): hasta el día anterior a
    `locked_until`. Sin fecha de fin, rige siempre."""
    if agreed is None:
        return False
    until = _as_date(locked_until)
    return until is None or _as_date(on) < until


def _item_amount(item, price, tax_rate: float) -> float:
    mode = "included" if getattr(item, "price_includes_tax", True) else "excluded"
    return effective_price(price, rate_for(item, tax_rate), mode)


def client_plan_row(client: Client, plan: Plan):
    """El ClientPlan vigente (activo o suspendido) del cliente con ese plan, o None."""
    for cp in getattr(client, "client_plans", None) or []:
        if cp.plan_id == plan.id and cp.estado in ("activo", "suspendido"):
            return cp
    return None


def client_plan_amount(client: Client, plan: Plan, tax_rate: float, on) -> float:
    """Monto del plan para el cliente en `on`: el precio pactado si sigue vigente, si no el del catálogo."""
    cp = client_plan_row(client, plan)
    if cp is not None and price_lock_active(cp.agreed_price, cp.price_locked_until, on):
        return _item_amount(plan, cp.agreed_price, tax_rate)
    return item_price(plan, tax_rate)


def client_service_terms(client: Client) -> dict:
    """{custom_service_id: (unit_price, price_locked_until)} de los servicios pactados del cliente."""
    session = object_session(client)
    if session is None or client.id is None:
        return {}
    t = client_custom_services_association
    rows = session.execute(
        select(t.c.custom_service_id, t.c.unit_price, t.c.price_locked_until).where(t.c.client_id == client.id)
    ).all()
    return {sid: (unit, until) for sid, unit, until in rows}


def client_service_amount(cs, terms: dict, tax_rate: float, on) -> float:
    unit, until = terms.get(cs.id, (None, None))
    if price_lock_active(unit, until, on):
        return _item_amount(cs, unit, tax_rate)
    return item_price(cs, tax_rate)


def expire_price_locks(db, client: Client, plan: Plan, on) -> None:
    """Borra los precios pactados cuya fecha de fin ya llegó en `on` (decisión 10 del plan de servicios):
    desde ahora el cliente paga el precio del catálogo."""
    cp = client_plan_row(client, plan)
    if cp is not None and cp.price_locked_until is not None and not price_lock_active(
        cp.agreed_price, cp.price_locked_until, on
    ):
        cp.agreed_price = None
        cp.price_locked_until = None
    t = client_custom_services_association
    rows = db.execute(
        select(t.c.custom_service_id, t.c.price_locked_until).where(
            t.c.client_id == client.id, t.c.price_locked_until.is_not(None)
        )
    ).all()
    expired = [sid for sid, until in rows if _as_date(until) <= _as_date(on)]
    if expired:
        db.execute(
            update(t).where(t.c.client_id == client.id, t.c.custom_service_id.in_(expired))
            .values(unit_price=None, price_locked_until=None)
        )


def billing_day_for(client: Client, cfg: SystemSettings) -> int:
    """
    Día del mes en que corresponde generar la factura del cliente, según
    la configuración de Ajustes: "fixed_day" (billing_default_payment_day, igual
    para todos), "cutoff_date" (día de corte propio del cliente, billing_period_start_day)
    o "billing_start" (día del mes en que inició la facturación del cliente,
    usando su fecha de alta si no tiene billing_start definido).
    """
    if cfg.billing_generation_mode == "cutoff_date":
        return client.billing_period_start_day or 1
    if cfg.billing_generation_mode == "billing_start":
        start_date = client.billing_start or client.created_at
        return start_date.day if start_date else 1
    return cfg.billing_default_payment_day or 1


def resolve_due_date(issue_date: datetime, client: Client, cfg: SystemSettings) -> datetime:
    """
    Calcula la fecha de vencimiento de una factura según la configuración de Ajustes:
    - modo "fixed_term": issue_date + billing_default_grace_days días.
    - modo "cutoff_date": coincide con el día de corte del cliente (billing_period_start_day),
      usando el próximo día de corte a partir de la emisión.
    - hora "start_of_day"/"end_of_day": fija la hora del resultado a 00:00:00 o 23:59:59.
    """
    if cfg.billing_due_mode == "cutoff_date":
        cutoff_day = client.billing_period_start_day or issue_date.day
        last_day = calendar.monthrange(issue_date.year, issue_date.month)[1]
        due_date = issue_date.replace(day=min(cutoff_day, last_day))
        if due_date.date() < issue_date.date():
            next_month = issue_date.month % 12 + 1
            next_year = issue_date.year + (1 if issue_date.month == 12 else 0)
            last_day_next = calendar.monthrange(next_year, next_month)[1]
            due_date = issue_date.replace(
                year=next_year, month=next_month, day=min(cutoff_day, last_day_next)
            )
    else:
        grace_days = cfg.billing_default_grace_days if cfg.billing_default_grace_days is not None else 10
        due_date = issue_date + timedelta(days=grace_days)

    # Resguardo: el vencimiento nunca puede quedar antes que la emisión, sin importar
    # la configuración (p. ej. un cutoff_day mal calculado o días de gracia en 0 con
    # un issue_date ya avanzado en el día).
    if due_date.date() < issue_date.date():
        due_date = issue_date

    if cfg.billing_due_time == "start_of_day":
        return due_date.replace(hour=0, minute=0, second=0, microsecond=0)
    return due_date.replace(hour=23, minute=59, second=59, microsecond=0)


def current_period_bounds(client: Client, cfg: SystemSettings, now: datetime) -> tuple[datetime, datetime]:
    """
    Calcula el inicio y fin del periodo de facturación mensual vigente para el
    cliente en el instante `now`, según su día de generación (`billing_day_for`).
    Ambas fechas quedan normalizadas a las 00:00:00 de su día correspondiente.
    """
    target_day = billing_day_for(client, cfg)
    last_day_this_month = calendar.monthrange(now.year, now.month)[1]
    this_month_boundary = now.replace(
        day=min(target_day, last_day_this_month), hour=0, minute=0, second=0, microsecond=0
    )

    if now >= this_month_boundary:
        period_start = this_month_boundary
        next_month = now.month % 12 + 1
        next_year = now.year + (1 if now.month == 12 else 0)
        last_day_next = calendar.monthrange(next_year, next_month)[1]
        period_end = this_month_boundary.replace(
            year=next_year, month=next_month, day=min(target_day, last_day_next)
        )
    else:
        prev_month = now.month - 1 or 12
        prev_year = now.year - 1 if now.month == 1 else now.year
        last_day_prev = calendar.monthrange(prev_year, prev_month)[1]
        period_start = this_month_boundary.replace(
            year=prev_year, month=prev_month, day=min(target_day, last_day_prev)
        )
        period_end = this_month_boundary

    return period_start, period_end


def compute_plan_change_proration(
    old_plan_price: float, new_plan_price: float, client: Client, cfg: SystemSettings, now: datetime
) -> tuple[float, int, int]:
    """
    Calcula el ajuste neto por cambiar de plan a mitad del periodo de
    facturación mensual vigente: la diferencia de precio entre el plan nuevo
    y el viejo, prorrateada solo por los días que quedan del periodo actual.

    Un resultado positivo es un cargo adicional (upgrade); uno negativo es un
    crédito a favor del cliente (downgrade). Devuelve (monto, días_restantes,
    días_del_periodo).
    """
    period_start, period_end = current_period_bounds(client, cfg, now)
    days_in_period = max((period_end - period_start).days, 1)
    days_used = min(max((now - period_start).days, 0), days_in_period)
    days_remaining = days_in_period - days_used

    price_diff = float(new_plan_price) - float(old_plan_price)
    amount = round(price_diff * days_remaining / days_in_period, 2)
    return amount, days_remaining, days_in_period


def period_bounds_for(target_day: int, year: int, month: int) -> tuple[datetime, datetime]:
    """
    Límites [inicio, fin) del periodo mensual cuyo día de corte es
    `target_day`, para el periodo que arranca en `month`/`year` (ajustado al
    último día del mes si `target_day` no existe en él, ej. 31 en febrero).
    """
    last_day_this = calendar.monthrange(year, month)[1]
    period_start = datetime(year, month, min(target_day, last_day_this))
    next_month = month % 12 + 1
    next_year = year + (1 if month == 12 else 0)
    last_day_next = calendar.monthrange(next_year, next_month)[1]
    period_end = datetime(next_year, next_month, min(target_day, last_day_next))
    return period_start, period_end


def advance_period(period: str) -> str:
    """Periodo "MM/AAAA" inmediatamente siguiente al dado."""
    month, year = int(period[:2]), int(period[3:])
    month += 1
    if month > 12:
        month = 1
        year += 1
    return f"{month:02d}/{year}"


def prorated_first_invoice_amount(base_amount: float, client: Client, cfg: SystemSettings, period: str) -> float:
    """
    Si `period` ("MM/AAAA") es el primer periodo de facturación del cliente
    (el que contiene su fecha de inicio: `billing_start`, o `created_at` si no
    tiene) y ese inicio cae a mitad del periodo, devuelve `base_amount`
    prorrateado por los días que quedan desde el inicio hasta el fin del
    periodo. En cualquier otro caso (periodos posteriores, o el cliente
    empezó justo en el día de corte) devuelve `base_amount` sin cambios.
    """
    start_date = client.billing_start or client.created_at
    if not start_date:
        return base_amount

    month, year = int(period[:2]), int(period[3:])
    target_day = billing_day_for(client, cfg)
    period_start, period_end = period_bounds_for(target_day, year, month)

    start_naive = start_date.replace(tzinfo=None) if start_date.tzinfo else start_date
    if start_naive <= period_start or start_naive >= period_end:
        return base_amount

    days_in_period = max((period_end - period_start).days, 1)
    days_used = (start_naive - period_start).days
    days_remaining = max(days_in_period - days_used, 0)
    return round(base_amount * days_remaining / days_in_period, 2)


def _period_start(client: Client, cfg: SystemSettings, period: str) -> datetime:
    month, year = int(period[:2]), int(period[3:])
    return period_bounds_for(billing_day_for(client, cfg), year, month)[0]


@dataclass
class _Line:
    """Línea de la factura antes de prorratear: `full` es el monto sin descuento y `net` con descuento."""
    description: str
    kind: str
    full: float
    rate: float
    recurring: bool
    to_amount: Callable[[float], float]
    refs: dict
    net: float = 0.0
    labels: list = field(default_factory=list)


def _invoice_lines(client: Client, plan: Plan, cfg: SystemSettings, period: str):
    """
    Líneas de la factura de `period` con los precios pactados vigentes al inicio del periodo y los
    descuentos activos ya restados (sin prorrateo), más los cargos pendientes (reconexión).
    Devuelve (líneas, {descuento: monto}, cargos).
    """
    from app.services import discounts  # evita import circular

    tax_rate = float(cfg.fiscal_tax_rate or 0)
    on = _period_start(client, cfg, period)
    terms = client_service_terms(client)

    def to_amount(item):
        return lambda value: _item_amount(item, value, tax_rate)

    lines = [_Line(
        f"Plan de Internet: {plan.name}", "plan", client_plan_amount(client, plan, tax_rate, on),
        rate_for(plan, tax_rate), True, to_amount(plan), {"plan_id": plan.id},
    )]
    for cs in client.custom_services:
        if cs.recurring:
            lines.append(_Line(
                f"Servicio: {cs.name}", "service", client_service_amount(cs, terms, tax_rate, on),
                rate_for(cs, tax_rate), True, to_amount(cs), {"custom_service_id": cs.id},
            ))
    for cs in client.custom_services:
        if not cs.recurring:
            lines.append(_Line(
                f"Cargo único: {cs.name}", "one_time", client_service_amount(cs, terms, tax_rate, on),
                rate_for(cs, tax_rate), False, to_amount(cs), {"custom_service_id": cs.id},
            ))
    for line in lines:
        line.net = round(float(line.full), 2)
    installations = discounts.pending_installations(client)
    for inst in installations:
        lines.append(installation_line(inst))
    used = discounts.apply_discounts(lines, discounts.discounts_for_period(client, period, on))
    return lines, used, discounts.pending_charges(client), installations


def installation_line(inst) -> "_Line":
    """Línea de la instalación pendiente: precio de lista con la parte no cobrada como descuento (gratis con
    permanencia = 100 %). No se prorratea."""
    mode = "included" if inst.price_includes_tax else "excluded"
    rate = float(inst.tax_rate or 0)
    if inst.mode == "free_commitment":
        months = f", permanencia {inst.commitment_months} meses" if inst.commitment_months else ""
        description, label = f"Instalación: {inst.name} (bonificada{months})", "Instalación bonificada"
    else:
        description, label = f"Instalación: {inst.name}", inst.price_change_reason or "Precio ajustado"
    line = _Line(
        description, "installation", round(float(inst.list_price), 2), rate, False,
        lambda value: effective_price(value, rate, mode), {},
    )
    line.net = round(float(inst.charged_amount), 2)
    if line.full - line.net >= 0.005:
        line.labels.append(label)
    return line


def compute_invoice_amount(client: Client, plan: Plan, cfg: SystemSettings, period: str) -> tuple[float, bool]:
    """
    Monto que corresponde facturar a `client` por `period` ("MM/AAAA"): plan + servicios
    personalizados activos (con precio pactado y descuentos), con impuesto según Ajustes >
    Facturación, más los cargos pendientes (reconexión). Si `period` es su primer periodo y arrancó a
    mitad de mes, prorratea el plan y los servicios recurrentes después del descuento (los servicios NO
    recurrentes —ej. una instalación— y los cargos se cobran completos).

    Devuelve (monto_total, fue_prorrateado).
    """
    lines, _, charges, _ = _invoice_lines(client, plan, cfg, period)
    recurring_full = sum(line.full for line in lines if line.recurring)
    recurring_net = sum(line.net for line in lines if line.recurring)
    one_time = sum(line.net for line in lines if not line.recurring)
    prorated = prorated_first_invoice_amount(recurring_full, client, cfg, period) != recurring_full
    total = round(
        prorated_first_invoice_amount(recurring_net, client, cfg, period) + one_time
        + sum(float(c.amount) for c in charges), 2,
    )
    return total, prorated


def build_invoice_items(client: Client, plan: Plan, cfg: SystemSettings, period: str) -> list:
    """
    Líneas de la factura de `period`: plan, servicios recurrentes (ambos prorrateados si es el primer
    periodo y arrancó a mitad de mes), servicios de pago único y cargos pendientes. Cada descuento va en
    su línea (`discount_amount`, `discount_label`); `unit_price` es el precio antes del descuento. La
    suma coincide exactamente con `compute_invoice_amount` (la diferencia de redondeo del prorrateo se
    absorbe en la línea del plan).
    """
    month, year = int(period[:2]), int(period[3:])
    period_start, period_end = period_bounds_for(billing_day_for(client, cfg), year, month)
    total, prorated = compute_invoice_amount(client, plan, cfg, period)
    lines, _, charges, _ = _invoice_lines(client, plan, cfg, period)

    items = []
    for line in lines:
        if line.recurring:
            amount = prorated_first_invoice_amount(line.net, client, cfg, period)
            gross = prorated_first_invoice_amount(line.full, client, cfg, period)
            item = make_item(
                f"{line.description} (prorrateado)" if prorated else line.description, amount, line.rate,
                kind="proration" if prorated else line.kind, period_start=period_start, period_end=period_end,
                **line.refs,
            )
        else:
            amount, gross = line.net, line.full
            item = make_item(line.description, amount, line.rate, kind=line.kind, **line.refs)
        _set_discount(item, gross, line.labels)
        items.append(item)
    for charge in charges:
        items.append(make_item(charge.description, float(charge.amount), float(charge.tax_rate), kind=charge.kind))

    diff = money(total - sum(float(i.amount) for i in items))
    if abs(diff) >= 0.005:
        first = items[0]
        first.amount = money(float(first.amount) + diff)
        first.unit_price = money(float(first.amount) + float(first.discount_amount or 0))
        first.tax_amount = split_tax(first.amount, float(first.tax_rate))
    for position, item in enumerate(items):
        item.position = position
    return items


def _set_discount(item, gross: float, labels: list) -> None:
    discount = money(float(gross) - float(item.amount))
    item.discount_amount = discount if discount >= 0.005 else 0
    if item.discount_amount:
        item.unit_price = money(gross)
        item.discount_label = ", ".join(labels)[:120] or None


def oldest_unpaid_period(db, client_id, start_date: datetime, now: datetime) -> str:
    """
    Igual que `oldest_pending_period`, pero solo salta los periodos que ya
    tienen una factura PAGADA. Un periodo con factura pendiente o vencida
    cuenta como "todavía vigente" (sigue siendo la factura "actual" a mostrar
    hasta que se registre el pago). Usado por la vista previa de Facturación
    Proyectada en el modal de cliente.

    Si el cliente ya tiene pagado hasta el periodo de `now` inclusive,
    devuelve el periodo siguiente (proyectado): es lo que reemplaza a la
    "Primera factura" en la vista una vez que se paga.
    """
    paid_periods = {
        p for (p,) in db.query(Invoice.period)
        .filter(Invoice.client_id == client_id, Invoice.status == "paid", periodic_clause())
        .all()
    }
    year, month = start_date.year, start_date.month
    while (year, month) <= (now.year, now.month):
        period = f"{month:02d}/{year}"
        if period not in paid_periods:
            return period
        month += 1
        if month > 12:
            month = 1
            year += 1
    return advance_period(now.strftime("%m/%Y"))


def oldest_pending_period(db, client_id, start_date: datetime, now: datetime) -> str:
    """
    Periodo "MM/AAAA" más antiguo, entre el mes de `start_date` y el mes de
    `now` (inclusive), que el cliente todavía no tiene facturado (sin contar
    facturas anuladas). Si ya están todos facturados, devuelve el periodo de
    `now` (el caso normal: solo falta el mes en curso).

    Sirve para que la generación manual ("Generar Factura" en el modal de
    cliente) vaya poniendo al día, uno por click, los periodos atrasados de un
    cliente que empezó a facturarse tarde (ej. se le asignó el plan varios
    meses después de su fecha de alta).
    """
    billed_periods = {
        p for (p,) in db.query(Invoice.period)
        .filter(Invoice.client_id == client_id, Invoice.status != "cancelled", periodic_clause())
        .all()
    }
    year, month = start_date.year, start_date.month
    while (year, month) <= (now.year, now.month):
        period = f"{month:02d}/{year}"
        if period not in billed_periods:
            return period
        month += 1
        if month > 12:
            month = 1
            year += 1
    return now.strftime("%m/%Y")


def generate_invoice_for_client(
    db, client: Client, plan: Plan, cfg: SystemSettings, now: datetime, period: str | None = None,
) -> Invoice:
    """
    Crea (sin hacer commit) la factura de `period` (por defecto, el periodo de
    `now`) para `client` con su plan activo, sumando servicios personalizados
    activos y aplicando el impuesto según Ajustes > Facturación. Los servicios
    personalizados no recurrentes se remueven del cliente al quedar incluidos
    en esta factura.

    `period` solo cambia la etiqueta "MM/AAAA" de la factura (para ponerse al
    día con periodos atrasados) y si corresponde prorratearla (ver
    `compute_invoice_amount`); la emisión y el vencimiento siempre se calculan
    sobre `now`, el momento real en que se genera.

    No valida duplicados ni que el cliente tenga plan activo: eso es
    responsabilidad del llamador (ver `app.workers.billing.generate_monthly_invoices`
    y el endpoint de generación manual en `app.api.clients`).
    """
    from app.services import discounts  # evita import circular

    period = period or now.strftime("%m/%Y")
    issue_date = now
    due_date = resolve_due_date(issue_date, client, cfg)
    discounts.finish_expired(db, client, _period_start(client, cfg, period))

    active_custom_services = list(client.custom_services)
    total_amount, _ = compute_invoice_amount(client, plan, cfg, period)

    new_invoice = Invoice(
        client_id=client.id,
        plan_id=plan.id,
        period=period,
        amount=total_amount,
        issue_date=issue_date,
        due_date=due_date,
        status="pending",
        custom_services=active_custom_services,
        items=build_invoice_items(client, plan, cfg, period),
    )
    db.add(new_invoice)
    # La factura va a la base antes de que los cargos, la instalación y los usos de descuento la apunten
    # (Postgres valida la clave foránea en cada sentencia).
    db.flush()
    _, used, charges, installations = _invoice_lines(client, plan, cfg, period)
    discounts.record_uses(db, new_invoice, period, used)
    discounts.record_charges(new_invoice, charges)
    discounts.record_installations(new_invoice, installations)

    for cs in active_custom_services:
        if not cs.recurring:
            client.custom_services.remove(cs)
    # Los precios pactados que vencen con este periodo ya no aplican en adelante.
    expire_price_locks(db, client, plan, _period_start(client, cfg, period))

    on_invoice_created(db, new_invoice, client)
    return new_invoice
