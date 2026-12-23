"""
Importación completa: compara un archivo de la exportación completa con la base y aplica solo
los grupos de cambios autorizados.

Coincidencia por `id` (si viene) y, si no, por cédula. Nunca borra clientes ni toca a los que no
vienen en el archivo. Una celda vacía significa «sin cambio» (no borra datos).

Grupos: create (clientes nuevos), contact (nombres, teléfono, dirección, email, coordenadas, medio),
billing (inicio, día de período, tipo), plan (`assign_plan`) y router (`migrate_router`).
No se aplican, y se informan aparte: cambios de estado (usa Suspender/Reactivar) y cambios de IP o
usuario PPPoE dentro del mismo router.
"""
import functools
import re
import unicodedata
import uuid
from collections.abc import Callable
from datetime import datetime

from pydantic import ValidationError
from sqlalchemy.orm import Session, joinedload

from app.core.validators import normalize_person_name
from app.models.client import Client
from app.models.plan import Plan
from app.models.router import Router
from app.schemas.bulk_full_import import FullImportSpec
from app.schemas.bulk_migrate_router import MigrationSelection, MigrationSpec
from app.schemas.client import ClientCreate, ClientUpdate
from app.services.plan_assignment import PlanAssignmentError, assign_plan, current_plan_of

MAX_FULL_IMPORT_ROWS = 5000

ALIASES = {
    "apellidos": "apellidos", "apellido": "apellidos", "last_name": "apellidos",
    "nombres": "nombres", "nombre": "nombres", "first_name": "nombres",
    "cedula": "cedula", "ruc": "cedula", "cedula_ruc": "cedula",
    "telefono": "telefono", "phone": "telefono", "celular": "telefono",
    "direccion": "direccion", "address": "direccion",
    "email": "email", "correo": "email",
    "estado": "estado", "router": "router", "plan": "plan", "tipo": "tipo",
    "ip": "ip", "mac": "mac", "usuario_ppp": "usuario_ppp", "contrasena_ppp": "contrasena_ppp",
    "medio": "medio", "id": "id", "latitud": "latitud", "longitud": "longitud",
    "inicio_facturacion": "inicio_facturacion", "dia_inicio_periodo": "dia_inicio_periodo",
    "tipo_facturacion": "tipo_facturacion", "creado": "creado",
}

LABELS = {
    "last_name": "Apellidos", "first_name": "Nombres", "phone": "Teléfono", "address": "Dirección",
    "email": "Email", "latitude": "Latitud", "longitude": "Longitud", "medium": "Medio",
    "billing_start": "Inicio de facturación", "billing_period_start_day": "Día de inicio de período",
    "billing_type": "Tipo de facturación", "plan": "Plan", "router": "Router", "ip": "IP", "estado": "Estado",
    "ppp_username": "Usuario PPPoE",
}
BILLING_TYPES = ("forward", "backward")
MEDIA = {"radio", "fiber", "unspecified"}


class FullImportError(Exception):
    pass


def _row_error(errors: list, row: int, name: str, cedula: str, reason: str) -> None:
    """Registra un error de fila en la lista de errores del resultado."""
    errors.append({"row": row, "name": name, "cedula": cedula, "reason": reason})


def _key(h: str) -> str:
    s = unicodedata.normalize("NFD", str(h)).encode("ascii", "ignore").decode().lower().strip()
    return ALIASES.get(re.sub(r"[^a-z0-9]+", "_", s).strip("_"), "")


def _clean_rows(rows: list[dict]) -> list[dict]:
    out = []
    for raw in rows:
        row: dict[str, str] = {}
        for h, v in raw.items():
            k = _key(h)
            if k and k not in row:
                row[k] = "" if v is None else str(v).strip()
        out.append(row)
    return out


def _estado(v: str) -> bool | None:
    v = v.strip().lower()
    if v in ("activo", "active", "true", "1", "si", "sí"):
        return True
    if v in ("inactivo", "inactive", "false", "0", "no", "suspendido"):
        return False
    return None


def _float_eq(a: float | None, b: float | None) -> bool:
    return (a is None and b is None) or (a is not None and b is not None and abs(a - b) < 1e-7)


def _change(group: str, field: str, before, after) -> dict:
    return {"group": group, "field": field, "label": LABELS.get(field, field),
            "before": "" if before in (None, "") else str(before), "after": str(after)}


