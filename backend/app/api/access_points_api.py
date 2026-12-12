"""
Endpoints para Dispositivos → APs (PtP y PtMP): gestión, monitoreo SNMP bajo demanda,
estadísticas históricas, caídas, reactivación y eliminación (unificados con Mapas → Radio).
"""
import ipaddress
import uuid
from datetime import UTC, datetime, timedelta
from typing import Annotated

from fastapi import APIRouter, HTTPException, Query, status
from sqlalchemy import desc
from sqlalchemy.orm import selectinload

from app.core.deps import AdminOnly, AdminOrTechnician, DBSession
from app.core.security import encrypt_secret
from app.models.ap_monitoring import AccessPointOutage, AccessPointSnmpSample, AccessPointSnmpStatus
from app.models.audit_log import AuditLog
from app.models.client import Client
from app.models.map_topology import MapAccessPoint, MapLink
from app.models.router import Router
from app.models.site import Site
from app.models.system_settings import SystemSettings
from app.schemas.access_point import (
    AccessPointDeviceCreate,
    AccessPointDeviceDetail,
    AccessPointDeviceRead,
    AccessPointDeviceUpdate,
    ApLinkedClientRead,
    ApMonitoringSummary,
    ApOutageRead,
    ApPeerSummary,
    ApSnmpSampleRead,
    ApStationRead,
    ApStatsResponse,
    ApStatsSummary,
    LinkMode,
    PtpDeviceCreate,
    PtpDeviceRead,
    StatsRange,
)
from app.schemas.audit_log import AuditLogRead
from app.schemas.map_topology import NodeRef
from app.services.audit_service import AuditAction, audit_detail, changed_fields, log_event
from app.services.snmp import ap_store

router = APIRouter(prefix="/access-points", tags=["access-points"])

_NODE_MODELS = {"router": Router, "ap": MapAccessPoint, "client": Client}
_RANGE_DELTA: dict[StatsRange, timedelta] = {
    "24h": timedelta(hours=24),
    "7d": timedelta(days=7),
    "30d": timedelta(days=30),
}


def _clean_ip(raw: str | None) -> str | None:
    val = (raw or "").strip()
    if not val:
        return None
    try:
        return str(ipaddress.ip_address(val))
    except ValueError:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"IP no válida: {val}") from None


def _clean_str(raw: str | None) -> str | None:
    val = (raw or "").strip()
    return val or None


