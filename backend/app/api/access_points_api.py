"""
Endpoints para Dispositivos → APs (PtP y PtMP): gestión, monitoreo SNMP bajo demanda,
estadísticas históricas, caídas, reactivación y eliminación (unificados con Mapas → Radio).
"""
import asyncio
import ipaddress
import uuid
from datetime import UTC, datetime, timedelta
from typing import Annotated

from fastapi import APIRouter, HTTPException, Query, status
from sqlalchemy import desc
from sqlalchemy.orm import selectinload

from app.core.deps import AdminOnly, AdminOrTechnician, DBSession
from app.core.security import decrypt_secret, encrypt_secret
from app.models.ap_monitoring import AccessPointOutage, AccessPointSnmpSample, AccessPointSnmpStatus
from app.models.audit_log import AuditLog
from app.models.client import Client
from app.models.client_inventory import ClientInventoryItem
from app.models.client_status import ClientStatus
from app.models.equipment_snmp import EquipmentSnmpStatus
from app.models.map_topology import MapAccessPoint, MapLink
from app.models.router import Router
from app.models.site import Site
from app.models.static_ip import StaticIP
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
    ApProbeRequest,
    ApProbeResponse,
    ApSnmpSampleRead,
    ApStationBulkLinkResult,
    ApStationClientMatch,
    ApStationLinkRequest,
    ApStationRead,
    ApStatsResponse,
    ApStatsSummary,
    LinkMode,
    PtpDeviceCreate,
    PtpDeviceEndCreate,
    PtpDeviceRead,
    StationIpSource,
    StationLinkStatus,
    StatsRange,
)
from app.schemas.audit_log import AuditLogRead
from app.schemas.map_topology import NodeRef
from app.services.audit_service import AuditAction, audit_detail, changed_fields, log_event
from app.services.snmp import ap_store
from app.services.snmp.ap import ApSnmpClient, tcp_probe

router = APIRouter(prefix="/access-points", tags=["access-points"])