def build_full_import(db: Session, spec: FullImportSpec) -> dict:
    """Devuelve {items, unchanged, errors, unsupported, groups_count}. `items` incluye datos internos (`data`)."""
    if len(spec.rows) > MAX_FULL_IMPORT_ROWS:
        raise FullImportError(f"El archivo supera {MAX_FULL_IMPORT_ROWS} filas.")
    rows = _clean_rows(spec.rows)
    routers = {r.name.strip().lower(): r for r in db.query(Router).all()}
    plans = {p.name.strip().lower(): p for p in db.query(Plan).all()}
    plans_by_id = {str(p.id): p for p in plans.values()}

    out = {"items": [], "unchanged": 0, "errors": [], "unsupported": []}
    seen: set[str] = set()
    for idx, r in enumerate(rows):
        name = f"{r.get('apellidos', '')} {r.get('nombres', '')}".strip() or f"Fila {idx + 1}"
        ced = r.get("cedula", "")
        err = functools.partial(_row_error, out["errors"], idx + 2, name, ced)

        client = None
        if r.get("id"):
            try:
                client = db.query(Client).options(joinedload(Client.static_ip), joinedload(Client.pppoe_secret)).filter(Client.id == uuid.UUID(r["id"])).first()
            except ValueError:
                err("El id no es válido")
                continue
        if client is None and ced:
            client = db.query(Client).options(joinedload(Client.static_ip), joinedload(Client.pppoe_secret)).filter(Client.cedula == ced).first()
        if client is None and not ced:
            err("Sin cédula ni id")
            continue
        key = str(client.id) if client else f"new:{ced}"
        if key in seen:
            err("Cliente repetido en el archivo")
            continue
        seen.add(key)

        if client is None:
            _build_create(db, r, idx, name, ced, routers, plans, out, err)
        else:
            _build_update(db, client, r, idx, routers, plans, plans_by_id, out, err)
    return out


def _build_create(db, r, idx, name, ced, routers, plans, out, err) -> None:
    router = routers.get(r.get("router", "").lower())
    if not router:
        return err(f"Router «{r.get('router', '')}» no encontrado")
    plan = plans.get(r.get("plan", "").lower()) if r.get("plan") else None
    if r.get("plan") and not plan:
        return err(f"Plan «{r['plan']}» no encontrado")
    method = (r.get("tipo") or "static").lower()
    data = {
        "last_name": normalize_person_name(r.get("apellidos")), "first_name": normalize_person_name(r.get("nombres")),
        "cedula": ced, "phone": r.get("telefono") or None, "address": r.get("direccion", ""),
        "email": r.get("email") or None, "router_id": str(router.id), "plan_id": str(plan.id) if plan else None,
        "access_method": method, "medium": r.get("medio") or "unspecified",
        "ip": r.get("ip") or None, "mac": r.get("mac") or None,
        "ppp_username": r.get("usuario_ppp") or None, "ppp_password": r.get("contrasena_ppp") or None,
    }
    for src, dst, cast in (("latitud", "latitude", float), ("longitud", "longitude", float),
                           ("dia_inicio_periodo", "billing_period_start_day", int)):
        if r.get(src):
            try:
                data[dst] = cast(r[src])
            except ValueError:
                return err(f"{src} no es un número")
    if r.get("tipo_facturacion"):
        data["billing_type"] = r["tipo_facturacion"]
    if r.get("inicio_facturacion"):
        data["billing_start"] = r["inicio_facturacion"]
    try:
        ClientCreate.model_validate(data)
    except ValidationError as ve:
        return err("; ".join(f"{'.'.join(str(x) for x in e['loc'])}: {e['msg'].removeprefix('Value error, ')}" for e in ve.errors()))
    if method == "pppoe" and not data["ppp_password"]:
        return err("Falta la contraseña PPPoE (exporta con «Incluir contraseñas» o complétala)")
    out["items"].append({
        "kind": "create", "row": idx + 2, "client_id": None, "name": f"{data['last_name']} {data['first_name']}".strip(),
        "cedula": ced, "data": data,
        "changes": [_change("create", "router", "", router.name)] + ([_change("create", "plan", "", plan.name)] if plan else []),
    })