def _check_site(db, site_id: uuid.UUID | None) -> None:
    if site_id and not db.get(Site, site_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Sitio no encontrado")


def _check_router(db, router_id: uuid.UUID | None) -> None:
    if router_id and not db.get(Router, router_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Router no encontrado")


def _check_node(db, ref: NodeRef) -> None:
    if not db.get(_NODE_MODELS[ref.type], ref.id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Nodo no encontrado ({ref.type})")


def _build_monitoring(st: AccessPointSnmpStatus | None) -> ApMonitoringSummary | None:
    if st is None:
        return None
    return ApMonitoringSummary(
        status=st.status if st.status in ("online", "offline", "degraded", "unknown") else "unknown",
        reachable=bool(st.reachable),
        vendor_detected=st.vendor_detected,
        sys_descr=st.sys_descr,
        sys_name=st.sys_name,
        firmware=st.firmware,
        uptime_seconds=st.uptime_seconds,
        cpu_load=st.cpu_load,
        signal_dbm=st.signal_dbm,
        noise_dbm=st.noise_dbm,
        ccq=st.ccq,
        tx_rate_mbps=st.tx_rate_mbps,
        rx_rate_mbps=st.rx_rate_mbps,
        airmax_quality=st.airmax_quality,
        airmax_capacity=st.airmax_capacity,
        frequency_mhz=st.frequency_mhz,
        channel_width_mhz=st.channel_width_mhz,
        ssid_detected=st.ssid_detected,
        mac_detected=st.mac_detected,
        connected_stations=st.connected_stations,
        tx_bps=st.tx_bps,
        rx_bps=st.rx_bps,
        error=st.error,
        last_ok_at=st.last_ok_at,
        checked_at=st.checked_at,
    )


def _links_context(db, ap_ids: set[uuid.UUID]):
    """Resuelve en una pasada peers PtP, enlace upstream (`connect_to`) y clientes vinculados."""
    if not ap_ids:
        return {}, {}, {}
    links = db.query(MapLink).filter(
        ((MapLink.source_type == "ap") & (MapLink.source_id.in_(ap_ids)))
        | ((MapLink.target_type == "ap") & (MapLink.target_id.in_(ap_ids)))
    ).all()

    peer_ids: dict[uuid.UUID, uuid.UUID] = {}
    connect_to_map: dict[uuid.UUID, NodeRef] = {}
    client_ids_by_ap: dict[uuid.UUID, set[uuid.UUID]] = {}

    for link in links:
        if link.kind == "ptp" and link.source_type == "ap" and link.target_type == "ap":
            if link.source_id in ap_ids:
                peer_ids[link.source_id] = link.target_id
            if link.target_id in ap_ids:
                peer_ids[link.target_id] = link.source_id
        elif link.kind == "ap":
            if link.target_type == "ap" and link.target_id in ap_ids and link.source_type in ("router", "ap"):
                connect_to_map[link.target_id] = NodeRef(type=link.source_type, id=link.source_id)
            if link.source_type == "ap" and link.source_id in ap_ids and link.target_type == "client":
                client_ids_by_ap.setdefault(link.source_id, set()).add(link.target_id)
            if link.target_type == "ap" and link.target_id in ap_ids and link.source_type == "client":
                client_ids_by_ap.setdefault(link.target_id, set()).add(link.source_id)

    # También incluimos clientes vinculados directamente mediante `Client.access_point_id`.
    for cid, ap_id in (
        db.query(Client.id, Client.access_point_id)
        .filter(Client.access_point_id.in_(ap_ids))
        .all()
    ):
        if ap_id is not None:
            client_ids_by_ap.setdefault(ap_id, set()).add(cid)

    peer_summaries: dict[uuid.UUID, ApPeerSummary] = {}
    if peer_ids:
        peers = (
            db.query(MapAccessPoint)
            .options(selectinload(MapAccessPoint.snmp_status))
            .filter(MapAccessPoint.id.in_(set(peer_ids.values())))
            .all()
        )
        peers_by_id = {p.id: p for p in peers}
        for ap_id, pid in peer_ids.items():
            peer = peers_by_id.get(pid)
            if peer:
                p_status = peer.snmp_status.status if peer.snmp_status else "unknown"
                peer_summaries[ap_id] = ApPeerSummary(
                    id=peer.id,
                    name=peer.name,
                    role="station" if peer.role == "station" else "ap",
                    ip=peer.ip,
                    status=p_status if p_status in ("online", "offline", "degraded", "unknown") else "unknown",
                )
    return peer_summaries, connect_to_map, client_ids_by_ap


def _to_read(
    ap: MapAccessPoint,
    peer_map: dict[uuid.UUID, ApPeerSummary],
    connect_map: dict[uuid.UUID, NodeRef],
    client_ids_map: dict[uuid.UUID, set[uuid.UUID]],
) -> AccessPointDeviceRead:
    mon = _build_monitoring(ap.snmp_status)
    return AccessPointDeviceRead(
        id=ap.id,
        name=ap.name,
        link_mode="ptp" if ap.link_mode == "ptp" else "ptmp",
        role="station" if ap.role == "station" else "ap",
        active=bool(ap.active),
        site_id=ap.site_id,
        site_name=ap.site_name,
        router_id=ap.router_id,
        router_name=ap.router_name,
        ip=ap.ip,
        vendor=ap.vendor,
        model=ap.model,
        ssid=ap.ssid,
        mac_address=ap.mac_address,
        frequency_mhz=ap.frequency_mhz,
        channel_width_mhz=ap.channel_width_mhz,
        latitude=ap.latitude,
        longitude=ap.longitude,
        rotation_deg=ap.rotation_deg or 0,
        web_port=ap.web_port,
        web_https=bool(ap.web_https),
        snmp_enabled=bool(ap.snmp_enabled),
        snmp_community_set=bool(ap.snmp_community_encrypted),
        snmp_port=ap.snmp_port,
        notes=ap.notes,
        created_at=ap.created_at,
        updated_at=ap.updated_at,
        status=mon.status if mon else "unknown",
        monitoring=mon,
        peer=peer_map.get(ap.id),
        connect_to=connect_map.get(ap.id),
        linked_clients_count=len(client_ids_map.get(ap.id, ())),
    )


def _apply_connect_link(db, ap_id: uuid.UUID, desired: NodeRef | None) -> None:
    if desired and desired.type == "ap" and desired.id == ap_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Un AP no puede conectarse consigo mismo")
    if desired:
        _check_node(db, desired)
    current = (
        db.query(MapLink)
        .filter(
            MapLink.kind == "ap",
            MapLink.target_type == "ap",
            MapLink.target_id == ap_id,
            MapLink.source_type.in_(("router", "ap")),
        )
        .first()
    )
    if current and not desired:
        db.delete(current)
    elif current and desired:
        if current.source_type != desired.type or current.source_id != desired.id:
            current.source_type = desired.type
            current.source_id = desired.id
    elif not current and desired:
        db.add(MapLink(
            kind="ap",
            source_type=desired.type,
            source_id=desired.id,
            target_type="ap",
            target_id=ap_id,
        ))


@router.get("", response_model=list[AccessPointDeviceRead])
def list_access_points(
    db: DBSession,
    _: AdminOrTechnician,
    include_inactive: bool = False,
    link_mode: LinkMode | None = None,
    site_id: uuid.UUID | None = None,
    router_id: uuid.UUID | None = None,
    search: str | None = None,
) -> list[AccessPointDeviceRead]:
    query = db.query(MapAccessPoint).options(
        selectinload(MapAccessPoint.site),
        selectinload(MapAccessPoint.router),
        selectinload(MapAccessPoint.snmp_status),
    )
    if not include_inactive:
        query = query.filter(MapAccessPoint.active.is_(True))
    if link_mode:
        query = query.filter(MapAccessPoint.link_mode == link_mode)
    if site_id:
        query = query.filter(MapAccessPoint.site_id == site_id)
    if router_id:
        query = query.filter(MapAccessPoint.router_id == router_id)
    if search and search.strip():
        needle = f"%{search.strip()}%"
        query = query.filter(
            MapAccessPoint.name.ilike(needle)
            | MapAccessPoint.ip.ilike(needle)
            | MapAccessPoint.ssid.ilike(needle)
            | MapAccessPoint.model.ilike(needle)
        )
    aps = query.order_by(MapAccessPoint.active.desc(), MapAccessPoint.name).all()
    peer_map, connect_map, client_ids_map = _links_context(db, {ap.id for ap in aps})
    return [_to_read(ap, peer_map, connect_map, client_ids_map) for ap in aps]


@router.get("/{ap_id}", response_model=AccessPointDeviceDetail)
def get_access_point(ap_id: uuid.UUID, db: DBSession, _: AdminOrTechnician) -> AccessPointDeviceDetail:
    ap = (
        db.query(MapAccessPoint)
        .options(
            selectinload(MapAccessPoint.site),
            selectinload(MapAccessPoint.router),
            selectinload(MapAccessPoint.snmp_status),
        )
        .filter(MapAccessPoint.id == ap_id)
        .first()
    )
    if not ap:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="AP no encontrado")

    peer_map, connect_map, client_ids_map = _links_context(db, {ap.id})
    base = _to_read(ap, peer_map, connect_map, client_ids_map)

    stations_raw = (ap.snmp_status.stations_json if ap.snmp_status and ap.snmp_status.stations_json else []) or []
    stations = [ApStationRead(**s) for s in stations_raw if isinstance(s, dict)]

    linked_clients: list[ApLinkedClientRead] = []
    cids = client_ids_map.get(ap.id, set())
    if cids:
        clients = (
            db.query(Client)
            .options(selectinload(Client.static_ip), selectinload(Client.connection_status))
            .filter(Client.id.in_(cids))
            .order_by(Client.full_name)
            .all()
        )
        for c in clients:
            ip_val = c.static_ip.ip if c.static_ip else (c.connection_status.ip_detected if c.connection_status else None)
            linked_clients.append(ApLinkedClientRead(
                id=c.id,
                full_name=c.full_name,
                cedula=c.cedula,
                active=bool(c.active),
                ip=ip_val,
                online=c.connection_status.online if c.connection_status else None,
            ))

    since_24h = datetime.now(UTC) - timedelta(hours=24)
    samples_24h = (
        db.query(AccessPointSnmpSample.reachable)
        .filter(AccessPointSnmpSample.ap_id == ap.id, AccessPointSnmpSample.timestamp >= since_24h)
        .all()
    )
    avail_24h = (
        round(100.0 * sum(1 for (ok,) in samples_24h if ok) / len(samples_24h), 1)
        if samples_24h
        else None
    )

    cfg = db.query(SystemSettings).first()
    return AccessPointDeviceDetail(
        **base.model_dump(),
        stations=stations,
        linked_clients=linked_clients,
        availability_24h_pct=avail_24h,
        global_snmp_configured=bool(cfg and cfg.snmp_community_encrypted),
        snmp_interval_minutes=(cfg.snmp_interval_minutes if cfg and cfg.snmp_interval_minutes else 5),
    )


@router.post("", response_model=AccessPointDeviceRead, status_code=status.HTTP_201_CREATED)
def create_access_point(
    payload: AccessPointDeviceCreate, db: DBSession, current_user: AdminOrTechnician
) -> AccessPointDeviceRead:
    _check_site(db, payload.site_id)
    _check_router(db, payload.router_id)
    ip = _clean_ip(payload.ip)
    community = _clean_str(payload.snmp_community)

    ap = MapAccessPoint(
        name=payload.name.strip(),
        link_mode=payload.link_mode,
        role=payload.role,
        active=True,
        site_id=payload.site_id,
        router_id=payload.router_id,
        ip=ip,
        vendor=_clean_str(payload.vendor),
        model=_clean_str(payload.model),
        ssid=_clean_str(payload.ssid),
        mac_address=_clean_str(payload.mac_address),
        frequency_mhz=payload.frequency_mhz,
        channel_width_mhz=payload.channel_width_mhz,
        latitude=payload.latitude,
        longitude=payload.longitude,
        rotation_deg=payload.rotation_deg,
        web_port=payload.web_port,
        web_https=payload.web_https,
        snmp_enabled=payload.snmp_enabled,
        snmp_community_encrypted=encrypt_secret(community) if community else None,
        snmp_port=payload.snmp_port,
        notes=_clean_str(payload.notes),
    )
    db.add(ap)
    db.flush()
    if payload.connect_to:
        _apply_connect_link(db, ap.id, payload.connect_to)
    elif payload.router_id:
        _apply_connect_link(db, ap.id, NodeRef(type="router", id=payload.router_id))
    db.commit()
    db.refresh(ap)

    log_event(
        db,
        AuditAction.CREATE_ACCESS_POINT,
        entity_type="AccessPoint",
        entity_id=ap.id,
        entity_name=ap.name,
        user_id=current_user.id,
        user_name=current_user.name,
        detail=audit_detail(f"AP {ap.link_mode.upper()} creado", ip=ap.ip, link_mode=ap.link_mode),
    )

    ap = (
        db.query(MapAccessPoint)
        .options(
            selectinload(MapAccessPoint.site),
            selectinload(MapAccessPoint.router),
            selectinload(MapAccessPoint.snmp_status),
        )
        .filter(MapAccessPoint.id == ap.id)
        .one()
    )
    peer_map, connect_map, client_ids_map = _links_context(db, {ap.id})
    return _to_read(ap, peer_map, connect_map, client_ids_map)


@router.post("/ptp", response_model=PtpDeviceRead, status_code=status.HTTP_201_CREATED)
def create_ptp_pair(
    payload: PtpDeviceCreate, db: DBSession, current_user: AdminOrTechnician
) -> PtpDeviceRead:
    """Crea un enlace PtP completo: extremo AP + extremo Estación + enlace `ptp` compartido con el mapa."""
    for end in (payload.ap, payload.station):
        _check_site(db, end.site_id)
        _check_router(db, end.router_id)
    if payload.connect_to:
        _check_node(db, payload.connect_to)

    ap_ip = _clean_ip(payload.ap.ip)
    st_ip = _clean_ip(payload.station.ip)
    community = _clean_str(payload.snmp_community)
    community_enc = encrypt_secret(community) if community else None

    ap = MapAccessPoint(
        name=payload.ap.name.strip(),
        link_mode="ptp",
        role="ap",
        active=True,
        site_id=payload.ap.site_id,
        router_id=payload.ap.router_id,
        ip=ap_ip,
        vendor=_clean_str(payload.vendor),
        model=_clean_str(payload.ap.model),
        ssid=_clean_str(payload.ssid),
        mac_address=_clean_str(payload.ap.mac_address),
        frequency_mhz=payload.frequency_mhz,
        channel_width_mhz=payload.channel_width_mhz,
        latitude=payload.ap.latitude,
        longitude=payload.ap.longitude,
        web_port=payload.ap.web_port,
        web_https=payload.ap.web_https,
        snmp_enabled=payload.snmp_enabled,
        snmp_community_encrypted=community_enc,
        snmp_port=payload.snmp_port,
        notes=_clean_str(payload.notes),
    )
    station = MapAccessPoint(
        name=payload.station.name.strip(),
        link_mode="ptp",
        role="station",
        active=True,
        site_id=payload.station.site_id,
        router_id=payload.station.router_id,
        ip=st_ip,
        vendor=_clean_str(payload.vendor),
        model=_clean_str(payload.station.model),
        ssid=_clean_str(payload.ssid),
        mac_address=_clean_str(payload.station.mac_address),
        frequency_mhz=payload.frequency_mhz,
        channel_width_mhz=payload.channel_width_mhz,
        latitude=payload.station.latitude,
        longitude=payload.station.longitude,
        web_port=payload.station.web_port,
        web_https=payload.station.web_https,
        snmp_enabled=payload.snmp_enabled,
        snmp_community_encrypted=community_enc,
        snmp_port=payload.snmp_port,
        notes=_clean_str(payload.notes),
    )
    db.add_all([ap, station])
    db.flush()
    db.add(MapLink(kind="ptp", source_type="ap", source_id=ap.id, target_type="ap", target_id=station.id))
    if payload.connect_to:
        _apply_connect_link(db, ap.id, payload.connect_to)
    elif payload.ap.router_id:
        _apply_connect_link(db, ap.id, NodeRef(type="router", id=payload.ap.router_id))
    db.commit()

    for created in (ap, station):
        log_event(
            db,
            AuditAction.CREATE_ACCESS_POINT,
            entity_type="AccessPoint",
            entity_id=created.id,
            entity_name=created.name,
            user_id=current_user.id,
            user_name=current_user.name,
            detail=audit_detail(
                f"Enlace PtP creado ({'AP' if created.role == 'ap' else 'Estación'})",
                ip=created.ip,
                peer=station.name if created.id == ap.id else ap.name,
            ),
        )

    loaded = (
        db.query(MapAccessPoint)
        .options(
            selectinload(MapAccessPoint.site),
            selectinload(MapAccessPoint.router),
            selectinload(MapAccessPoint.snmp_status),
        )
        .filter(MapAccessPoint.id.in_([ap.id, station.id]))
        .all()
    )
    by_id = {x.id: x for x in loaded}
    peer_map, connect_map, client_ids_map = _links_context(db, {ap.id, station.id})
    return PtpDeviceRead(
        ap=_to_read(by_id[ap.id], peer_map, connect_map, client_ids_map),
        station=_to_read(by_id[station.id], peer_map, connect_map, client_ids_map),
    )


@router.put("/{ap_id}", response_model=AccessPointDeviceRead)
def update_access_point(
    ap_id: uuid.UUID, payload: AccessPointDeviceUpdate, db: DBSession, current_user: AdminOrTechnician
) -> AccessPointDeviceRead:
    ap = db.get(MapAccessPoint, ap_id)
    if not ap:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="AP no encontrado")

    fields_set = payload.model_fields_set
    if "site_id" in fields_set:
        _check_site(db, payload.site_id)
    if "router_id" in fields_set:
        _check_router(db, payload.router_id)

    before = {
        "name": ap.name,
        "ip": ap.ip,
        "link_mode": ap.link_mode,
        "role": ap.role,
        "site_id": ap.site_id,
        "router_id": ap.router_id,
        "vendor": ap.vendor,
        "model": ap.model,
        "ssid": ap.ssid,
        "frequency_mhz": ap.frequency_mhz,
        "channel_width_mhz": ap.channel_width_mhz,
        "snmp_enabled": ap.snmp_enabled,
        "snmp_port": ap.snmp_port,
    }

    if "name" in fields_set and payload.name is not None:
        ap.name = payload.name.strip()
    if "link_mode" in fields_set and payload.link_mode is not None:
        ap.link_mode = payload.link_mode
    if "role" in fields_set and payload.role is not None:
        ap.role = payload.role
    if "site_id" in fields_set:
        ap.site_id = payload.site_id
    if "router_id" in fields_set:
        ap.router_id = payload.router_id
    if "ip" in fields_set:
        ap.ip = _clean_ip(payload.ip)
    for str_field in ("vendor", "model", "ssid", "mac_address", "notes"):
        if str_field in fields_set:
            setattr(ap, str_field, _clean_str(getattr(payload, str_field)))
    for plain_field in (
        "frequency_mhz", "channel_width_mhz", "latitude", "longitude",
        "rotation_deg", "web_port", "web_https", "snmp_enabled", "snmp_port",
    ):
        if plain_field in fields_set:
            val = getattr(payload, plain_field)
            if plain_field in ("rotation_deg", "web_https", "snmp_enabled") and val is None:
                continue
            setattr(ap, plain_field, val)
    if "snmp_community" in fields_set:
        community = _clean_str(payload.snmp_community)
        ap.snmp_community_encrypted = encrypt_secret(community) if community else None
    if "connect_to" in fields_set:
        _apply_connect_link(db, ap.id, payload.connect_to)

    db.commit()
    db.refresh(ap)

    after = {k: getattr(ap, k) for k in before}
    diffs = changed_fields(before, after)
    if "snmp_community" in fields_set:
        diffs["snmp_community"] = {"before": "***", "after": "***"}
    log_event(
        db,
        AuditAction.UPDATE_ACCESS_POINT,
        entity_type="AccessPoint",
        entity_id=ap.id,
        entity_name=ap.name,
        user_id=current_user.id,
        user_name=current_user.name,
        detail=audit_detail("Punto de acceso actualizado", changes=diffs),
    )

    ap = (
        db.query(MapAccessPoint)
        .options(
            selectinload(MapAccessPoint.site),
            selectinload(MapAccessPoint.router),
            selectinload(MapAccessPoint.snmp_status),
        )
        .filter(MapAccessPoint.id == ap.id)
        .one()
    )
    peer_map, connect_map, client_ids_map = _links_context(db, {ap.id})
    return _to_read(ap, peer_map, connect_map, client_ids_map)


@router.post("/{ap_id}/poll", response_model=AccessPointDeviceDetail)
async def poll_access_point_now(
    ap_id: uuid.UUID, db: DBSession, _: AdminOrTechnician
) -> AccessPointDeviceDetail:
    """Consulta inmediata por SNMP al AP y actualiza su estado, estaciones y muestra histórica."""
    ap = db.get(MapAccessPoint, ap_id)
    if not ap:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="AP no encontrado")
    if not ap.ip:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Este AP no tiene IP configurada")

    cfg = db.query(SystemSettings).first()
    target = ap_store.resolve_ap_target(ap, cfg)
    assert target is not None
    now = datetime.now(UTC)
    readings = await ap_store.poll_targets_async([target], concurrency=1)
    transitions = ap_store.apply_ap_readings(db, readings, now, prune_untracked=False)
    db.commit()
    ap_store.log_ap_transitions(db, transitions)

    return get_access_point(ap_id, db, _)


