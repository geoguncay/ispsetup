"""
Cambio de plan masivo: resolución de la selección, vista previa y ejecución.

La vista previa y el trabajo usan `build_plan_changes`, así lo que se previsualiza es lo que se
ejecuta. La ejecución llama a `assign_plan` (la misma lógica que `POST /clients/{id}/assign-plan`):
sincroniza MikroTik, genera la factura de ajuste y, si algo falla, ese cliente no cambia.
"""
import uuid
from collections import Counter, defaultdict
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime

from sqlalchemy.orm import Session, joinedload

from app.models.client import Client
from app.models.client_plan import ClientPlan
from app.models.plan import Plan
from app.models.system_settings import SystemSettings
from app.schemas.bulk_plan_change import PlanChangeSpec
from app.services.billing_cycle import compute_plan_change_proration, effective_price
from app.services.client_export import apply_client_filters
from app.services.plan_assignment import PlanAssignmentError, assign_plan

MAX_PLAN_CHANGE_CLIENTS = 5000

REASON_SAME_PLAN = "Ya tiene ese plan"
REASON_NO_PLAN_NEXT = "Sin plan activo: el cambio para el próximo periodo requiere uno"
REASON_INACTIVE = "Cliente suspendido o inactivo: usa «próximo periodo»"
REASON_NO_TARGET = "Sin plan destino para su plan actual"


class SelectionTooLarge(Exception):
    pass


@dataclass
class PlanChangeBuild:
    items: list[dict] = field(default_factory=list)      # se aplicarán
    skipped: list[dict] = field(default_factory=list)    # se omiten, con motivo
    adjustment_total: float = 0.0
    adjustments_count: int = 0


def _plan_lookup(db: Session) -> tuple[dict[str, Plan], dict[str, Plan]]:
    plans = db.query(Plan).all()
    return {str(p.id): p for p in plans}, {p.name.strip().lower(): p for p in plans}


def _active_plans(db: Session, client_ids: list[uuid.UUID]) -> dict[uuid.UUID, Plan]:
    out: dict[uuid.UUID, Plan] = {}
    for i in range(0, len(client_ids), 1000):
        rows = (
            db.query(ClientPlan.cliente_id, Plan)
            .join(Plan, Plan.id == ClientPlan.plan_id)
            .filter(ClientPlan.estado == "activo", ClientPlan.cliente_id.in_(client_ids[i:i + 1000]))
            .all()
        )
        for cid, plan in rows:
            out[cid] = plan
    return out


def _select_clients(db: Session, spec: PlanChangeSpec) -> list[Client]:
    sel = spec.selection
    query = apply_client_filters(
        db.query(Client).options(joinedload(Client.router)),
        router_id=sel.router_id, plan_id=sel.plan_id, active=sel.active,
        access_method=sel.access_method, search=sel.search,
    )
    if spec.target.kind == "file":
        cedulas = {str(r.get("cedula", "")).strip() for r in spec.target.rows} - {""}
    else:
        cedulas = {c.strip() for c in (sel.cedulas or []) if c.strip()} or None
    if cedulas is not None:
        query = query.filter(Client.cedula.in_(cedulas))
    if query.count() > MAX_PLAN_CHANGE_CLIENTS:
        raise SelectionTooLarge(f"La selección supera {MAX_PLAN_CHANGE_CLIENTS} clientes. Aplica más filtros.")
    return query.order_by(Client.last_name, Client.first_name).all()


