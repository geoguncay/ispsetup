"""Atribución segura de muestras pendientes cuando una IP se asigna a un cliente."""
from sqlalchemy import func, or_
from sqlalchemy.orm import Session

from app.models.app_usage_sample import AppUsageSample
from app.models.traffic_sample import TrafficSample


def normalize_mac(value: str | None) -> str | None:
    if not value:
        return None
    return value.strip().lower().replace("-", ":") or None


def _latest_observed_mac(db: Session, router_id, ip: str) -> str | None:
    """MAC más reciente vista en cualquiera de las tablas de muestras."""
    candidates = []
    for model in (TrafficSample, AppUsageSample):
        row = db.query(model.timestamp, model.device_mac).filter(
            model.router_id == router_id,
            model.ip_address == ip,
            model.device_mac.isnot(None),
        ).order_by(model.timestamp.desc()).first()
        if row:
            candidates.append((row[0], row[1]))
    latest = max(candidates, key=lambda row: row[0]) if candidates else None
    return normalize_mac(latest[1]) if latest else None


def attribute_pending_ip(
    db: Session,
    *,
    router_id,
    ip: str,
    client_id,
    client_mac: str | None,
) -> tuple[int, int, str | None]:
    """Vincula tráfico pendiente del episodio MAC actual. Devuelve (tráfico, apps, MAC).

    Si no se observó ninguna MAC, todas las muestras pendientes de la IP pertenecen al
    único episodio distinguible. Si hay una MAC, no se mezclan muestras de otras MAC ni
    las muestras antiguas sin identidad que no se pueden verificar.
    """
    target_mac = normalize_mac(client_mac) or _latest_observed_mac(db, router_id, ip)
    has_mac_conflict = False
    if target_mac:
        for model in (TrafficSample, AppUsageSample):
            normalized_column = func.replace(func.lower(model.device_mac), "-", ":")
            if db.query(model.timestamp).filter(
                model.router_id == router_id,
                model.ip_address == ip,
                model.device_mac.isnot(None),
                normalized_column != target_mac,
            ).first():
                has_mac_conflict = True
                break

    def pending_query(model):
        query = db.query(model).filter(
            model.router_id == router_id,
            model.ip_address == ip,
            model.client_id.is_(None),
        )
        if target_mac:
            normalized_column = func.replace(func.lower(model.device_mac), "-", ":")
            identity_filter = normalized_column == target_mac
            if not has_mac_conflict:
                identity_filter = or_(identity_filter, model.device_mac.is_(None))
            query = query.filter(identity_filter)
        else:
            query = query.filter(model.device_mac.is_(None))
        return query

    moved_traffic = pending_query(TrafficSample).update(
        {TrafficSample.client_id: client_id}, synchronize_session=False
    )
    moved_apps = pending_query(AppUsageSample).update(
        {AppUsageSample.client_id: client_id}, synchronize_session=False
    )
    return int(moved_traffic or 0), int(moved_apps or 0), target_mac
