"""
Endpoints de la topología de red, mapa geográfico, lienzo NOC y vistas guardadas.
"""
import asyncio
import json
import urllib.parse
import urllib.request
import uuid
from datetime import UTC, datetime

from fastapi import APIRouter, HTTPException, status
from sqlalchemy.orm import selectinload

from app.core.deps import AdminOnly, AdminOrTechnician, CurrentUser, DBSession
from app.core.redis import redis_client
from app.models.client import Client
from app.models.client_plan import ClientPlan
from app.models.load_balancer import LoadBalancer
from app.models.map_topology import MapAccessPoint, MapLink, MapView
from app.models.router import Router
from app.models.site import Site
from app.schemas.map_topology import (
    AccessPointCreate,
    AccessPointRead,
    AccessPointUpdate,
    ElevationRequest,
    ElevationResponse,
    LinkCreate,
    LinkRead,
    LinkUpdate,
    LocationUpdate,
    MapViewCreate,
    MapViewRead,
    MapViewUpdate,
    NodeRef,
    PtpCreate,
    PtpRead,
    SnapshotAccessPoint,
    SnapshotAlert,
    SnapshotClient,
    SnapshotLink,
    SnapshotLoadBalancer,
    SnapshotRouter,
    SnapshotSite,
    TopologySnapshotRead,
)
from app.services.load_balancer.health import get_cached_load_balancer_status
from app.services.map_coords import resolve_device_coordinates
from app.services.router.health import get_cached_router_status

router = APIRouter(prefix="/map", tags=["map"])

_NODE_MODELS = {
    "load_balancer": LoadBalancer,
    "router": Router,
    "ap": MapAccessPoint,
    "client": Client,
}


def _ap_to_map_read(ap: MapAccessPoint) -> AccessPointRead:
    return AccessPointRead(
        id=ap.id,
        name=ap.name,
        latitude=ap.latitude,
        longitude=ap.longitude,
        role="station" if ap.role == "station" else "ap",
        link_mode="ptp" if ap.link_mode == "ptp" else "ptmp",
        ip=ap.ip,
        frequency_mhz=ap.frequency_mhz,
        channel_width_mhz=ap.channel_width_mhz,
        rotation_deg=ap.rotation_deg or 0,
        beamwidth_deg=ap.beamwidth_deg,
        coverage_radius_m=ap.coverage_radius_m,
        antenna_height_m=ap.antenna_height_m,
        status=ap.snmp_status.status if ap.snmp_status else None,
    )


async def _safe_router_status(router_id: str):
    try:
        return await get_cached_router_status(router_id)
    except Exception:
        return None


async def _safe_lb_status(lb_id: str):
    try:
        return await get_cached_load_balancer_status(lb_id)
    except Exception:
        return None


# ── Snapshot consolidado (Mapa Geográfico + Lienzo de Topología) ─────────────

