"""
Contrato del cliente desde su perfil (Fase 5 de docs/PLAN_INSTALACION_SERVICIOS.md): permanencia y cargo si
se retira hoy, la instalación pactada y el precio especial del plan.

Agregar, cambiar o anular una instalación y fijar un precio especial es solo de administradores
(decisión 5) y queda en la auditoría.
"""
import uuid
from datetime import date

from fastapi import APIRouter, HTTPException, status

from app.core.deps import AdminOnly, CurrentUser, DBSession
from app.models.client import Client
from app.models.client_installation import ClientInstallation
from app.models.installation_type import InstallationType
from app.models.system_settings import SystemSettings
from app.schemas.client_contract import (
    AgreedPriceInput,
    ClientInstallationResponse,
    ContractResponse,
    InstallationInput,
    InstallationUpdate,
    ReasonInput,
)
from app.services.audit_service import AuditAction, audit_detail, log_event
from app.services.billing_cycle import _as_date, client_plan_amount, client_plan_row
from app.services.contract import contract_for
from app.services.installation import (
    InstallationError,
    build_installation,
    issue_separate_invoice,
    set_charged_amount,
)
from app.services.plan_assignment import current_plan_of
from app.services.plan_changes import lock_datetime

router = APIRouter(prefix="/clients", tags=["client-contract"])


def _client(db, client_id: uuid.UUID) -> Client:
    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")
    return client


def _cfg(db) -> SystemSettings:
    return db.query(SystemSettings).first() or SystemSettings()


def _installations(db, client_id: uuid.UUID) -> list[ClientInstallation]:
    return (
        db.query(ClientInstallation)
        .filter(ClientInstallation.client_id == client_id)
        .order_by(ClientInstallation.installed_at.desc(), ClientInstallation.created_at.desc())
        .all()
    )


def _installation(db, client: Client, installation_id: uuid.UUID) -> ClientInstallation:
    inst = db.get(ClientInstallation, installation_id)
    if inst is None or inst.client_id != client.id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Instalación no encontrada")
    return inst


def _audit(db, action: AuditAction, client: Client, user, detail: str) -> None:
    log_event(
        db, action, entity_type="Client", entity_id=str(client.id), entity_name=client.full_name,
        user_id=user.id, user_name=user.name, detail=detail,
    )


@router.get("/{client_id}/contract", response_model=ContractResponse)
def get_client_contract(client_id: uuid.UUID, db: DBSession, _: CurrentUser) -> dict:
    """Permanencia (instalación y promociones que la exigen), cargo si se retira hoy, plan con su precio
    especial e instalaciones."""
    client = _client(db, client_id)
    today = date.today()
    data = contract_for(db, client).as_dict(today)
    plan = current_plan_of(db, client)
    if plan is not None:
        cp = client_plan_row(client, plan)
        data["plan"] = {
            "plan_id": plan.id, "name": plan.name, "catalog_price": float(plan.price),
            "price_includes_tax": plan.price_includes_tax,
            "agreed_price": float(cp.agreed_price) if cp and cp.agreed_price is not None else None,
            "price_locked_until": _as_date(cp.price_locked_until) if cp else None,
            "monthly_amount": client_plan_amount(client, plan, float(_cfg(db).fiscal_tax_rate or 0), today),
        }
    data["installations"] = _installations(db, client.id)
    return data


# ── Instalación ───────────────────────────────────────────────────────────────

@router.get("/{client_id}/installations", response_model=list[ClientInstallationResponse])
def list_client_installations(client_id: uuid.UUID, db: DBSession, _: CurrentUser) -> list[ClientInstallation]:
    _client(db, client_id)
    return _installations(db, client_id)


