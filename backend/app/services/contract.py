"""
Permanencia y cargo por cancelación anticipada (5.3 y 4.4 de docs/PLAN_INSTALACION_SERVICIOS.md).

La permanencia nace de la instalación (gratis con permanencia, o pagada con permanencia opcional) y de las
promociones que la exigen. Cuenta desde la fecha de instalación (decisión 4); una promoción sin instalación
cuenta desde el inicio de facturación del cliente. Si hay varias, gana la que termina más tarde.

El cargo por cancelación suma lo que falta recuperar de cada beneficio con permanencia que sigue vigente:
- `prorated` (predeterminado): beneficio recibido × meses que faltan / meses de permanencia.
- `fixed`: el valor configurado.
- `remaining_months`: valor × meses que faltan.
Las promociones siempre usan `prorated` sobre el descuento ya recibido. Los meses que faltan se cuentan
enteros, redondeando hacia arriba. Fuera de la permanencia el cargo es 0.
"""
from __future__ import annotations

import calendar
import math
from dataclasses import dataclass, field
from datetime import date, datetime

from sqlalchemy import func
from sqlalchemy.orm import Session

from app.models.client import Client
from app.models.client_discount import ClientDiscount, ClientDiscountUse
from app.models.client_installation import ClientInstallation
from app.services.billing_ledger import money


def add_months(start: date, months: int) -> date:
    month = start.month - 1 + months
    year = start.year + month // 12
    month = month % 12 + 1
    return date(year, month, min(start.day, calendar.monthrange(year, month)[1]))


def months_remaining(at: date, end: date) -> int:
    """Meses enteros que faltan desde `at` hasta `end`, redondeando hacia arriba (0 si ya terminó)."""
    if at >= end:
        return 0
    months = (end.year - at.year) * 12 + (end.month - at.month)
    if add_months(at, months) < end:
        months += 1
    while months > 0 and add_months(at, months - 1) >= end:
        months -= 1
    return max(months, 0)


def _as_date(value) -> date | None:
    if value is None:
        return None
    return value.date() if isinstance(value, datetime) else value


@dataclass
class Benefit:
    """Un beneficio con permanencia: instalación o promoción."""
    kind: str  # "installation" | "promotion"
    name: str
    start: date
    months: int
    received: float
    mode: str = "prorated"
    value: float | None = None

    @property
    def end(self) -> date:
        return add_months(self.start, self.months)

    def fee(self, at: date) -> float:
        # Antes de que empiece (instalación con fecha futura de facturación) no pasa de la permanencia completa.
        remaining = min(months_remaining(at, self.end), self.months)
        if remaining <= 0:
            return 0.0
        if self.mode == "fixed":
            return money(self.value)
        if self.mode == "remaining_months":
            return money(float(self.value or 0) * remaining)
        return money(self.received * remaining / self.months)


@dataclass
class Contract:
    benefits: list[Benefit] = field(default_factory=list)

    @property
    def end(self) -> date | None:
        return max((b.end for b in self.benefits), default=None)

    @property
    def start(self) -> date | None:
        return min((b.start for b in self.benefits), default=None)

    def in_commitment(self, at: date) -> bool:
        return self.end is not None and at < self.end

    def early_termination_fee(self, at: date) -> float:
        return money(sum(b.fee(at) for b in self.benefits))

    def as_dict(self, at: date) -> dict:
        end = self.end
        # La permanencia que termina más tarde marca el avance: «mes 4 de 12».
        longest = max(self.benefits, key=lambda b: b.end, default=None)
        remaining = months_remaining(at, end) if end else 0
        return {
            "start": self.start, "end": end, "in_commitment": self.in_commitment(at),
            "months_remaining": remaining,
            "commitment_months": longest.months if longest else None,
            "current_month": (
                min(longest.months, max(1, longest.months - remaining + 1))
                if longest and self.in_commitment(at) and at >= longest.start else None
            ),
            "early_termination_fee": self.early_termination_fee(at),
            "benefits": [
                {"kind": b.kind, "name": b.name, "start": b.start, "end": b.end, "months": b.months,
                 "received": money(b.received), "mode": b.mode, "fee_today": b.fee(at)}
                for b in self.benefits
            ],
        }


def installation_benefit(inst: ClientInstallation) -> Benefit | None:
    if not inst.commitment_months or inst.status in ("waived", "terminated_early"):
        return None
    return Benefit(
        kind="installation", name=inst.name, start=inst.installed_at, months=inst.commitment_months,
        received=float(inst.discount_amount or 0), mode=inst.early_termination_mode or "prorated",
        value=float(inst.early_termination_value) if inst.early_termination_value is not None else None,
    )


def build_contract(client: Client, installations: list[ClientInstallation], promos: list[ClientDiscount],
                   received: dict) -> Contract:
    """Arma el contrato con los datos ya cargados. `installations` va de la más reciente a la más antigua;
    `received` = {client_discount_id: descuento ya recibido}."""
    contract = Contract()
    for inst in installations:
        benefit = installation_benefit(inst)
        if benefit is not None:
            contract.benefits.append(benefit)
    start = installations[0].installed_at if installations else _as_date(client.billing_start or client.created_at)
    for d in promos:
        contract.benefits.append(Benefit(
            kind="promotion", name=d.name, start=start or _as_date(d.created_at), months=d.commitment_months,
            received=float(received.get(d.id, 0)),
        ))
    return contract


def _promos_query(db: Session, client_ids):
    return db.query(ClientDiscount).filter(
        ClientDiscount.client_id.in_(client_ids), ClientDiscount.commitment_months.is_not(None),
        ClientDiscount.status.in_(("active", "finished")),
    )


def _received(db: Session, discount_ids) -> dict:
    if not discount_ids:
        return {}
    rows = (
        db.query(ClientDiscountUse.client_discount_id, func.coalesce(func.sum(ClientDiscountUse.amount), 0))
        .filter(ClientDiscountUse.client_discount_id.in_(discount_ids), ClientDiscountUse.reverted_at.is_(None))
        .group_by(ClientDiscountUse.client_discount_id)
        .all()
    )
    return {did: float(total) for did, total in rows}


def contract_for(db: Session, client: Client) -> Contract:
    """Beneficios con permanencia del cliente: su instalación y sus promociones que la exigen."""
    installations = (
        db.query(ClientInstallation)
        .filter(ClientInstallation.client_id == client.id)
        .order_by(ClientInstallation.installed_at.desc())
        .all()
    )
    promos = _promos_query(db, [client.id]).all()
    return build_contract(client, installations, promos, _received(db, [d.id for d in promos]))


def contracts_for(db: Session, clients: list[Client]) -> dict:
    """{client_id: (Contract, instalación más reciente o None)} de muchos clientes con pocas consultas."""
    result: dict = {}
    for i in range(0, len(clients), 1000):
        chunk = clients[i:i + 1000]
        ids = [c.id for c in chunk]
        insts: dict = {}
        for inst in (
            db.query(ClientInstallation).filter(ClientInstallation.client_id.in_(ids))
            .order_by(ClientInstallation.installed_at.desc()).all()
        ):
            insts.setdefault(inst.client_id, []).append(inst)
        promos: dict = {}
        all_promos = _promos_query(db, ids).all()
        for d in all_promos:
            promos.setdefault(d.client_id, []).append(d)
        received = _received(db, [d.id for d in all_promos])
        for c in chunk:
            mine = insts.get(c.id, [])
            result[c.id] = (build_contract(c, mine, promos.get(c.id, []), received), mine[0] if mine else None)
    return result