_NODE_MODELS = {"router": Router, "ap": MapAccessPoint, "client": Client}
_RANGE_DELTA: dict[StatsRange, timedelta] = {
    "1h": timedelta(hours=1),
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
        beamwidth_deg=ap.beamwidth_deg,
        coverage_radius_m=ap.coverage_radius_m,
        antenna_height_m=ap.antenna_height_m,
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


_IP_SOURCE_PRIORITY: dict[StationIpSource, int] = {
    "static_ip": 0,
    "equipment": 1,
    "detected": 2,
}


def _normalize_station_ip(raw: str | None) -> str | None:
    val = (raw or "").strip()
    if not val:
        return None
    try:
        addr = ipaddress.ip_address(val)
    except ValueError:
        return None
    if addr.is_unspecified or addr.is_loopback:
        return None
    return str(addr)


def _sync_client_ap_link(db, client_id: uuid.UUID, ap_id: uuid.UUID | None) -> None:
    """Mantiene sincronizado el enlace en MapLink (ap -> client) con `Client.access_point_id`."""
    existing_links = (
        db.query(MapLink)
        .filter(
            ((MapLink.source_type == "ap") & (MapLink.target_type == "client") & (MapLink.target_id == client_id))
            | ((MapLink.target_type == "ap") & (MapLink.source_type == "client") & (MapLink.source_id == client_id))
        )
        .all()
    )
    already_linked = False
    for link in existing_links:
        link_ap_id = link.source_id if link.source_type == "ap" else link.target_id
        if ap_id is not None and link_ap_id == ap_id and not already_linked:
            already_linked = True
        else:
            db.delete(link)
    if ap_id is not None and not already_linked:
        db.add(MapLink(
            kind="ap",
            source_type="ap",
            source_id=ap_id,
            target_type="client",
            target_id=client_id,
        ))


def _client_associated_aps(
    db, clients: list[Client]
) -> tuple[dict[uuid.UUID, uuid.UUID], dict[uuid.UUID, str]]:
    """Devuelve `(ap_id_por_cliente, nombre_ap_por_id)` considerando `Client.access_point_id` y `MapLink`."""
    if not clients:
        return {}, {}
    client_ids = {c.id for c in clients}
    ap_by_client: dict[uuid.UUID, uuid.UUID] = {}
    ap_names: dict[uuid.UUID, str] = {}

    for c in clients:
        if c.access_point_id is not None:
            ap_by_client[c.id] = c.access_point_id
            if c.access_point is not None:
                ap_names[c.access_point_id] = c.access_point.name

    links = (
        db.query(MapLink)
        .filter(
            ((MapLink.source_type == "ap") & (MapLink.target_type == "client") & (MapLink.target_id.in_(client_ids)))
            | ((MapLink.target_type == "ap") & (MapLink.source_type == "client") & (MapLink.source_id.in_(client_ids)))
        )
        .all()
    )
    for link in links:
        cid, aid = (link.target_id, link.source_id) if link.source_type == "ap" else (link.source_id, link.target_id)
        ap_by_client.setdefault(cid, aid)

    missing_ap_ids = {aid for aid in ap_by_client.values() if aid not in ap_names}
    if missing_ap_ids:
        for aid, name in (
            db.query(MapAccessPoint.id, MapAccessPoint.name)
            .filter(MapAccessPoint.id.in_(missing_ap_ids))
            .all()
        ):
            ap_names[aid] = name

    return ap_by_client, ap_names


def _client_ips_set(client: Client) -> set[str]:
    """Recopila todas las IPs válidas asociadas a un cliente (IP estática, equipos y IP detectada)."""
    ips: set[str] = set()
    if client.static_ip and client.static_ip.ip:
        norm = _normalize_station_ip(client.static_ip.ip)
        if norm:
            ips.add(norm)
    for assignment in client.inventory_items or []:
        if not assignment.uses_client_ip and assignment.ip_address:
            norm = _normalize_station_ip(assignment.ip_address)
            if norm:
                ips.add(norm)
    if client.connection_status and client.connection_status.ip_detected:
        norm = _normalize_station_ip(client.connection_status.ip_detected)
        if norm:
            ips.add(norm)
    return ips


def _build_stations_with_matches(db, ap: MapAccessPoint, stations_raw: list) -> list[ApStationRead]:
    """Enriquece cada estación SNMP con coincidencia de cliente por IP y estado de asociación."""
    dict_rows = [s for s in stations_raw if isinstance(s, dict)]
    if not dict_rows:
        return []

    station_ips: set[str] = set()
    for s in dict_rows:
        norm = _normalize_station_ip(s.get("ip"))
        if norm:
            station_ips.add(norm)

    candidates_by_ip: dict[str, list[tuple[uuid.UUID, StationIpSource]]] = {}
    seen_pairs: set[tuple[str, uuid.UUID]] = set()

    def _add_candidate(raw_ip: str | None, client_id: uuid.UUID, source: StationIpSource) -> None:
        norm = _normalize_station_ip(raw_ip)
        if not norm or norm not in station_ips:
            return
        key = (norm, client_id)
        if key in seen_pairs:
            return
        seen_pairs.add(key)
        candidates_by_ip.setdefault(norm, []).append((client_id, source))

    if station_ips:
        for ip_val, cid in db.query(StaticIP.ip, StaticIP.client_id).filter(StaticIP.ip.in_(station_ips)).all():
            _add_candidate(ip_val, cid, "static_ip")
        for ip_val, cid in (
            db.query(ClientInventoryItem.ip_address, ClientInventoryItem.client_id)
            .filter(
                ClientInventoryItem.ip_address.in_(station_ips),
                ClientInventoryItem.uses_client_ip.is_(False),
            )
            .all()
        ):
            _add_candidate(ip_val, cid, "equipment")
        for ip_val, cid in (
            db.query(ClientStatus.ip_detected, ClientStatus.client_id)
            .filter(ClientStatus.ip_detected.in_(station_ips))
            .all()
        ):
            _add_candidate(ip_val, cid, "detected")

    candidate_client_ids = {cid for pairs in candidates_by_ip.values() for cid, _ in pairs}
    clients_by_id: dict[uuid.UUID, Client] = {}
    ap_by_client: dict[uuid.UUID, uuid.UUID] = {}
    ap_names: dict[uuid.UUID, str] = {}
    if candidate_client_ids:
        loaded_clients = (
            db.query(Client)
            .options(selectinload(Client.access_point))
            .filter(Client.id.in_(candidate_client_ids))
            .all()
        )
        clients_by_id = {c.id: c for c in loaded_clients}
        ap_by_client, ap_names = _client_associated_aps(db, loaded_clients)

    # Lecturas SNMP de los CPE (antenas de cliente): respaldo de CCQ cuando el AP (p. ej. airMAX AC)
    # no reporta CCQ por estación en su tabla SNMP.
    cpe_ccq_by_client: dict[uuid.UUID, float] = {}
    cpe_ccq_by_ip: dict[str, float] = {}
    if candidate_client_ids or station_ips:
        cpe_filters = []
        if candidate_client_ids:
            cpe_filters.append(EquipmentSnmpStatus.client_id.in_(candidate_client_ids))
        if station_ips:
            cpe_filters.append(EquipmentSnmpStatus.ip.in_(station_ips))
        cond = cpe_filters[0] if len(cpe_filters) == 1 else (cpe_filters[0] | cpe_filters[1])
        for cpe_st in db.query(EquipmentSnmpStatus).filter(cond).all():
            if cpe_st.ccq is not None and 0 < cpe_st.ccq <= 100:
                cpe_ccq_by_client[cpe_st.client_id] = round(float(cpe_st.ccq), 1)
                norm_cpe_ip = _normalize_station_ip(cpe_st.ip)
                if norm_cpe_ip:
                    cpe_ccq_by_ip[norm_cpe_ip] = round(float(cpe_st.ccq), 1)

    result: list[ApStationRead] = []
    for raw in dict_rows:
        base_fields = {k: v for k, v in raw.items() if k not in ("link_status", "matched_client", "ccq_source")}
        norm_ip = _normalize_station_ip(raw.get("ip"))

        link_status: StationLinkStatus = "no_ip"
        matched: ApStationClientMatch | None = None

        if norm_ip:
            cands = [(cid, src) for cid, src in candidates_by_ip.get(norm_ip, []) if cid in clients_by_id]
            if not cands:
                link_status = "no_match"
            else:
                chosen: tuple[uuid.UUID, StationIpSource] | None = None
                # 1. Si alguno ya está vinculado a ESTE AP, priorizamos ese.
                linked_here = [pair for pair in cands if ap_by_client.get(pair[0]) == ap.id]
                if len(linked_here) == 1:
                    chosen = linked_here[0]
                elif len(cands) == 1:
                    chosen = cands[0]
                else:
                    # 2. Si el AP tiene router asociado, desambiguar por router del cliente.
                    narrowed = cands
                    if ap.router_id is not None:
                        same_router = [pair for pair in narrowed if clients_by_id[pair[0]].router_id == ap.router_id]
                        if same_router:
                            narrowed = same_router
                    if len(narrowed) == 1:
                        chosen = narrowed[0]
                    else:
                        # 3. Desambiguar por prioridad de fuente de IP (IP estática > equipo > detectada).
                        best_prio = min(_IP_SOURCE_PRIORITY[src] for _, src in narrowed)
                        by_prio = [pair for pair in narrowed if _IP_SOURCE_PRIORITY[pair[1]] == best_prio]
                        if len(by_prio) == 1:
                            chosen = by_prio[0]

                if chosen is None:
                    link_status = "ambiguous"
                else:
                    cid, src = chosen
                    client = clients_by_id[cid]
                    current_ap_id = ap_by_client.get(cid)
                    if current_ap_id == ap.id:
                        link_status = "linked_here"
                    elif current_ap_id is not None:
                        link_status = "linked_other"
                    else:
                        link_status = "linkable"
                    matched = ApStationClientMatch(
                        client_id=client.id,
                        full_name=client.full_name,
                        cedula=client.cedula,
                        active=bool(client.active),
                        ip_source=src,
                        current_ap_id=current_ap_id,
                        current_ap_name=ap_names.get(current_ap_id) if current_ap_id else None,
                    )

        ccq_source: str | None = None
        if base_fields.get("ccq") is not None:
            raw_source = raw.get("ccq_source")
            ccq_source = raw_source if raw_source in ("ap", "cpe") else "ap"
        else:
            fallback_ccq = (
                cpe_ccq_by_client.get(matched.client_id)
                if matched is not None
                else None
            )
            if fallback_ccq is None and norm_ip:
                fallback_ccq = cpe_ccq_by_ip.get(norm_ip)
            if fallback_ccq is not None:
                base_fields["ccq"] = fallback_ccq
                ccq_source = "cpe"

        result.append(
            ApStationRead(
                **base_fields,
                ccq_source=ccq_source,
                link_status=link_status,
                matched_client=matched,
            )
        )

    return result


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


@router.post("/probe", response_model=ApProbeResponse)
async def probe_access_point(
    payload: ApProbeRequest, db: DBSession, _: AdminOrTechnician
) -> ApProbeResponse:
    """
    Prueba conectividad SNMP contra una IP antes de crear o editar un AP y devuelve los datos
    detectados (hostname, fabricante, modelo, SSID, MAC, frecuencia, ancho de canal y puerto web)
    para autocompletar el formulario.
    """
    ip = _clean_ip(payload.ip)
    assert ip is not None

    cfg = db.query(SystemSettings).first()
    existing_ap = db.get(MapAccessPoint, payload.ap_id) if payload.ap_id else None

    community = _clean_str(payload.snmp_community)
    if not community and existing_ap and existing_ap.snmp_community_encrypted:
        try:
            community = decrypt_secret(existing_ap.snmp_community_encrypted)
        except Exception:  # noqa: BLE001
            community = None
    if not community and cfg and cfg.snmp_community_encrypted:
        try:
            community = decrypt_secret(cfg.snmp_community_encrypted)
        except Exception:  # noqa: BLE001
            community = None

    if not community:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No hay community SNMP configurada. Configúrala en Ajustes → Integraciones o escribe una community personalizada.",
        )

    port = (
        payload.snmp_port
        or (existing_ap.snmp_port if existing_ap else None)
        or (cfg.snmp_port if cfg else None)
        or 161
    )

    client_snmp = ApSnmpClient(community=community, port=port, timeout=2, retries=0)
    reading, https_open, http_open = await asyncio.gather(
        client_snmp.read_ap(ip, probe_port=443, include_stations=False),
        tcp_probe(ip, 443, timeout=1.0),
        tcp_probe(ip, 80, timeout=1.0),
    )

    web_https: bool | None = None
    web_port: int | None = None
    if https_open:
        web_https = True
        web_port = 443
    elif http_open:
        web_https = False
        web_port = 80

    status_val = reading.status if reading.status in ("online", "offline", "degraded", "unknown") else "offline"
    vendor_val = reading.vendor_detected if reading.vendor_detected in ("ubiquiti", "mikrotik") else None

    return ApProbeResponse(
        reachable=bool(reading.reachable),
        status=status_val,
        error=reading.error,
        snmp_version=reading.snmp_version,
        vendor=vendor_val,
        model=reading.model_detected,
        sys_name=reading.sys_name,
        sys_descr=reading.sys_descr,
        firmware=reading.firmware,
        ssid=reading.ssid_detected,
        mac_address=reading.mac_detected,
        frequency_mhz=reading.frequency_mhz,
        channel_width_mhz=reading.channel_width_mhz,
        connected_stations=reading.connected_stations,
        signal_dbm=reading.signal_dbm,
        web_https=web_https,
        web_port=web_port,
    )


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
    stations = _build_stations_with_matches(db, ap, stations_raw)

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
        beamwidth_deg=payload.beamwidth_deg,
        coverage_radius_m=payload.coverage_radius_m,
        antenna_height_m=payload.antenna_height_m,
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