def _build_update(db, c: Client, r, idx, routers, plans, plans_by_id, out, err) -> None:
    changes: list[dict] = []
    contact: dict = {}
    for src, field, norm in (("apellidos", "last_name", normalize_person_name), ("nombres", "first_name", normalize_person_name),
                             ("telefono", "phone", str), ("direccion", "address", str), ("email", "email", str),
                             ("medio", "medium", lambda v: v.lower())):
        new = norm(r[src]) if r.get(src) else ""
        old = getattr(c, field)
        if new and new != (old or ""):
            contact[field] = new
            changes.append(_change("contact", field, old, new))
    for src, field in (("latitud", "latitude"), ("longitud", "longitude")):
        if r.get(src):
            try:
                new = float(r[src])
            except ValueError:
                return err(f"{src} no es un número")
            if not _float_eq(new, getattr(c, field)):
                contact[field] = new
                changes.append(_change("contact", field, getattr(c, field), new))
    if contact:
        try:
            ClientUpdate.model_validate(contact)
        except ValidationError as ve:
            return err("; ".join(f"{'.'.join(str(x) for x in e['loc'])}: {e['msg'].removeprefix('Value error, ')}" for e in ve.errors()))

    billing: dict = {}
    if r.get("inicio_facturacion"):
        try:
            d = datetime.fromisoformat(r["inicio_facturacion"][:10])
        except ValueError:
            return err("inicio_facturacion debe ser AAAA-MM-DD")
        if not c.billing_start or c.billing_start.date() != d.date():
            billing["billing_start"] = d.date().isoformat()
            changes.append(_change("billing", "billing_start", c.billing_start.date().isoformat() if c.billing_start else "", d.date().isoformat()))
    if r.get("dia_inicio_periodo"):
        try:
            day = int(float(r["dia_inicio_periodo"]))
        except ValueError:
            return err("dia_inicio_periodo no es un número")
        if not 1 <= day <= 31:
            return err("dia_inicio_periodo debe estar entre 1 y 31")
        if day != c.billing_period_start_day:
            billing["billing_period_start_day"] = day
            changes.append(_change("billing", "billing_period_start_day", c.billing_period_start_day, day))
    if r.get("tipo_facturacion"):
        bt = r["tipo_facturacion"].lower()
        if bt not in BILLING_TYPES:
            return err(f"tipo_facturacion debe ser {' o '.join(BILLING_TYPES)}")
        if bt != c.billing_type:
            billing["billing_type"] = bt
            changes.append(_change("billing", "billing_type", c.billing_type, bt))

    item = {"kind": "update", "row": idx + 2, "client_id": str(c.id), "name": c.full_name, "cedula": c.cedula,
            "contact": contact, "billing": billing}

    if r.get("plan"):
        plan = plans.get(r["plan"].lower()) or plans_by_id.get(r["plan"])
        if not plan:
            return err(f"Plan «{r['plan']}» no encontrado")
        cur = current_plan_of(db, c)
        if not cur or cur.id != plan.id:
            item["new_plan_id"] = str(plan.id)
            changes.append(_change("plan", "plan", cur.name if cur else "", plan.name))

    if r.get("router"):
        dest = routers.get(r["router"].lower())
        if not dest:
            return err(f"Router «{r['router']}» no encontrado")
        if dest.id != c.router_id:
            item["to_router_id"] = str(dest.id)
            item["to_ip"] = r.get("ip") or (c.static_ip.ip if c.static_ip else "")
            changes.append(_change("router", "router", c.router.name if c.router else "", dest.name))
            if c.access_method == "static" and item["to_ip"] != (c.static_ip.ip if c.static_ip else ""):
                changes.append(_change("router", "ip", c.static_ip.ip if c.static_ip else "", item["to_ip"]))
        else:
            if c.access_method == "static" and r.get("ip") and c.static_ip and r["ip"] != c.static_ip.ip:
                out["unsupported"].append({"name": c.full_name, "cedula": c.cedula, "label": "IP dentro del mismo router", "before": c.static_ip.ip, "after": r["ip"]})
            if c.access_method == "pppoe" and r.get("usuario_ppp") and c.pppoe_secret and r["usuario_ppp"] != c.pppoe_secret.ppp_username:
                out["unsupported"].append({"name": c.full_name, "cedula": c.cedula, "label": "Usuario PPPoE", "before": c.pppoe_secret.ppp_username, "after": r["usuario_ppp"]})
    if r.get("estado"):
        st = _estado(r["estado"])
        if st is not None and st != c.active:
            out["unsupported"].append({"name": c.full_name, "cedula": c.cedula, "label": "Estado (usa Suspender/Reactivar)",
                                       "before": "activo" if c.active else "inactivo", "after": "activo" if st else "inactivo"})

    if not changes:
        out["unchanged"] += 1
        return
    item["changes"] = changes
    out["items"].append(item)