@router.get("/{ap_id}/stats", response_model=ApStatsResponse)
def get_access_point_stats(
    ap_id: uuid.UUID,
    db: DBSession,
    _: AdminOrTechnician,
    range: Annotated[StatsRange, Query()] = "24h",
) -> ApStatsResponse:
    ap = db.get(MapAccessPoint, ap_id)
    if not ap:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="AP no encontrado")

    now = datetime.now(UTC)
    since = now - _RANGE_DELTA[range]

    samples = (
        db.query(AccessPointSnmpSample)
        .filter(AccessPointSnmpSample.ap_id == ap_id, AccessPointSnmpSample.timestamp >= since)
        .order_by(AccessPointSnmpSample.timestamp.asc())
        .all()
    )
    outages = (
        db.query(AccessPointOutage)
        .filter(
            AccessPointOutage.ap_id == ap_id,
            (AccessPointOutage.started_at >= since) | (AccessPointOutage.ended_at.is_(None)),
        )
        .order_by(desc(AccessPointOutage.started_at))
        .all()
    )

    avail = round(100.0 * sum(1 for s in samples if s.reachable) / len(samples), 1) if samples else None
    signals = [s.signal_dbm for s in samples if s.signal_dbm is not None]
    ccqs = [s.ccq for s in samples if s.ccq is not None]
    stations_vals = [s.connected_stations for s in samples if s.connected_stations is not None]
    tx_vals = [s.tx_bps for s in samples if s.tx_bps is not None]
    rx_vals = [s.rx_bps for s in samples if s.rx_bps is not None]

    total_downtime = 0
    for o in outages:
        if o.duration_seconds is not None:
            total_downtime += o.duration_seconds
        else:
            started = o.started_at
            if started.tzinfo is None:
                started = started.replace(tzinfo=UTC)
            total_downtime += max(0, int((now - started).total_seconds()))

    return ApStatsResponse(
        range=range,
        summary=ApStatsSummary(
            availability_pct=avail,
            avg_signal_dbm=round(sum(signals) / len(signals), 1) if signals else None,
            min_signal_dbm=round(min(signals), 1) if signals else None,
            avg_ccq=round(sum(ccqs) / len(ccqs), 1) if ccqs else None,
            max_stations=max(stations_vals) if stations_vals else None,
            avg_tx_bps=round(sum(tx_vals) / len(tx_vals), 1) if tx_vals else None,
            avg_rx_bps=round(sum(rx_vals) / len(rx_vals), 1) if rx_vals else None,
            outages_count=len(outages),
            total_downtime_seconds=total_downtime,
        ),
        samples=[
            ApSnmpSampleRead(
                timestamp=s.timestamp,
                reachable=bool(s.reachable),
                signal_dbm=s.signal_dbm,
                noise_dbm=s.noise_dbm,
                ccq=s.ccq,
                tx_rate_mbps=s.tx_rate_mbps,
                rx_rate_mbps=s.rx_rate_mbps,
                connected_stations=s.connected_stations,
                tx_bps=s.tx_bps,
                rx_bps=s.rx_bps,
                cpu_load=s.cpu_load,
            )
            for s in samples
        ],
        outages=[
            ApOutageRead(
                id=o.id,
                started_at=o.started_at,
                ended_at=o.ended_at,
                duration_seconds=o.duration_seconds,
                reason=o.reason,
            )
            for o in outages
        ],
    )