def _ptp_end_values(end: PtpDeviceEndCreate, role: str) -> dict:
    """Campos propios de un extremo (AP o estación) de un enlace PtP."""
    return {
        "name": end.name.strip(),
        "link_mode": "ptp",
        "role": role,
        "site_id": end.site_id,
        "router_id": end.router_id,
        "ip": _clean_ip(end.ip),
        "model": _clean_str(end.model),
        "mac_address": _clean_str(end.mac_address),
        "latitude": end.latitude,
        "longitude": end.longitude,
        "antenna_height_m": end.antenna_height_m,
        "web_port": end.web_port,
        "web_https": end.web_https,
    }


def _ptp_shared_values(payload: PtpDeviceCreate) -> dict:
    """Parámetros compartidos por los dos extremos de un enlace PtP."""
    return {
        "vendor": _clean_str(payload.vendor),
        "ssid": _clean_str(payload.ssid),
        "frequency_mhz": payload.frequency_mhz,
        "channel_width_mhz": payload.channel_width_mhz,
        "snmp_enabled": payload.snmp_enabled,
        "snmp_port": payload.snmp_port,
        "notes": _clean_str(payload.notes),
    }


def _ptp_peer(db, ap: MapAccessPoint) -> MapAccessPoint | None:
    """Devuelve la estación enlazada por PtP con `ap`, o None si no tiene enlace PtP registrado."""
    link = (
        db.query(MapLink)
        .filter(
            MapLink.kind == "ptp",
            MapLink.source_type == "ap",
            MapLink.target_type == "ap",
            (MapLink.source_id == ap.id) | (MapLink.target_id == ap.id),
        )
        .first()
    )
    if not link:
        return None
    peer_id = link.target_id if link.source_id == ap.id else link.source_id
    return db.get(MapAccessPoint, peer_id)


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

    community = _clean_str(payload.snmp_community)
    community_enc = encrypt_secret(community) if community else None

    ap = MapAccessPoint(
        active=True,
        snmp_community_encrypted=community_enc,
        **_ptp_end_values(payload.ap, "ap"),
        **_ptp_shared_values(payload),
    )
    station = MapAccessPoint(
        active=True,
        snmp_community_encrypted=community_enc,
        **_ptp_end_values(payload.station, "station"),
        **_ptp_shared_values(payload),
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


@router.put("/ptp/{ap_id}", response_model=PtpDeviceRead)
def update_ptp_pair(
    ap_id: uuid.UUID, payload: PtpDeviceCreate, db: DBSession, current_user: AdminOrTechnician
) -> PtpDeviceRead:
    """
    Actualiza un enlace PtP desde su extremo AP. Si el AP no tiene estación enlazada
    (por ejemplo, pasó de PtMP a PtP), crea la estación y el enlace `ptp`.
    """
    ap = db.get(MapAccessPoint, ap_id)
    if not ap:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="AP no encontrado")
    # Un AP PtMP también puede convertirse en PtP; una estación no es punto de entrada del enlace
    if ap.role != "ap":
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Solo se edita un enlace PtP desde su extremo AP")
    for end in (payload.ap, payload.station):
        _check_site(db, end.site_id)
        _check_router(db, end.router_id)
    if payload.connect_to:
        _check_node(db, payload.connect_to)

    community = _clean_str(payload.snmp_community)
    community_enc = encrypt_secret(community) if community else None
    shared = _ptp_shared_values(payload)

    for attr, value in {**_ptp_end_values(payload.ap, "ap"), **shared}.items():
        setattr(ap, attr, value)
    if community_enc:
        ap.snmp_community_encrypted = community_enc

    station = _ptp_peer(db, ap)
    if station is None:
        station = MapAccessPoint(
            active=True,
            snmp_community_encrypted=ap.snmp_community_encrypted,
            **_ptp_end_values(payload.station, "station"),
            **shared,
        )
        db.add(station)
        db.flush()
        db.add(MapLink(kind="ptp", source_type="ap", source_id=ap.id, target_type="ap", target_id=station.id))
    else:
        for attr, value in {**_ptp_end_values(payload.station, "station"), **shared}.items():
            setattr(station, attr, value)
        if community_enc:
            station.snmp_community_encrypted = community_enc

    _apply_connect_link(db, ap.id, payload.connect_to)
    db.commit()

    log_event(
        db,
        AuditAction.UPDATE_ACCESS_POINT,
        entity_type="AccessPoint",
        entity_id=ap.id,
        entity_name=ap.name,
        user_id=current_user.id,
        user_name=current_user.name,
        detail=audit_detail("Enlace PtP actualizado", ip=ap.ip, peer=station.name),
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
        "rotation_deg", "beamwidth_deg", "coverage_radius_m",
        "antenna_height_m", "web_port", "web_https", "snmp_enabled", "snmp_port",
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


@router.post("/{ap_id}/stations/link", response_model=AccessPointDeviceDetail)
def link_station_client(
    ap_id: uuid.UUID,
    payload: ApStationLinkRequest,
    db: DBSession,
    current_user: AdminOrTechnician,
) -> AccessPointDeviceDetail:
    """
    Vincula un cliente a este AP desde el listado de estaciones SNMP.
    Condiciones obligatorias:
    1. La IP corresponde a una estación actualmente conectada en este AP.
    2. Esa IP coincide con la IP del cliente (IP estática, equipo asignado o IP detectada).
    3. El cliente no se encuentra asociado a ningún AP (ni por `access_point_id` ni por `MapLink`).
    """
    ap = (
        db.query(MapAccessPoint)
        .options(selectinload(MapAccessPoint.snmp_status))
        .filter(MapAccessPoint.id == ap_id)
        .first()
    )
    if not ap or not ap.active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="AP no encontrado o inactivo")

    station_ip = _normalize_station_ip(payload.station_ip)
    if not station_ip:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="La IP de la estación no es válida")

    stations_raw = (ap.snmp_status.stations_json if ap.snmp_status and ap.snmp_status.stations_json else []) or []
    reported_ips = {
        norm
        for s in stations_raw
        if isinstance(s, dict) and (norm := _normalize_station_ip(s.get("ip"))) is not None
    }
    if station_ip not in reported_ips:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="La IP indicada no corresponde a ninguna estación conectada en este AP",
        )

    client = (
        db.query(Client)
        .options(
            selectinload(Client.static_ip),
            selectinload(Client.connection_status),
            selectinload(Client.inventory_items),
            selectinload(Client.access_point),
        )
        .filter(Client.id == payload.client_id)
        .first()
    )
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cliente no encontrado")

    ap_by_client, ap_names = _client_associated_aps(db, [client])
    current_ap_id = ap_by_client.get(client.id)
    if current_ap_id == ap.id:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Este cliente ya se encuentra asociado a este AP",
        )
    if current_ap_id is not None:
        other_name = ap_names.get(current_ap_id) or "otro AP"
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Este cliente ya se encuentra asociado al AP «{other_name}»",
        )

    if station_ip not in _client_ips_set(client):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="La IP del cliente no coincide con la IP de la estación",
        )

    client.access_point_id = ap.id
    if client.medium != "radio":
        client.medium = "radio"
    _sync_client_ap_link(db, client.id, ap.id)
    db.commit()

    log_event(
        db,
        AuditAction.UPDATE_ACCESS_POINT,
        entity_type="AccessPoint",
        entity_id=ap.id,
        entity_name=ap.name,
        user_id=current_user.id,
        user_name=current_user.name,
        detail=audit_detail(
            f"Cliente «{client.full_name}» vinculado desde estación ({station_ip})",
            client_id=str(client.id),
            client_name=client.full_name,
            station_ip=station_ip,
        ),
    )

    return get_access_point(ap_id, db, current_user)


