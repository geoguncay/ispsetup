"""
Alta del cliente con promoción e instalación, y la vista previa de su facturación (Fase 4 de
docs/PLAN_INSTALACION_SERVICIOS.md).

La vista previa usa exactamente el mismo cálculo que la facturación real: crea el cliente en un SAVEPOINT,
genera su primera factura, calcula la siguiente y deshace todo. Así el resumen del alta nunca se aparta de
lo que se va a cobrar.
"""
from __future__ import annotations

import uuid
from datetime import date, datetime

from sqlalchemy.orm import Session

from app.models.client import Client
from app.models.client_discount import ClientDiscount
from app.models.client_installation import ClientInstallation
from app.models.client_plan import ClientPlan
from app.models.custom_service import CustomService
from app.models.installation_type import InstallationType
from app.models.invoice import Invoice
from app.models.plan import Plan
from app.models.promotion import Promotion
from app.models.router import Router
from app.models.system_settings import SystemSettings
from app.schemas.client_contract import BillingPreviewRequest, InstallationInput
from app.services import discounts
from app.services.billing_cycle import (
    _invoice_lines,
    advance_period,
    build_invoice_items,
    compute_invoice_amount,
    current_period_bounds,
    generate_invoice_for_client,
    installation_line,
)
from app.services.billing_ledger import money
from app.services.contract import contract_for
from app.services.installation import InstallationError, build_installation, issue_separate_invoice


class OnboardingError(Exception):
    def __init__(self, status_code: int, detail: str):
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


def first_period(client: Client, cfg: SystemSettings) -> str:
    """Periodo "MM/AAAA" que contiene el inicio de facturación del cliente."""
    start = client.billing_start or client.created_at or datetime.now()
    start = start.replace(tzinfo=None) if start.tzinfo else start
    return current_period_bounds(client, cfg, start)[0].strftime("%m/%Y")


def apply_signup_terms(
    db: Session, client: Client, plan: Plan | None, cfg: SystemSettings, *, promotion_id: uuid.UUID | None,
    installation: InstallationInput | None, user=None, issue_invoice: bool = True,
) -> tuple[ClientDiscount | None, ClientInstallation | None, Invoice | None]:
    """Aplica la promoción y registra la instalación del cliente recién creado (ya con id). No hace commit."""
    discount = inst = separate = None
    if promotion_id is not None:
        promotion = db.get(Promotion, promotion_id)
        if promotion is None:
            raise OnboardingError(404, "Promoción no encontrada")
        try:
            terms = discounts.from_promotion(promotion, client, plan, date.today())
        except discounts.DiscountError as e:
            raise OnboardingError(e.status_code, e.detail) from e
        discount = ClientDiscount(
            client_id=client.id, start_period=first_period(client, cfg),
            created_by_id=getattr(user, "id", None), created_by_name=getattr(user, "name", None), **terms,
        )
        db.add(discount)
        if issue_invoice:
            promotion.redemptions = (promotion.redemptions or 0) + 1

    if installation is not None:
        itype = db.get(InstallationType, installation.installation_type_id)
        if itype is None:
            raise OnboardingError(404, "Tipo de instalación no encontrado")
        try:
            inst = build_installation(
                itype, cfg, charged_amount=installation.charged_amount, charge_mode=installation.charge_mode,
                installed_at=installation.installed_at or _as_date(client.billing_start) or date.today(),
                reason=installation.price_change_reason, notes=installation.notes, user=user,
            )
        except InstallationError as e:
            raise OnboardingError(e.status_code, e.detail) from e
        inst.client_id = client.id
        db.add(inst)
        db.flush()
        if inst.charge_mode == "separate_invoice" and issue_invoice:
            separate = issue_separate_invoice(db, client, inst, cfg)
    return discount, inst, separate


def _as_date(value) -> date | None:
    if value is None:
        return None
    return value.date() if isinstance(value, datetime) else value