@router.get("/topology-snapshot", response_model=TopologySnapshotRead)
async def get_topology_snapshot(db: DBSession, _: AdminOrTechnician) -> TopologySnapshotRead:
    """Devuelve en una sola respuesta toda la infraestructura, clientes, enlaces, telemetría y alertas."""
    sites = db.query(Site).order_by(Site.name).all()
    load_balancers = (
        db.query(LoadBalancer)
        .options(selectinload(LoadBalancer.site))
        .filter(LoadBalancer.active.is_(True))
        .order_by(LoadBalancer.name)
        .all()
    )
    routers = (
        db.query(Router)
        .options(selectinload(Router.site))
        .filter(Router.active.is_(True))
        .order_by(Router.name)
        .all()
    )
    aps = (
        db.query(MapAccessPoint)
        .options(selectinload(MapAccessPoint.site), selectinload(MapAccessPoint.snmp_status))
        .filter(MapAccessPoint.active.is_(True))
        .order_by(MapAccessPoint.name)
        .all()
    )
    clients = (
        db.query(Client)
        .options(
            selectinload(Client.router),
            selectinload(Client.static_ip),
            selectinload(Client.connection_status),
            selectinload(Client.client_plans).selectinload(ClientPlan.plan),
        )
        .order_by(Client.full_name)
        .all()
    )
    stored_links = db.query(MapLink).all()

    # Estados en vivo desde Redis en paralelo
    lb_statuses, router_statuses = await asyncio.gather(
        asyncio.gather(*(_safe_lb_status(str(lb.id)) for lb in load_balancers)),
        asyncio.gather(*(_safe_router_status(str(r.id)) for r in routers)),
    )
    device_coords = resolve_device_coordinates(load_balancers, routers, aps)

    # Conteos agregados de clientes por router y por AP
    router_client_total: dict[uuid.UUID, int] = {}
    router_client_active: dict[uuid.UUID, int] = {}
    router_client_suspended: dict[uuid.UUID, int] = {}
    router_client_online: dict[uuid.UUID, int] = {}
    ap_client_total: dict[uuid.UUID, int] = {}

    for c in clients:
        if c.router_id:
            router_client_total[c.router_id] = router_client_total.get(c.router_id, 0) + 1
            if c.active:
                router_client_active[c.router_id] = router_client_active.get(c.router_id, 0) + 1
            else:
                router_client_suspended[c.router_id] = router_client_suspended.get(c.router_id, 0) + 1
            if c.connection_status and c.connection_status.online:
                router_client_online[c.router_id] = router_client_online.get(c.router_id, 0) + 1
        if c.access_point_id:
            ap_client_total[c.access_point_id] = ap_client_total.get(c.access_point_id, 0) + 1

    alerts: list[SnapshotAlert] = []

    lb_items: list[SnapshotLoadBalancer] = []
    lb_ids: set[uuid.UUID] = set()
    for lb, cached in zip(load_balancers, lb_statuses, strict=False):
        lb_ids.add(lb.id)
        st = cached.status if cached else "unknown"
        wan_links = lb.wan_links if isinstance(lb.wan_links, list) else []
        lan_links = lb.lan_links if isinstance(lb.lan_links, list) else []
        lb_coords = device_coords.get(f"load_balancer:{lb.id}")
        lb_items.append(
            SnapshotLoadBalancer(
                id=lb.id,
                name=lb.name,
                ip=lb.ip,
                lan_ip=lb.effective_lan_ip,
                hw_model=lb.hw_model,
                algorithm=lb.algorithm or "pcc",
                status=st,
                uptime=cached.uptime if cached else None,
                latitude=lb_coords[0] if lb_coords else None,
                longitude=lb_coords[1] if lb_coords else None,
                site_id=lb.site_id,
                site_name=lb.site_name,
                wan_count=len(wan_links),
                lan_count=len(lan_links),
                wan_links=wan_links,
                lan_links=lan_links,
            )
        )
        if st in ("offline", "tunnel_down", "no_internet"):
            alerts.append(
                SnapshotAlert(
                    code=f"lb_offline:{lb.id}",
                    severity="critical",
                    node_key=f"load_balancer:{lb.id}",
                    node_name=lb.name,
                    message=(
                        "Balanceador sin salida a Internet"
                        if st == "no_internet"
                        else "Balanceador fuera de línea"
                        if st == "offline"
                        else "Túnel del balanceador caído"
                    ),
                )
            )
        elif st == "degraded":
            alerts.append(
                SnapshotAlert(
                    code=f"lb_degraded:{lb.id}",
                    severity="warning",
                    node_key=f"load_balancer:{lb.id}",
                    node_name=lb.name,
                    message="Balanceador en estado degradado",
                )
            )

    router_items: list[SnapshotRouter] = []
    router_ids: set[uuid.UUID] = set()
    for r, cached in zip(routers, router_statuses, strict=False):
        router_ids.add(r.id)
        st = cached.status if cached else "unknown"
        r_coords = device_coords.get(f"router:{r.id}")
        router_items.append(
            SnapshotRouter(
                id=r.id,
                name=r.name,
                ip=r.ip,
                lan_ip=r.effective_lan_ip,
                hw_model=r.hw_model,
                status=st,
                uptime=cached.uptime if cached else None,
                ros_version=cached.ros_version if cached else None,
                latitude=r_coords[0] if r_coords else None,
                longitude=r_coords[1] if r_coords else None,
                site_id=r.site_id,
                site_name=r.site_name,
                uplink_type=r.uplink_type,
                uplink_id=r.uplink_id,
                client_count=router_client_total.get(r.id, 0),
                active_client_count=router_client_active.get(r.id, 0),
                suspended_client_count=router_client_suspended.get(r.id, 0),
                online_client_count=router_client_online.get(r.id, 0),
            )
        )
        if st in ("offline", "tunnel_down", "no_internet"):
            alerts.append(
                SnapshotAlert(
                    code=f"router_offline:{r.id}",
                    severity="critical",
                    node_key=f"router:{r.id}",
                    node_name=r.name,
                    message=(
                        "Router sin salida a Internet"
                        if st == "no_internet"
                        else "Router fuera de línea"
                        if st == "offline"
                        else "Túnel del router caído"
                    ),
                )
            )
        elif st == "degraded":
            alerts.append(
                SnapshotAlert(
                    code=f"router_degraded:{r.id}",
                    severity="warning",
                    node_key=f"router:{r.id}",
                    node_name=r.name,
                    message="Router en estado degradado",
                )
            )

    ap_items: list[SnapshotAccessPoint] = []
    ap_ids: set[uuid.UUID] = set()
    for ap in aps:
        ap_ids.add(ap.id)
        st_row = ap.snmp_status
        st = st_row.status if st_row and st_row.status else "unknown"
        signal = st_row.signal_dbm if st_row else None
        ccq = st_row.ccq if st_row else None
        ap_coords = device_coords.get(f"ap:{ap.id}")
        ap_items.append(
            SnapshotAccessPoint(
                id=ap.id,
                name=ap.name,
                role="station" if ap.role == "station" else "ap",
                link_mode="ptp" if ap.link_mode == "ptp" else "ptmp",
                ip=ap.ip,
                vendor=ap.vendor,
                model=ap.model,
                ssid=ap.ssid or (st_row.ssid_detected if st_row else None),
                frequency_mhz=ap.frequency_mhz or (st_row.frequency_mhz if st_row else None),
                channel_width_mhz=ap.channel_width_mhz or (st_row.channel_width_mhz if st_row else None),
                rotation_deg=ap.rotation_deg or 0,
                beamwidth_deg=ap.beamwidth_deg,
                coverage_radius_m=ap.coverage_radius_m,
                antenna_height_m=ap.antenna_height_m,
                latitude=ap_coords[0] if ap_coords else None,
                longitude=ap_coords[1] if ap_coords else None,
                site_id=ap.site_id,
                site_name=ap.site_name,
                router_id=ap.router_id,
                status=st,
                reachable=bool(st_row.reachable) if st_row else False,
                signal_dbm=signal,
                noise_dbm=st_row.noise_dbm if st_row else None,
                ccq=ccq,
                tx_rate_mbps=st_row.tx_rate_mbps if st_row else None,
                rx_rate_mbps=st_row.rx_rate_mbps if st_row else None,
                tx_bps=st_row.tx_bps if st_row else None,
                rx_bps=st_row.rx_bps if st_row else None,
                connected_stations=st_row.connected_stations if st_row else None,
                uptime_seconds=st_row.uptime_seconds if st_row else None,
                cpu_load=st_row.cpu_load if st_row else None,
                error=st_row.error if st_row else None,
                client_count=ap_client_total.get(ap.id, 0),
            )
        )
        if st == "offline":
            alerts.append(
                SnapshotAlert(
                    code=f"ap_offline:{ap.id}",
                    severity="critical",
                    node_key=f"ap:{ap.id}",
                    node_name=ap.name,
                    message="AP / Estación fuera de línea",
                )
            )
        elif st == "degraded":
            alerts.append(
                SnapshotAlert(
                    code=f"ap_degraded:{ap.id}",
                    severity="warning",
                    node_key=f"ap:{ap.id}",
                    node_name=ap.name,
                    message="AP / Estación en estado degradado",
                )
            )
        elif signal is not None and signal < -78:
            alerts.append(
                SnapshotAlert(
                    code=f"ap_weak_signal:{ap.id}",
                    severity="warning",
                    node_key=f"ap:{ap.id}",
                    node_name=ap.name,
                    message=f"Señal débil ({signal:.0f} dBm)",
                )
            )
        elif ccq is not None and ccq < 75:
            alerts.append(
                SnapshotAlert(
                    code=f"ap_low_ccq:{ap.id}",
                    severity="warning",
                    node_key=f"ap:{ap.id}",
                    node_name=ap.name,
                    message=f"CCQ bajo ({ccq:.0f}%)",
                )
            )

    client_items: list[SnapshotClient] = []
    client_ids: set[uuid.UUID] = set()
    for c in clients:
        client_ids.add(c.id)
        active_plan = next((cp.plan.name for cp in c.client_plans if cp.estado == "activo" and cp.plan), None)
        ip = c.static_ip.ip if c.static_ip else (c.connection_status.ip_detected if c.connection_status else None)
        client_items.append(
            SnapshotClient(
                id=c.id,
                full_name=c.full_name,
                cedula=c.cedula,
                phone=c.phone,
                medium=c.medium or "unspecified",
                access_method=c.access_method or "static",
                active=bool(c.active),
                connection_online=c.connection_status.online if c.connection_status else None,
                latency_ms=c.connection_status.latency_ms if c.connection_status else None,
                scheduled_suspension=c.scheduled_suspension,
                scheduled_reactivation=c.scheduled_reactivation,
                latitude=c.latitude,
                longitude=c.longitude,
                router_id=c.router_id,
                access_point_id=c.access_point_id,
                site_id=c.router.site_id if c.router else None,
                plan_name=active_plan,
                ip=ip,
            )
        )

    # Enlaces guardados + enlaces derivados sin duplicados
    valid_ids = {
        "load_balancer": lb_ids,
        "router": router_ids,
        "ap": ap_ids,
        "client": client_ids,
    }

    def _pair_key(t1: str, id1: uuid.UUID, t2: str, id2: uuid.UUID) -> tuple[tuple[str, str], tuple[str, str]]:
        a, b = (t1, str(id1)), (t2, str(id2))
        return (a, b) if a <= b else (b, a)

    seen_pairs: set[tuple[tuple[str, str], tuple[str, str]]] = set()
    linked_clients: set[uuid.UUID] = set()
    ap_has_upstream: set[uuid.UUID] = set()
    links_out: list[SnapshotLink] = []

    for link in stored_links:
        if link.source_type not in valid_ids or link.target_type not in valid_ids:
            continue
        if link.source_id not in valid_ids[link.source_type] or link.target_id not in valid_ids[link.target_type]:
            continue
        pk = _pair_key(link.source_type, link.source_id, link.target_type, link.target_id)
        seen_pairs.add(pk)
        if link.source_type == "client":
            linked_clients.add(link.source_id)
        if link.target_type == "client":
            linked_clients.add(link.target_id)
        if link.target_type == "ap" and link.source_type in ("router", "load_balancer", "ap"):
            ap_has_upstream.add(link.target_id)
        if link.kind == "ptp" and link.source_type == "ap" and link.target_type == "ap":
            ap_has_upstream.add(link.target_id)
        links_out.append(
            SnapshotLink(
                id=str(link.id),
                kind=link.kind if link.kind in ("ptp", "ap", "uplink", "fiber", "ethernet") else "ap",
                source_type=link.source_type,
                source_id=link.source_id,
                target_type=link.target_type,
                target_id=link.target_id,
                label=link.label,
                derived=False,
                metadata_json=link.metadata_json,
            )
        )

    # 1. Uplinks de Routers (load_balancer -> router o router -> router)
    for r in routers:
        if r.uplink_type in ("load_balancer", "router") and r.uplink_id:
            if r.uplink_id in valid_ids[r.uplink_type] and not (r.uplink_type == "router" and r.uplink_id == r.id):
                pk = _pair_key(r.uplink_type, r.uplink_id, "router", r.id)
                if pk not in seen_pairs:
                    seen_pairs.add(pk)
                    links_out.append(
                        SnapshotLink(
                            id=f"derived:uplink:{r.uplink_type}:{r.uplink_id}:router:{r.id}",
                            kind="uplink",
                            source_type=r.uplink_type,
                            source_id=r.uplink_id,
                            target_type="router",
                            target_id=r.id,
                            derived=True,
                        )
                    )

    # 2. Router -> AP (cuando ap.router_id está definido y el AP no tiene enlace upstream explícito)
    for ap in aps:
        if ap.router_id and ap.router_id in router_ids and ap.id not in ap_has_upstream:
            pk = _pair_key("router", ap.router_id, "ap", ap.id)
            if pk not in seen_pairs:
                seen_pairs.add(pk)
                links_out.append(
                    SnapshotLink(
                        id=f"derived:router-ap:{ap.router_id}:{ap.id}",
                        kind="ap",
                        source_type="router",
                        source_id=ap.router_id,
                        target_type="ap",
                        target_id=ap.id,
                        derived=True,
                    )
                )

    # 3. AP -> Client o Router -> Client (para clientes sin enlace explícito)
    for c in clients:
        if c.id in linked_clients:
            continue
        if c.access_point_id and c.access_point_id in ap_ids:
            pk = _pair_key("ap", c.access_point_id, "client", c.id)
            if pk not in seen_pairs:
                seen_pairs.add(pk)
                links_out.append(
                    SnapshotLink(
                        id=f"derived:ap-client:{c.access_point_id}:{c.id}",
                        kind="ap",
                        source_type="ap",
                        source_id=c.access_point_id,
                        target_type="client",
                        target_id=c.id,
                        derived=True,
                    )
                )
        elif c.router_id and c.router_id in router_ids:
            pk = _pair_key("router", c.router_id, "client", c.id)
            if pk not in seen_pairs:
                seen_pairs.add(pk)
                links_out.append(
                    SnapshotLink(
                        id=f"derived:router-client:{c.router_id}:{c.id}",
                        kind="fiber" if c.medium == "fiber" else "ap",
                        source_type="router",
                        source_id=c.router_id,
                        target_type="client",
                        target_id=c.id,
                        derived=True,
                    )
                )

    return TopologySnapshotRead(
        generated_at=datetime.now(UTC),
        sites=[SnapshotSite(id=s.id, name=s.name, latitude=s.latitude, longitude=s.longitude) for s in sites],
        load_balancers=lb_items,
        routers=router_items,
        access_points=ap_items,
        clients=client_items,
        links=links_out,
        alerts=alerts,
    )