@router.post("/{ap_id}/stations/link-all", response_model=ApStationBulkLinkResult)
def link_all_matching_stations(
    ap_id: uuid.UUID,
    db: DBSession,
    current_user: AdminOrTechnician,
) -> ApStationBulkLinkResult:
    """Vincula en lote todas las estaciones con coincidencia inequívoca por IP cuyo cliente aún no tiene AP."""
    ap = (
        db.query(MapAccessPoint)
        .options(selectinload(MapAccessPoint.snmp_status))
        .filter(MapAccessPoint.id == ap_id)
        .first()
    )
    if not ap or not ap.active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="AP no encontrado o inactivo")

    stations_raw = (ap.snmp_status.stations_json if ap.snmp_status and ap.snmp_status.stations_json else []) or []
    stations = _build_stations_with_matches(db, ap, stations_raw)

    to_link: list[tuple[uuid.UUID, str]] = []
    seen_clients: set[uuid.UUID] = set()
    skipped = 0
    for st in stations:
        if st.link_status == "linkable" and st.matched_client is not None:
            cid = st.matched_client.client_id
            if cid not in seen_clients:
                seen_clients.add(cid)
                to_link.append((cid, st.ip or ""))
            else:
                skipped += 1
        else:
            skipped += 1

    linked_ids: list[uuid.UUID] = []
    linked_names: list[str] = []
    if to_link:
        clients = db.query(Client).filter(Client.id.in_([cid for cid, _ in to_link])).all()
        by_id = {c.id: c for c in clients}
        for cid, _ip in to_link:
            client = by_id.get(cid)
            if not client:
                continue
            client.access_point_id = ap.id
            if client.medium != "radio":
                client.medium = "radio"
            _sync_client_ap_link(db, client.id, ap.id)
            linked_ids.append(client.id)
            linked_names.append(client.full_name)
        db.commit()

        if linked_ids:
            log_event(
                db,
                AuditAction.UPDATE_ACCESS_POINT,
                entity_type="AccessPoint",
                entity_id=ap.id,
                entity_name=ap.name,
                user_id=current_user.id,
                user_name=current_user.name,
                detail=audit_detail(
                    f"{len(linked_ids)} cliente(s) vinculados desde estaciones SNMP",
                    linked_count=len(linked_ids),
                    clients=linked_names[:20],
                ),
            )

    detail = get_access_point(ap_id, db, current_user)
    return ApStationBulkLinkResult(
        linked_count=len(linked_ids),
        linked_client_ids=linked_ids,
        skipped_count=skipped,
        detail=detail,
    )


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