@router.get("/{ap_id}/history", response_model=list[AuditLogRead])
def get_access_point_history(
    ap_id: uuid.UUID, db: DBSession, _: AdminOrTechnician, limit: Annotated[int, Query(ge=1, le=500)] = 100
) -> list[AuditLog]:
    ap = db.get(MapAccessPoint, ap_id)
    if not ap:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="AP no encontrado")
    return (
        db.query(AuditLog)
        .filter(AuditLog.entity_type == "AccessPoint", AuditLog.entity_id == str(ap_id))
        .order_by(desc(AuditLog.created_at))
        .limit(limit)
        .all()
    )


@router.post("/{ap_id}/reactivate", response_model=AccessPointDeviceRead)
def reactivate_access_point(
    ap_id: uuid.UUID, db: DBSession, current_user: AdminOnly
) -> AccessPointDeviceRead:
    ap = db.get(MapAccessPoint, ap_id)
    if not ap:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="AP no encontrado")
    ap.active = True
    db.commit()
    log_event(
        db,
        AuditAction.UPDATE_ACCESS_POINT,
        entity_type="AccessPoint",
        entity_id=ap.id,
        entity_name=ap.name,
        user_id=current_user.id,
        user_name=current_user.name,
        detail=audit_detail("Punto de acceso reactivado", active=True),
    )
    ap = (
        db.query(MapAccessPoint)
        .options(
            selectinload(MapAccessPoint.site),
            selectinload(MapAccessPoint.router),
            selectinload(MapAccessPoint.snmp_status),
        )
        .filter(MapAccessPoint.id == ap.id)
        .one()
    )
    peer_map, connect_map, client_ids_map = _links_context(db, {ap.id})
    return _to_read(ap, peer_map, connect_map, client_ids_map)