# ── Access Points & PtP ──────────────────────────────────────────────────────

@router.get("/access-points", response_model=list[AccessPointRead])
def list_access_points(db: DBSession, _: AdminOrTechnician) -> list[AccessPointRead]:
    aps = (
        db.query(MapAccessPoint)
        .options(selectinload(MapAccessPoint.snmp_status))
        .filter(
            MapAccessPoint.active.is_(True),
            MapAccessPoint.latitude.isnot(None),
            MapAccessPoint.longitude.isnot(None),
        )
        .order_by(MapAccessPoint.name)
        .all()
    )
    return [_ap_to_map_read(ap) for ap in aps]


def _check_node(db, ref: NodeRef) -> None:
    if not db.get(_NODE_MODELS[ref.type], ref.id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Nodo no encontrado ({ref.type})")


@router.post("/access-points", response_model=AccessPointRead, status_code=status.HTTP_201_CREATED)
def create_access_point(payload: AccessPointCreate, db: DBSession, _: AdminOrTechnician) -> MapAccessPoint:
    if payload.connect_to:
        _check_node(db, payload.connect_to)
    ap = MapAccessPoint(
        name=payload.name.strip(),
        latitude=payload.latitude,
        longitude=payload.longitude,
        link_mode="ptmp",
        ip=(payload.ip or "").strip() or None,
        frequency_mhz=payload.frequency_mhz,
        channel_width_mhz=payload.channel_width_mhz,
        rotation_deg=payload.rotation_deg or 0,
        beamwidth_deg=payload.beamwidth_deg,
        coverage_radius_m=payload.coverage_radius_m,
        antenna_height_m=payload.antenna_height_m,
        router_id=payload.connect_to.id if payload.connect_to and payload.connect_to.type == "router" else None,
    )
    db.add(ap)
    db.flush()
    if payload.connect_to:
        db.add(
            MapLink(
                kind="ap",
                source_type=payload.connect_to.type,
                source_id=payload.connect_to.id,
                target_type="ap",
                target_id=ap.id,
            )
        )
    db.commit()
    db.refresh(ap)
    return ap


@router.post("/ptp", response_model=PtpRead, status_code=status.HTTP_201_CREATED)
def create_ptp(payload: PtpCreate, db: DBSession, _: AdminOrTechnician) -> dict:
    """Crea de una vez el AP, la antena estación y el enlace PtP entre ambos."""
    if payload.connect_to:
        _check_node(db, payload.connect_to)
    ap = MapAccessPoint(
        name=payload.ap.name.strip(),
        latitude=payload.ap.latitude,
        longitude=payload.ap.longitude,
        role="ap",
        link_mode="ptp",
        ip=(payload.ap.ip or "").strip() or None,
        frequency_mhz=payload.frequency_mhz,
        channel_width_mhz=payload.channel_width_mhz,
        antenna_height_m=payload.ap.antenna_height_m,
        router_id=payload.connect_to.id if payload.connect_to and payload.connect_to.type == "router" else None,
    )
    station = MapAccessPoint(
        name=payload.station.name.strip(),
        latitude=payload.station.latitude,
        longitude=payload.station.longitude,
        role="station",
        link_mode="ptp",
        ip=(payload.station.ip or "").strip() or None,
        frequency_mhz=payload.frequency_mhz,
        channel_width_mhz=payload.channel_width_mhz,
        antenna_height_m=payload.station.antenna_height_m,
    )
    db.add_all([ap, station])
    db.flush()
    link = MapLink(kind="ptp", source_type="ap", source_id=ap.id, target_type="ap", target_id=station.id)
    db.add(link)
    if payload.connect_to:
        db.add(
            MapLink(
                kind="ap",
                source_type=payload.connect_to.type,
                source_id=payload.connect_to.id,
                target_type="ap",
                target_id=ap.id,
            )
        )
    db.commit()
    for obj in (ap, station, link):
        db.refresh(obj)
    return {"ap": ap, "station": station, "link": link}


@router.put("/access-points/{ap_id}", response_model=AccessPointRead)
def update_access_point(
    ap_id: uuid.UUID, payload: AccessPointUpdate, db: DBSession, _: AdminOrTechnician
) -> MapAccessPoint:
    ap = db.get(MapAccessPoint, ap_id)
    if not ap:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="AP no encontrado")
    if payload.name is not None:
        ap.name = payload.name.strip()
    if payload.latitude is not None:
        ap.latitude = payload.latitude
    if payload.longitude is not None:
        ap.longitude = payload.longitude
    if "ip" in payload.model_fields_set:
        ap.ip = (payload.ip or "").strip() or None
    if "frequency_mhz" in payload.model_fields_set:
        ap.frequency_mhz = payload.frequency_mhz
    if "channel_width_mhz" in payload.model_fields_set:
        ap.channel_width_mhz = payload.channel_width_mhz
    if payload.rotation_deg is not None:
        ap.rotation_deg = payload.rotation_deg
    if "beamwidth_deg" in payload.model_fields_set:
        ap.beamwidth_deg = payload.beamwidth_deg
    if "coverage_radius_m" in payload.model_fields_set:
        ap.coverage_radius_m = payload.coverage_radius_m
    if "antenna_height_m" in payload.model_fields_set:
        ap.antenna_height_m = payload.antenna_height_m
    db.commit()
    db.refresh(ap)
    return ap