@router.post(
    "/{client_id}/installations", response_model=ClientInstallationResponse, status_code=status.HTTP_201_CREATED,
)
def add_client_installation(
    client_id: uuid.UUID, payload: InstallationInput, db: DBSession, current_user: AdminOnly,
) -> ClientInstallation:
    """Registra una instalación a un cliente que ya existe (reinstalación, mudanza o una que faltó en el alta).
    Entra en la próxima factura mensual o, con «factura aparte», se factura ahora."""
    client = _client(db, client_id)
    itype = db.get(InstallationType, payload.installation_type_id)
    if itype is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Tipo de instalación no encontrado")
    cfg = _cfg(db)
    try:
        inst = build_installation(
            itype, cfg, charged_amount=payload.charged_amount, charge_mode=payload.charge_mode,
            installed_at=payload.installed_at, reason=payload.price_change_reason, notes=payload.notes,
            user=current_user,
        )
    except InstallationError as e:
        raise HTTPException(status_code=e.status_code, detail=e.detail) from e
    inst.client_id = client.id
    db.add(inst)
    db.flush()
    invoice = issue_separate_invoice(db, client, inst, cfg) if inst.charge_mode == "separate_invoice" else None
    db.commit()
    db.refresh(inst)

    _audit(db, AuditAction.ADD_CLIENT_INSTALLATION, client, current_user, audit_detail(
        f"Instalación «{inst.name}»", mode=inst.mode, list_price=float(inst.list_price),
        charged_amount=float(inst.charged_amount), charge_mode=inst.charge_mode,
        installed_at=inst.installed_at.isoformat(), commitment_months=inst.commitment_months,
        reason=inst.price_change_reason, invoice=str(invoice.id) if invoice else None,
    ))
    return inst


@router.patch("/{client_id}/installations/{installation_id}", response_model=ClientInstallationResponse)
def update_client_installation(
    client_id: uuid.UUID, installation_id: uuid.UUID, payload: InstallationUpdate, db: DBSession,
    current_user: AdminOnly,
) -> ClientInstallation:
    """Monto y forma de cobro, solo mientras no se facture. La fecha de instalación mueve la permanencia: se
    puede corregir siempre, con motivo."""
    client = _client(db, client_id)
    inst = _installation(db, client, installation_id)
    if inst.status in ("waived", "terminated_early"):
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="La instalación ya no está vigente.")
    fields = payload.model_dump(exclude_unset=True)
    changes: dict = {}

    if "installed_at" in fields and payload.installed_at and payload.installed_at != inst.installed_at:
        if not (payload.reason or "").strip():
            raise HTTPException(status_code=400, detail="Indica el motivo para cambiar la fecha de instalación.")
        if payload.installed_at > date.today():
            raise HTTPException(status_code=400, detail="La fecha de instalación no puede ser futura.")
        changes["installed_at"] = f"{inst.installed_at.isoformat()} → {payload.installed_at.isoformat()}"
        inst.installed_at = payload.installed_at

    try:
        if "charged_amount" in fields and payload.charged_amount is not None:
            before = float(inst.charged_amount)
            set_charged_amount(inst, payload.charged_amount, payload.price_change_reason)
            if abs(before - float(inst.charged_amount)) >= 0.005:
                changes["charged_amount"] = f"{before:.2f} → {float(inst.charged_amount):.2f}"
        if payload.charge_mode and payload.charge_mode != inst.charge_mode:
            if inst.status != "pending":
                raise InstallationError(409, "La instalación ya se facturó: su forma de cobro no se puede cambiar.")
            if inst.mode == "free_commitment":
                raise InstallationError(400, "La instalación gratis va siempre en la primera factura.")
            changes["charge_mode"] = f"{inst.charge_mode} → {payload.charge_mode}"
            inst.charge_mode = payload.charge_mode
    except InstallationError as e:
        db.rollback()
        raise HTTPException(status_code=e.status_code, detail=e.detail) from e

    if "notes" in fields:
        inst.notes = (payload.notes or "").strip() or None

    invoice = None
    if "charge_mode" in changes and inst.charge_mode == "separate_invoice":
        invoice = issue_separate_invoice(db, client, inst, _cfg(db))
        changes["invoice"] = str(invoice.id)
    db.commit()
    db.refresh(inst)

    if changes:
        _audit(db, AuditAction.UPDATE_CLIENT_INSTALLATION, client, current_user, audit_detail(
            f"Instalación «{inst.name}» modificada", **changes,
            reason=(payload.reason or payload.price_change_reason or "").strip() or None,
        ))
    return inst