@router.delete("/{ap_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_access_point(
    ap_id: uuid.UUID,
    db: DBSession,
    current_user: AdminOnly,
    delete_historical_data: bool = False,
    confirmation: str | None = None,
) -> None:
    """Desactiva un AP por defecto, o lo elimina definitivamente con su historial y enlaces."""
    ap = db.get(MapAccessPoint, ap_id)
    if not ap:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="AP no encontrado")

    if delete_historical_data:
        if (confirmation or "").strip() != ap.name:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f'Para eliminar definitivamente escribe el nombre exacto del AP: "{ap.name}"',
            )
        ap_name = ap.name
        db.query(MapLink).filter(
            ((MapLink.source_type == "ap") & (MapLink.source_id == ap_id))
            | ((MapLink.target_type == "ap") & (MapLink.target_id == ap_id))
        ).delete(synchronize_session=False)
        db.delete(ap)
        db.commit()
        log_event(
            db,
            AuditAction.DELETE_ACCESS_POINT,
            entity_type="AccessPoint",
            entity_id=ap_id,
            entity_name=ap_name,
            user_id=current_user.id,
            user_name=current_user.name,
            detail=audit_detail("Punto de acceso eliminado definitivamente", delete_historical_data=True),
        )
        return

    ap.active = False
    db.commit()
    log_event(
        db,
        AuditAction.DELETE_ACCESS_POINT,
        entity_type="AccessPoint",
        entity_id=ap.id,
        entity_name=ap.name,
        user_id=current_user.id,
        user_name=current_user.name,
        detail=audit_detail("Punto de acceso desactivado", active=False),
    )