@router.delete("/access-points/{ap_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_access_point(ap_id: uuid.UUID, db: DBSession, _: AdminOrTechnician) -> None:
    ap = db.get(MapAccessPoint, ap_id)
    if not ap:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="AP no encontrado")
    db.query(MapLink).filter(
        ((MapLink.source_type == "ap") & (MapLink.source_id == ap_id))
        | ((MapLink.target_type == "ap") & (MapLink.target_id == ap_id))
    ).delete(synchronize_session=False)
    db.delete(ap)
    db.commit()


# ── Links CRUD & sincronización bidireccional ────────────────────────────────

@router.get("/links", response_model=list[LinkRead])
def list_links(db: DBSession, _: AdminOrTechnician) -> list:
    return db.query(MapLink).all()


def _validate_endpoints(
    db, link_id: uuid.UUID | None, st: str, sid: uuid.UUID, tt: str, tid: uuid.UUID
) -> None:
    if st == tt and sid == tid:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Un nodo no puede enlazarse consigo mismo"
        )
    for node_type, node_id in ((st, sid), (tt, tid)):
        if not db.get(_NODE_MODELS[node_type], node_id):
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND, detail=f"Nodo no encontrado ({node_type})"
            )
    query = db.query(MapLink).filter(
        (
            (MapLink.source_type == st)
            & (MapLink.source_id == sid)
            & (MapLink.target_type == tt)
            & (MapLink.target_id == tid)
        )
        | (
            (MapLink.source_type == tt)
            & (MapLink.source_id == tid)
            & (MapLink.target_type == st)
            & (MapLink.target_id == sid)
        )
    )
    if link_id is not None:
        query = query.filter(MapLink.id != link_id)
    if query.first():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Ya existe un enlace entre esos nodos"
        )