@router.post("/{client_id}/installations/{installation_id}/waive", response_model=ClientInstallationResponse)
def waive_client_installation(
    client_id: uuid.UUID, installation_id: uuid.UUID, payload: ReasonInput, db: DBSession, current_user: AdminOnly,
) -> ClientInstallation:
    """Anula una instalación que todavía no se facturó: no se cobra y deja de contar para la permanencia."""
    client = _client(db, client_id)
    inst = _installation(db, client, installation_id)
    if inst.status != "pending":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Solo se anulan instalaciones que aún no se facturaron. Anula primero su factura.",
        )
    inst.status = "waived"
    inst.waived_reason = payload.reason.strip()
    db.commit()
    db.refresh(inst)
    _audit(db, AuditAction.WAIVE_CLIENT_INSTALLATION, client, current_user, audit_detail(
        f"Instalación «{inst.name}» anulada", charged_amount=float(inst.charged_amount), reason=inst.waived_reason,
    ))
    return inst


# ── Precio especial del plan ──────────────────────────────────────────────────

def _active_client_plan(db, client: Client):
    plan = current_plan_of(db, client)
    cp = client_plan_row(client, plan) if plan is not None else None
    if cp is None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="El cliente no tiene un plan activo.")
    return plan, cp


@router.put("/{client_id}/agreed-price", response_model=ContractResponse)
def set_agreed_price(
    client_id: uuid.UUID, payload: AgreedPriceInput, db: DBSession, current_user: AdminOnly,
) -> dict:
    """Precio especial del plan para este cliente hasta `until` (decisión 10: siempre con fecha de fin). Rige
    desde la próxima factura; al llegar la fecha vuelve al precio del catálogo."""
    client = _client(db, client_id)
    plan, cp = _active_client_plan(db, client)
    if payload.until <= date.today():
        raise HTTPException(status_code=400, detail="La fecha de fin del precio especial debe ser futura.")
    before = (float(cp.agreed_price) if cp.agreed_price is not None else None, _as_date(cp.price_locked_until))
    cp.agreed_price = round(payload.agreed_price, 2)
    cp.price_locked_until = lock_datetime(payload.until)
    db.commit()
    _audit(db, AuditAction.SET_AGREED_PRICE, client, current_user, audit_detail(
        f"Precio especial de «{plan.name}»", catalog_price=float(plan.price), agreed_price=float(cp.agreed_price),
        until=payload.until.isoformat(),
        previous=f"{before[0]:.2f} hasta {before[1]}" if before[0] is not None else None,
        reason=payload.reason.strip(),
    ))
    return get_client_contract(client_id, db, current_user)


@router.post("/{client_id}/agreed-price/clear", response_model=ContractResponse)
def clear_agreed_price(client_id: uuid.UUID, payload: ReasonInput, db: DBSession, current_user: AdminOnly) -> dict:
    """Quita el precio especial: desde la próxima factura se cobra el precio del catálogo."""
    client = _client(db, client_id)
    plan, cp = _active_client_plan(db, client)
    if cp.agreed_price is None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="El cliente no tiene precio especial.")
    previous = float(cp.agreed_price)
    cp.agreed_price = None
    cp.price_locked_until = None
    db.commit()
    _audit(db, AuditAction.CLEAR_AGREED_PRICE, client, current_user, audit_detail(
        f"Precio especial de «{plan.name}» quitado", previous=previous, reason=payload.reason.strip(),
    ))
    return get_client_contract(client_id, db, current_user)