def select_items(build: dict, groups: list[str]) -> list[dict]:
    """Filtra los cambios por grupos autorizados; descarta los clientes que quedan sin nada que hacer."""
    wanted = set(groups)
    out = []
    for it in build["items"]:
        if it["kind"] == "create":
            if "create" in wanted:
                out.append(it)
            continue
        ch = [c for c in it["changes"] if c["group"] in wanted]
        if not ch:
            continue
        sel = {**it, "changes": ch}
        if "contact" not in wanted:
            sel["contact"] = {}
        if "billing" not in wanted:
            sel["billing"] = {}
        if "plan" not in wanted:
            sel.pop("new_plan_id", None)
        if "router" not in wanted:
            sel.pop("to_router_id", None)
        out.append(sel)
    return out


def summarize(build: dict, groups: list[str], sample: int = 300) -> dict:
    selected = select_items(build, groups)
    counts = dict.fromkeys(("create", "contact", "billing", "plan", "router"), 0)
    for it in build["items"]:
        for g in {c["group"] for c in it["changes"]}:
            counts[g] += 1
    slim = [{k: v for k, v in it.items() if k in ("kind", "row", "name", "cedula", "changes")} for it in selected]
    return {
        "group_counts": counts, "to_apply": len(selected), "unchanged": build["unchanged"],
        "errors": build["errors"], "unsupported": build["unsupported"][:sample],
        "unsupported_count": len(build["unsupported"]), "items": slim[:sample],
    }


def execute_full_import(
    db: Session, items: list[dict], plan_apply: str, on_progress: Callable[[int, int, int], None] | None = None,
) -> tuple[int, int, list[dict], int]:
    """Devuelve (creados, actualizados, fallidos, bajas_pendientes). Cada cliente es independiente."""
    from app.services.bulk.migrate_router import build_migration, execute_migration
    from app.services.client_import import import_clients

    created = updated = pending = 0
    failures: list[dict] = []
    for idx, it in enumerate(items):
        base = {"name": it["name"], "cedula": it["cedula"], "row": it["row"]}
        try:
            if it["kind"] == "create":
                ok, bad = import_clients(db, [it["data"]])
                if bad:
                    failures.append({**base, "error": bad[0]["error"]})
                else:
                    created += 1
            else:
                client = db.get(Client, uuid.UUID(it["client_id"]))
                if client is None:
                    raise ValueError("El cliente ya no existe.")
                done: list[str] = []
                if it.get("contact") or it.get("billing"):
                    with db.begin_nested():
                        for k, v in {**it.get("contact", {}), **it.get("billing", {})}.items():
                            if k == "billing_start":
                                v = datetime.fromisoformat(v)
                            setattr(client, k, v)
                        if "last_name" in it.get("contact", {}) or "first_name" in it.get("contact", {}):
                            client.full_name = f"{client.last_name or ''} {client.first_name or ''}".strip() or client.full_name
                    db.commit()
                    done.append("datos")
                try:
                    if it.get("to_router_id"):
                        spec = MigrationSpec(
                            from_router_id=client.router_id, to_router_id=uuid.UUID(it["to_router_id"]),
                            selection=MigrationSelection(), ip_mode="file",
                            ip_rows=[{"cedula": client.cedula, "ip": it.get("to_ip", "")}],
                        )
                        build = build_migration(db, spec)
                        if build.conflicts:
                            raise ValueError(build.conflicts[0]["reason"])
                        migrated, mfail, pend = execute_migration(db, build.items, client.router_id, uuid.UUID(it["to_router_id"]))
                        if mfail:
                            raise ValueError(mfail[0]["error"])
                        pending += pend
                        db.refresh(client)
                        done.append("router")
                    if it.get("new_plan_id"):
                        plan = db.get(Plan, uuid.UUID(it["new_plan_id"]))
                        if plan is None:
                            raise ValueError("El plan ya no existe.")
                        assign_plan(db, client, plan, plan_apply)
                        done.append("plan")
                except PlanAssignmentError as exc:
                    db.rollback()
                    raise ValueError(f"{exc.detail} (ya aplicado: {', '.join(done) or 'nada'})") from exc
                except ValueError as exc:
                    db.rollback()
                    raise ValueError(f"{exc} (ya aplicado: {', '.join(done) or 'nada'})") from exc
                updated += 1
        except Exception as exc:
            db.rollback()
            failures.append({**base, "error": str(exc)[:400]})
        if on_progress:
            on_progress(idx + 1, created + updated, len(failures))
    return created, updated, failures, pending