def _sync_relations_from_link(
    db,
    st: str,
    sid: uuid.UUID,
    tt: str,
    tid: uuid.UUID,
    kind: str,
    *,
    clear: bool = False,
) -> None:
    """Mantiene alineadas las relaciones de BD (`Client.access_point_id`, `MapAccessPoint.router_id`, `Router.uplink_*`)."""
    # 1. AP <-> Client
    if {st, tt} == {"ap", "client"}:
        ap_id, client_id = (sid, tid) if st == "ap" else (tid, sid)
        client = db.get(Client, client_id)
        if client:
            if clear:
                if client.access_point_id == ap_id:
                    client.access_point_id = None
            else:
                client.access_point_id = ap_id
        return

    # 2. Router <-> AP
    if {st, tt} == {"router", "ap"}:
        router_id, ap_id = (sid, tid) if st == "router" else (tid, sid)
        ap = db.get(MapAccessPoint, ap_id)
        if ap:
            if clear:
                if ap.router_id == router_id:
                    ap.router_id = None
            else:
                ap.router_id = router_id
        return

    # 3. LoadBalancer -> Router (o Router -> Router con kind == 'uplink')
    if st == "load_balancer" and tt == "router":
        r = db.get(Router, tid)
        if r:
            if clear:
                if r.uplink_type == "load_balancer" and r.uplink_id == sid:
                    r.uplink_type = None
                    r.uplink_id = None
            else:
                r.uplink_type = "load_balancer"
                r.uplink_id = sid
    elif st == "router" and tt == "load_balancer":
        r = db.get(Router, sid)
        if r:
            if clear:
                if r.uplink_type == "load_balancer" and r.uplink_id == tid:
                    r.uplink_type = None
                    r.uplink_id = None
            else:
                r.uplink_type = "load_balancer"
                r.uplink_id = tid
    elif st == "router" and tt == "router" and kind == "uplink":
        r = db.get(Router, tid)
        if r:
            if clear:
                if r.uplink_type == "router" and r.uplink_id == sid:
                    r.uplink_type = None
                    r.uplink_id = None
            else:
                r.uplink_type = "router"
                r.uplink_id = sid