def _invoice_dict(period: str, amount: float, items, prorated: bool = False) -> dict:
    return {
        "period": period, "amount": money(amount), "is_prorated": prorated,
        "items": [{
            "description": i.description, "kind": i.kind, "unit_price": money(i.unit_price),
            "amount": money(i.amount), "discount_amount": money(i.discount_amount or 0),
            "discount_label": i.discount_label,
        } for i in items],
    }


def billing_preview(db: Session, payload: BillingPreviewRequest, user=None) -> dict:
    """Primera factura, siguiente y mensualidad de un cliente nuevo con estas condiciones. No guarda nada."""
    plan = db.get(Plan, payload.plan_id)
    if plan is None:
        raise OnboardingError(404, "Plan no encontrado")
    router_id = payload.router_id or db.query(Router.id).order_by(Router.created_at.asc()).limit(1).scalar()
    if router_id is None:
        raise OnboardingError(400, "No hay routers registrados.")
    cfg = db.query(SystemSettings).first() or SystemSettings()
    now = datetime.now()

    savepoint = db.begin_nested()
    try:
        client = Client(
            full_name="Vista previa", cedula=f"preview-{uuid.uuid4().hex[:12]}", phone="-", address="Vista previa",
            router_id=router_id, access_method="static", active=True,
            billing_start=payload.billing_start or now, billing_period_start_day=payload.billing_period_start_day,
            use_auto_credit=False,
        )
        if payload.custom_service_ids:
            client.custom_services = db.query(CustomService).filter(CustomService.id.in_(payload.custom_service_ids)).all()
        db.add(client)
        db.flush()
        db.add(ClientPlan(cliente_id=client.id, plan_id=plan.id, fecha_inicio=now, estado="activo"))
        discount, inst, _ = apply_signup_terms(
            db, client, plan, cfg, promotion_id=payload.promotion_id, installation=payload.installation,
            user=user, issue_invoice=False,
        )
        db.flush()

        separate = None
        if inst is not None and inst.charge_mode == "separate_invoice":
            line = installation_line(inst)
            separate = {
                "period": now.strftime("%m/%Y"), "amount": money(line.net), "is_prorated": False,
                "items": [{
                    "description": line.description, "kind": "installation", "unit_price": money(line.full),
                    "amount": money(line.net), "discount_amount": money(line.full - line.net),
                    "discount_label": ", ".join(line.labels) or None,
                }],
            }
            inst.status = "charged"
            db.flush()

        first = first_period(client, cfg)
        second = advance_period(first)
        lines, _, _, _ = _invoice_lines(client, plan, cfg, second)
        monthly_regular = sum(line.full for line in lines if line.recurring)
        monthly_discounted = sum(line.net for line in lines if line.recurring)

        amount, prorated = compute_invoice_amount(client, plan, cfg, first)
        first_invoice = _invoice_dict(first, amount, build_invoice_items(client, plan, cfg, first), prorated)
        issue = datetime(int(first[3:]), int(first[:2]), 1)
        generate_invoice_for_client(db, client, plan, cfg, max(issue, now), period=first)
        db.flush()
        next_amount, _ = compute_invoice_amount(client, plan, cfg, second)
        next_invoice = _invoice_dict(second, next_amount, build_invoice_items(client, plan, cfg, second))
        contract = contract_for(db, client)
    finally:
        savepoint.rollback()

    return {
        "plan_name": plan.name,
        "monthly_regular": money(monthly_regular), "monthly_with_discounts": money(monthly_discounted),
        "discount": None if discount is None else {
            "name": discount.name, "discount_type": discount.discount_type,
            "value": float(discount.value) if discount.value is not None else None,
            "applies_to": discount.applies_to, "cycles_total": discount.cycles_total,
            "commitment_months": discount.commitment_months,
        },
        "installation": None if inst is None else {
            "name": inst.name, "mode": inst.mode, "list_price": float(inst.list_price),
            "charged_amount": float(inst.charged_amount), "charge_mode": inst.charge_mode,
            "commitment_months": inst.commitment_months,
        },
        "commitment_end": contract.end,
        "commitment_months": max((b.months for b in contract.benefits), default=None),
        "first_invoice": first_invoice, "separate_invoice": separate, "next_invoice": next_invoice,
    }
