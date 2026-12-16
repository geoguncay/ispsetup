"""
Descuentos del cliente (por promoción, manuales o de ley) y cargos pendientes (reconexión), desde su perfil.
Aplicar, cancelar y exonerar es solo de administradores (decisión 5) y queda en la auditoría.
"""
import uuid
from datetime import date, datetime, timezone

from fastapi import APIRouter, HTTPException, status

from app.core.deps import AdminOnly, CurrentUser, DBSession
from app.models.client import Client
from app.models.client_discount import ClientCharge, ClientDiscount
from app.models.invoice import Invoice, periodic_clause
from app.models.promotion import Promotion
from app.schemas.client_discount import (
    ClientChargeResponse,
    ClientDiscountCreate,
    ClientDiscountEnd,
    ClientDiscountResponse,
)
from app.schemas.client_contract import ContractResponse
from app.services import discounts
from app.services.contract import contract_for
from app.services.audit_service import AuditAction, audit_detail, log_event
from app.services.billing_cycle import advance_period
from app.services.plan_assignment import current_plan_of

router = APIRouter(prefix="/clients", tags=["client-discounts"])


def _client(db, client_id: uuid.UUID) -> Client:
    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")
    return client


def first_unbilled_period(db, client: Client, now: datetime | None = None) -> str:
    """Primer periodo desde el mes en curso que todavía no tiene factura: ahí empieza el descuento."""
    now = now or datetime.now()
    billed = {
        p for (p,) in db.query(Invoice.period)
        .filter(Invoice.client_id == client.id, Invoice.status != "cancelled", periodic_clause())
        .all()
    }
    period = now.strftime("%m/%Y")
    while period in billed:
        period = advance_period(period)
    return period


@router.get("/{client_id}/discounts", response_model=list[ClientDiscountResponse])
def list_client_discounts(client_id: uuid.UUID, db: DBSession, _: CurrentUser) -> list[ClientDiscount]:
    _client(db, client_id)
    return (
        db.query(ClientDiscount)
        .filter(ClientDiscount.client_id == client_id)
        .order_by((ClientDiscount.status == "active").desc(), ClientDiscount.created_at.desc())
        .all()
    )


@router.post("/{client_id}/discounts", response_model=ClientDiscountResponse, status_code=status.HTTP_201_CREATED)
def add_client_discount(
    client_id: uuid.UUID, payload: ClientDiscountCreate, db: DBSession, current_user: AdminOnly,
) -> ClientDiscount:
    """Aplica una promoción (copia sus condiciones y usa un cupo) o un descuento manual o de ley. Empieza en
    el primer periodo sin facturar, salvo que se indique otro."""
    client = _client(db, client_id)
    start_period = payload.start_period or first_unbilled_period(db, client)
    reason = (payload.reason or "").strip() or None

    try:
        if payload.promotion_id is not None:
            promotion = db.get(Promotion, payload.promotion_id)
            if promotion is None:
                raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Promoción no encontrada")
            terms = discounts.from_promotion(promotion, client, current_plan_of(db, client), date.today())
            promotion.redemptions = (promotion.redemptions or 0) + 1
        else:
            terms = {
                "promotion_id": None, "source": payload.source, "name": payload.name.strip(),
                "discount_type": payload.discount_type,
                "value": None if payload.discount_type == "free_months" else payload.value,
                "applies_to": payload.applies_to, "plan_ids": [], "stackable": payload.stackable,
                "cycles_total": payload.cycles_total,
            }
        discounts.check_stacking(db, client.id, terms["stackable"])
    except discounts.DiscountError as e:
        raise HTTPException(status_code=e.status_code, detail=e.detail)

    discount = ClientDiscount(
        client_id=client.id, start_period=start_period, end_date=payload.end_date, reason=reason,
        created_by_id=current_user.id, created_by_name=current_user.name, **terms,
    )
    db.add(discount)
    db.commit()
    db.refresh(discount)

    log_event(
        db, AuditAction.ADD_CLIENT_DISCOUNT,
        entity_type="Client", entity_id=str(client.id), entity_name=client.full_name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail(
            f"Descuento «{discount.name}»", source=discount.source, discount_type=discount.discount_type,
            value=float(discount.value) if discount.value is not None else None, applies_to=discount.applies_to,
            cycles_total=discount.cycles_total, start_period=discount.start_period, reason=reason,
        ),
    )
    return discount


@router.post("/{client_id}/discounts/{discount_id}/cancel", response_model=ClientDiscountResponse)
def cancel_client_discount(
    client_id: uuid.UUID, discount_id: uuid.UUID, payload: ClientDiscountEnd, db: DBSession, current_user: AdminOnly,
) -> ClientDiscount:
    """Deja de aplicar el descuento desde la próxima factura. Las facturas ya emitidas no cambian."""
    client = _client(db, client_id)
    discount = db.get(ClientDiscount, discount_id)
    if discount is None or discount.client_id != client.id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Descuento no encontrado")
    if discount.status != "active":
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="El descuento ya no está activo.")
    discounts.end_discount(discount, "cancelled", payload.reason.strip())
    db.commit()
    db.refresh(discount)

    log_event(
        db, AuditAction.CANCEL_CLIENT_DISCOUNT,
        entity_type="Client", entity_id=str(client.id), entity_name=client.full_name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail(
            f"Descuento «{discount.name}» cancelado", cycles_applied=discount.cycles_applied, reason=discount.end_reason,
        ),
    )
    return discount


@router.get("/{client_id}/contract", response_model=ContractResponse)
def get_client_contract(client_id: uuid.UUID, db: DBSession, _: CurrentUser) -> dict:
    """Permanencia del cliente (instalación y promociones que la exigen) y cargo si se retira hoy."""
    return contract_for(db, _client(db, client_id)).as_dict(date.today())


@router.get("/{client_id}/charges", response_model=list[ClientChargeResponse])
def list_client_charges(client_id: uuid.UUID, db: DBSession, _: CurrentUser) -> list[ClientCharge]:
    _client(db, client_id)
    return (
        db.query(ClientCharge)
        .filter(ClientCharge.client_id == client_id)
        .order_by(ClientCharge.created_at.desc())
        .limit(50)
        .all()
    )


@router.post("/{client_id}/charges/{charge_id}/waive", response_model=ClientChargeResponse)
def waive_client_charge(
    client_id: uuid.UUID, charge_id: uuid.UUID, payload: ClientDiscountEnd, db: DBSession, current_user: AdminOnly,
) -> ClientCharge:
    """Exonera un cargo que todavía no se facturó (no se cobrará en la próxima factura)."""
    client = _client(db, client_id)
    charge = db.get(ClientCharge, charge_id)
    if charge is None or charge.client_id != client.id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cargo no encontrado")
    if charge.status != "pending":
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Solo se exoneran cargos que aún no se facturaron.")
    charge.status = "waived"
    charge.waive_reason = payload.reason.strip()
    charge.resolved_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(charge)

    log_event(
        db, AuditAction.WAIVE_CLIENT_CHARGE,
        entity_type="Client", entity_id=str(client.id), entity_name=client.full_name,
        user_id=current_user.id, user_name=current_user.name,
        detail=audit_detail(
            f"{charge.description} exonerado", amount=float(charge.amount), reason=charge.waive_reason,
        ),
    )
    return charge