@router.post("/links", response_model=LinkRead, status_code=status.HTTP_201_CREATED)
def create_link(payload: LinkCreate, db: DBSession, _: AdminOrTechnician) -> MapLink:
    _validate_endpoints(db, None, payload.source_type, payload.source_id, payload.target_type, payload.target_id)
    link = MapLink(**payload.model_dump())
    db.add(link)
    _sync_relations_from_link(
        db, link.source_type, link.source_id, link.target_type, link.target_id, link.kind
    )
    db.commit()
    db.refresh(link)
    return link


@router.put("/links/{link_id}", response_model=LinkRead)
def update_link(link_id: uuid.UUID, payload: LinkUpdate, db: DBSession, _: AdminOrTechnician) -> MapLink:
    link = db.get(MapLink, link_id)
    if not link:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Enlace no encontrado")
    if (payload.source_type is None) != (payload.source_id is None) or (payload.target_type is None) != (
        payload.target_id is None
    ):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="El tipo y el id del nodo van juntos"
        )
    old = (link.source_type, link.source_id, link.target_type, link.target_id, link.kind)
    st = payload.source_type or link.source_type
    sid = payload.source_id or link.source_id
    tt = payload.target_type or link.target_type
    tid = payload.target_id or link.target_id
    new_kind = payload.kind or link.kind
    _validate_endpoints(db, link.id, st, sid, tt, tid)
    _sync_relations_from_link(db, *old, clear=True)
    link.source_type, link.source_id, link.target_type, link.target_id = st, sid, tt, tid
    link.kind = new_kind
    if "label" in payload.model_fields_set:
        link.label = (payload.label or "").strip() or None
    if "metadata_json" in payload.model_fields_set:
        link.metadata_json = payload.metadata_json
    _sync_relations_from_link(db, st, sid, tt, tid, new_kind)
    db.commit()
    db.refresh(link)
    return link