def build_plan_changes(db: Session, spec: PlanChangeSpec) -> PlanChangeBuild:
    by_id, by_name = _plan_lookup(db)
    clients = _select_clients(db, spec)
    current = _active_plans(db, [c.id for c in clients])
    cfg = db.query(SystemSettings).first() or SystemSettings()
    now = datetime.now()
    out = PlanChangeBuild()

    file_targets: dict[str, str] = {}
    duplicate_cedulas: set[str] = set()
    if spec.target.kind == "file":
        for r in spec.target.rows:
            ced = str(r.get("cedula", "")).strip()
            if not ced:
                continue
            if ced in file_targets:
                duplicate_cedulas.add(ced)
            else:
                file_targets[ced] = str(r.get("plan", "")).strip()
        found = {c.cedula for c in clients}
        for ced in file_targets:
            if ced not in found:
                out.skipped.append({"name": "", "cedula": ced, "reason": "No existe un cliente con esa cédula"})

    for c in clients:
        old = current.get(c.id)
        name = c.full_name
        row = {"client_id": str(c.id), "name": name, "cedula": c.cedula, "old_plan": old.name if old else None}

        # Plan destino
        new: Plan | None = None
        reason = None
        if spec.target.kind == "single":
            new = by_id.get(str(spec.target.plan_id)) if spec.target.plan_id else None
            reason = None if new else "Plan destino no encontrado"
        elif spec.target.kind == "map":
            target_id = spec.target.plan_map.get(str(old.id) if old else "none")
            new = by_id.get(target_id) if target_id else None
            reason = None if new else REASON_NO_TARGET
        else:
            if c.cedula in duplicate_cedulas:
                reason = "Cédula repetida en el archivo"
            else:
                ref = file_targets.get(c.cedula, "")
                new = by_id.get(ref) or by_name.get(ref.lower())
                reason = None if new else f"Plan «{ref}» no encontrado"

        if new is None:
            out.skipped.append({**row, "reason": reason})
            continue
        row["new_plan"] = new.name
        row["new_plan_id"] = str(new.id)

        if old and old.id == new.id:
            out.skipped.append({**row, "reason": REASON_SAME_PLAN})
            continue
        if spec.apply == "next_period" and not old:
            out.skipped.append({**row, "reason": REASON_NO_PLAN_NEXT})
            continue
        if spec.apply == "immediate" and not c.active:
            out.skipped.append({**row, "reason": REASON_INACTIVE})
            continue

        adjustment = 0.0
        if spec.apply == "immediate" and old:
            amount, days_remaining, _ = compute_plan_change_proration(
                effective_price(old.price, cfg.fiscal_tax_rate, cfg.billing_price_mode),
                effective_price(new.price, cfg.fiscal_tax_rate, cfg.billing_price_mode),
                c, cfg, now,
            )
            if amount != 0 and days_remaining > 0:
                adjustment = float(amount)
                out.adjustment_total += adjustment
                out.adjustments_count += 1
        out.items.append({**row, "adjustment": round(adjustment, 2)})
    out.adjustment_total = round(out.adjustment_total, 2)
    return out


def summarize(build: PlanChangeBuild, sample: int = 200) -> dict:
    transitions: Counter = Counter((i["old_plan"] or "Sin plan", i["new_plan"]) for i in build.items)
    reasons = Counter(s["reason"] for s in build.skipped)
    return {
        "to_change": len(build.items),
        "skipped": len(build.skipped),
        "adjustments_count": build.adjustments_count,
        "adjustment_total": build.adjustment_total,
        "transitions": [{"from": a, "to": b, "count": n} for (a, b), n in transitions.most_common()],
        "skipped_reasons": [{"reason": r, "count": n} for r, n in reasons.most_common()],
        "items": build.items[:sample],
        "skipped_items": build.skipped[:sample],
    }


def execute_plan_changes(
    db: Session,
    items: list[dict],
    apply: str,
    on_progress: Callable[[int, int, int], None] | None = None,
) -> tuple[int, list[dict]]:
    """Aplica `items` ({client_id, new_plan_id, ...}). Devuelve (aplicados, fallidos)."""
    applied = 0
    failures: list[dict] = []
    for idx, item in enumerate(items):
        try:
            client = db.get(Client, uuid.UUID(item["client_id"]))
            plan = db.get(Plan, uuid.UUID(item["new_plan_id"]))
            if client is None or plan is None:
                raise PlanAssignmentError(404, "El cliente o el plan ya no existen.")
            assign_plan(db, client, plan, apply)
            applied += 1
        except PlanAssignmentError as exc:
            db.rollback()
            failures.append({**_slim(item), "error": exc.detail})
        except Exception as exc:  # error inesperado en un cliente: no detiene el lote
            db.rollback()
            failures.append({**_slim(item), "error": str(exc)[:300]})
        if on_progress:
            on_progress(idx + 1, applied, len(failures))
    return applied, failures


def _slim(item: dict) -> dict:
    return {k: item.get(k) for k in ("client_id", "new_plan_id", "name", "cedula", "old_plan", "new_plan")}