@router.delete("/links/{link_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_link(link_id: uuid.UUID, db: DBSession, _: AdminOrTechnician) -> None:
    link = db.get(MapLink, link_id)
    if not link:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Enlace no encontrado")
    _sync_relations_from_link(
        db, link.source_type, link.source_id, link.target_type, link.target_id, link.kind, clear=True
    )
    db.delete(link)
    db.commit()


# ── Actualización rápida de coordenadas geográficas ──────────────────────────

@router.put("/locations/client/{client_id}", status_code=status.HTTP_204_NO_CONTENT)
def update_client_location(
    client_id: uuid.UUID, payload: LocationUpdate, db: DBSession, _: AdminOrTechnician
) -> None:
    """Mueve un cliente en el mapa: solo cambia sus coordenadas (sin tocar router ni facturación)."""
    client = db.get(Client, client_id)
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")
    client.latitude = payload.latitude
    client.longitude = payload.longitude
    db.commit()


@router.put("/locations/router/{router_id}", status_code=status.HTTP_204_NO_CONTENT)
def update_router_location(
    router_id: uuid.UUID, payload: LocationUpdate, db: DBSession, _: AdminOnly
) -> None:
    """Mueve un router en el mapa: solo cambia sus coordenadas (sin sincronizar con el equipo)."""
    r = db.get(Router, router_id)
    if not r:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Router no encontrado")
    r.latitude = payload.latitude
    r.longitude = payload.longitude
    db.commit()


@router.put("/locations/load_balancer/{lb_id}", status_code=status.HTTP_204_NO_CONTENT)
def update_load_balancer_location(
    lb_id: uuid.UUID, payload: LocationUpdate, db: DBSession, _: AdminOnly
) -> None:
    """Mueve un balanceador en el mapa: solo cambia sus coordenadas."""
    lb = db.get(LoadBalancer, lb_id)
    if not lb:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Balanceador no encontrado")
    lb.latitude = payload.latitude
    lb.longitude = payload.longitude
    db.commit()


# ── Vistas y presentaciones guardadas ────────────────────────────────────────

@router.get("/views", response_model=list[MapViewRead])
def list_map_views(db: DBSession, _: AdminOrTechnician) -> list[MapView]:
    return (
        db.query(MapView)
        .order_by(MapView.is_default.desc(), MapView.updated_at.desc(), MapView.name.asc())
        .all()
    )


@router.post("/views", response_model=MapViewRead, status_code=status.HTTP_201_CREATED)
def create_map_view(
    payload: MapViewCreate, db: DBSession, current_user: CurrentUser, _: AdminOrTechnician
) -> MapView:
    if payload.is_default:
        db.query(MapView).filter(MapView.is_default.is_(True)).update({"is_default": False})
    view = MapView(
        name=payload.name.strip(),
        description=(payload.description or "").strip() or None,
        is_default=payload.is_default,
        view_mode=payload.view_mode,
        map_style=payload.map_style,
        filters=payload.filters,
        viewport=payload.viewport,
        node_positions=payload.node_positions,
        included_nodes=payload.included_nodes,
        annotations=payload.annotations,
        created_by_id=current_user.id,
    )
    db.add(view)
    db.commit()
    db.refresh(view)
    return view


@router.put("/views/{view_id}", response_model=MapViewRead)
def update_map_view(
    view_id: uuid.UUID, payload: MapViewUpdate, db: DBSession, _: AdminOrTechnician
) -> MapView:
    view = db.get(MapView, view_id)
    if not view:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Vista no encontrada")
    if payload.is_default is True:
        db.query(MapView).filter(MapView.id != view_id, MapView.is_default.is_(True)).update(
            {"is_default": False}
        )
    if payload.name is not None:
        view.name = payload.name.strip()
    if "description" in payload.model_fields_set:
        view.description = (payload.description or "").strip() or None
    if payload.is_default is not None:
        view.is_default = payload.is_default
    if payload.view_mode is not None:
        view.view_mode = payload.view_mode
    if payload.map_style is not None:
        view.map_style = payload.map_style
    for field in ("filters", "viewport", "node_positions", "included_nodes", "annotations"):
        if field in payload.model_fields_set:
            setattr(view, field, getattr(payload, field))
    db.commit()
    db.refresh(view)
    return view


@router.delete("/views/{view_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_map_view(view_id: uuid.UUID, db: DBSession, _: AdminOrTechnician) -> None:
    view = db.get(MapView, view_id)
    if not view:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Vista no encontrada")
    db.delete(view)
    db.commit()


# ── Perfil de elevación de terreno (Open-Meteo Elevation, sin API key) ───────

_ELEVATION_BATCH = 90
_ELEVATION_TTL_SECONDS = 86400 * 7  # 7 días (el relieve no cambia)


def _fetch_open_meteo_batch(coords: list[tuple[float, float]]) -> list[float]:
    lats = ",".join(f"{lat:.5f}" for lat, _ in coords)
    lngs = ",".join(f"{lng:.5f}" for _, lng in coords)
    url = f"https://api.open-meteo.com/v1/elevation?latitude={urllib.parse.quote(lats)}&longitude={urllib.parse.quote(lngs)}"
    req = urllib.request.Request(url, headers={"User-Agent": "ISPSETUP-Map/1.0"})
    with urllib.request.urlopen(req, timeout=6) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    raw = data.get("elevation") or []
    return [float(v) if v is not None else 0.0 for v in raw]


@router.post("/elevation", response_model=ElevationResponse)
async def get_terrain_elevation(payload: ElevationRequest, _: AdminOrTechnician) -> ElevationResponse:
    """Devuelve elevaciones (msnm) para un perfil de enlace o malla de cobertura usando Open-Meteo."""
    pts = [(p.latitude, p.longitude) for p in payload.points]
    keys = [f"map:elev:{lat:.4f}:{lng:.4f}" for lat, lng in pts]
    results: list[float | None] = [None] * len(pts)

    # 1. Leer de Redis si está disponible
    try:
        cached_vals = await redis_client.mget(keys)
        if cached_vals:
            for idx, val in enumerate(cached_vals):
                if val is not None:
                    results[idx] = float(val)
    except Exception:
        pass

    missing_indices = [i for i, v in enumerate(results) if v is None]
    if not missing_indices:
        return ElevationResponse(elevations=[v or 0.0 for v in results], source="cache")

    # 2. Consultar Open-Meteo en lotes (máx. 90 puntos por petición)
    source: str = "open-meteo"
    fetched_pairs: dict[str, str] = {}
    try:
        batches = [
            missing_indices[i : i + _ELEVATION_BATCH]
            for i in range(0, len(missing_indices), _ELEVATION_BATCH)
        ]
        batch_outputs = await asyncio.gather(
            *(asyncio.to_thread(_fetch_open_meteo_batch, [pts[idx] for idx in b]) for b in batches)
        )
        for batch_idxs, elevs in zip(batches, batch_outputs, strict=False):
            for idx, elev in zip(batch_idxs, elevs, strict=False):
                results[idx] = elev
                fetched_pairs[keys[idx]] = f"{elev:.2f}"
    except Exception:
        source = "fallback"

    # 3. Guardar en caché los nuevos valores
    if fetched_pairs:
        try:
            pipe = redis_client.pipeline()
            for k, v in fetched_pairs.items():
                pipe.setex(k, _ELEVATION_TTL_SECONDS, v)
            await pipe.execute()
        except Exception:
            pass

    return ElevationResponse(
        elevations=[float(v) if v is not None else 0.0 for v in results],
        source="open-meteo" if source == "open-meteo" else "fallback",
    )
