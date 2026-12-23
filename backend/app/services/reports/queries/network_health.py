"""Reporte de salud de red y disponibilidad."""

from __future__ import annotations

import uuid
from collections import defaultdict
from datetime import UTC, datetime, timedelta

from sqlalchemy import case, func, or_, select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.models.client import Client
from app.models.client_plan import ClientPlan
from app.models.client_status import ClientStatus
from app.models.client_status_history import (
    STATE_OFFLINE,
    STATE_ONLINE,
    ClientHealthDaily,
    ClientOutage,
    ClientStatusRollup,
    ClientStatusSample,
)
from app.models.plan import Plan
from app.models.router import Router
from app.models.router_poll_tick import RouterPollTick
from app.models.router_resource_sample import RouterResourceSample
from app.models.site import Site
from app.models.traffic_rollup import RES_1D, RES_1H
from app.schemas.reports import (
    AffectedClientPoint,
    HealthLevelBucket,
    NetworkHealthDailyPoint,
    NetworkHealthReport,
    OutageEventPoint,
    RouterHealthPoint,
)
from app.services import traffic_rollups
from app.services.reports.queries._common import _aware, _pct, _resolve_filter_labels

# ── Reporte de salud de red y disponibilidad ─────────────────────────────────
HEALTH_LEVEL_DEFS: tuple[tuple[str, str], ...] = (
    ("good", "Buena"),
    ("fair", "Regular"),
    ("poor", "Crítica"),
    ("unknown", "Sin evaluar"),
)



def _presence_hourly_rows(
    db: Session,
    client_ids: list[uuid.UUID],
    date_from: datetime,
    date_to: datetime,
) -> list[tuple[uuid.UUID, datetime, int, int, int, float, int, int, int, float]]:
    """
    Devuelve (client_id, bucket_utc, online, offline, ping_cnt, lat_sum, loss_cnt, loss_sum,
    jitter_cnt, jitter_sum) combinando `client_status_rollups` (1 h / 1 d) y `client_status_samples`
    para el tramo posterior a la marca de agua (o todo el rango si no hay rollups).
    """
    if not client_ids:
        return []

    wm_1h = traffic_rollups.get_watermark(db, "presence_1h")
    wm_1d = traffic_rollups.get_watermark(db, "presence_1d")
    rows: list[tuple[uuid.UUID, datetime, int, int, int, float, int, int, int, float]] = []

    def _append_rollup(res: int, a: datetime, b: datetime) -> None:
        r = ClientStatusRollup
        stmt = (
            select(
                r.client_id,
                r.bucket,
                r.rounds_online,
                r.rounds_offline,
                r.ping_count,
                r.latency_sum,
                r.loss_count,
                r.loss_sum,
                r.jitter_count,
                r.jitter_sum,
            )
            .where(
                r.resolution == res,
                r.bucket >= a,
                r.bucket < b,
                r.client_id.in_(client_ids),
            )
        )
        for cid, bkt, on, off, pc, ls, lc, los, jc, js in db.execute(stmt).all():
            key = cid if isinstance(cid, uuid.UUID) else uuid.UUID(str(cid))
            rows.append((
                key,
                traffic_rollups.aware(traffic_rollups._to_dt(bkt)),
                int(on or 0),
                int(off or 0),
                int(pc or 0),
                float(ls or 0.0),
                int(lc or 0),
                int(los or 0),
                int(jc or 0),
                float(js or 0.0),
            ))

    def _append_raw(a: datetime, b: datetime, inclusive_end: bool) -> None:
        s = ClientStatusSample
        bucket_col = traffic_rollups.bucket_expr(db, s.timestamp, RES_1H)
        upper = s.timestamp <= b if inclusive_end else s.timestamp < b
        stmt = (
            select(
                s.client_id,
                bucket_col,
                func.sum(case((s.state == STATE_ONLINE, 1), else_=0)),
                func.sum(case((s.state == STATE_OFFLINE, 1), else_=0)),
                func.count(s.latency_ms),
                func.coalesce(func.sum(s.latency_ms), 0.0),
                func.count(s.packet_loss),
                func.coalesce(func.sum(s.packet_loss), 0),
                func.count(s.jitter_ms),
                func.coalesce(func.sum(s.jitter_ms), 0.0),
            )
            .where(s.client_id.in_(client_ids), s.timestamp >= a, upper)
            .group_by(s.client_id, bucket_col)
        )
        for cid, bkt, on, off, pc, ls, lc, los, jc, js in db.execute(stmt).all():
            key = cid if isinstance(cid, uuid.UUID) else uuid.UUID(str(cid))
            rows.append((
                key,
                traffic_rollups.aware(traffic_rollups._to_dt(bkt)),
                int(on or 0),
                int(off or 0),
                int(pc or 0),
                float(ls or 0.0),
                int(lc or 0),
                int(los or 0),
                int(jc or 0),
                float(js or 0.0),
            ))

    if wm_1h is None:
        _append_raw(date_from, date_to, inclusive_end=True)
        return rows

    # Si el rango es muy largo (>80 días) y existe rollup diario, usamos diario para lo antiguo
    hourly_cutoff = datetime.now(UTC) - timedelta(days=80)
    cursor = date_from
    if wm_1d is not None and cursor < hourly_cutoff:
        daily_end = min(date_to, wm_1d, hourly_cutoff)
        if cursor < daily_end:
            _append_rollup(RES_1D, cursor, daily_end)
            cursor = daily_end

    rollup_end = min(date_to, wm_1h)
    if cursor < rollup_end:
        _append_rollup(RES_1H, cursor, rollup_end)
        cursor = rollup_end

    if cursor <= date_to:
        _append_raw(cursor, date_to, inclusive_end=True)

    return rows



def get_network_health_report(
    db: Session,
    date_from: datetime,
    date_to: datetime,
    *,
    site_id: uuid.UUID | None = None,
    router_id: uuid.UUID | None = None,
    plan_id: uuid.UUID | None = None,
    health_level: str | None = None,
    limit: int = 25,
    affected_page: int = 1,
    affected_page_size: int | None = None,
    outages_page: int = 1,
    outages_page_size: int | None = None,
    tz_offset_minutes: int | None = None,
) -> NetworkHealthReport:
    now = datetime.now(UTC)
    effective_offset = (
        tz_offset_minutes if tz_offset_minutes is not None else settings.TRAFFIC_ROLLUP_DAY_OFFSET_MINUTES
    )
    offset_td = timedelta(minutes=effective_offset)

    # 1. Routers en alcance
    r_q = (
        db.query(Router.id, Router.name, Site.name.label("site_name"))
        .outerjoin(Site, Router.site_id == Site.id)
        .filter(Router.active.is_(True))
    )
    if site_id is not None:
        r_q = r_q.filter(Router.site_id == site_id)
    if router_id is not None:
        r_q = r_q.filter(Router.id == router_id)
    router_rows = r_q.order_by(Router.name.asc()).all()
    router_meta = {r.id: (r.name, r.site_name) for r in router_rows}
    router_ids = list(router_meta.keys())

    # 2. Clientes activos en alcance con su estado actual y plan activo
    c_q = (
        db.query(
            Client.id,
            Client.full_name,
            Client.router_id,
            Router.name.label("router_name"),
            Site.name.label("site_name"),
            Plan.name.label("plan_name"),
            ClientStatus.online,
            ClientStatus.offline_since,
            ClientStatus.mac_mismatch,
        )
        .outerjoin(Router, Client.router_id == Router.id)
        .outerjoin(Site, Router.site_id == Site.id)
        .outerjoin(ClientStatus, ClientStatus.client_id == Client.id)
        .outerjoin(ClientPlan, (ClientPlan.cliente_id == Client.id) & (ClientPlan.estado == "activo"))
        .outerjoin(Plan, Plan.id == ClientPlan.plan_id)
        .filter(Client.active.is_(True))
    )
    if site_id is not None:
        c_q = c_q.filter(Router.site_id == site_id)
    if router_id is not None:
        c_q = c_q.filter(Client.router_id == router_id)
    if plan_id is not None:
        c_q = c_q.filter(ClientPlan.plan_id == plan_id)

    clients_meta: dict[uuid.UUID, object] = {}
    for row in c_q.all():
        if row.id not in clients_meta:
            clients_meta[row.id] = row
            if row.router_id and row.router_id not in router_meta:
                router_meta[row.router_id] = (row.router_name or "Sin router", row.site_name)
                router_ids.append(row.router_id)

    client_ids = list(clients_meta.keys())
    total_active_clients = len(client_ids)
    online_clients = sum(1 for c in clients_meta.values() if c.online is True)
    offline_clients = sum(1 for c in clients_meta.values() if c.online is False)
    mac_mismatch_clients = sum(1 for c in clients_meta.values() if c.mac_mismatch is True)

    router_client_counts: dict[uuid.UUID, list[int]] = defaultdict(lambda: [0, 0, 0])  # [active, online, offline]
    for c in clients_meta.values():
        if c.router_id:
            router_client_counts[c.router_id][0] += 1
            if c.online is True:
                router_client_counts[c.router_id][1] += 1
            elif c.online is False:
                router_client_counts[c.router_id][2] += 1

    # 3. Uptime y respuesta API de routers (`RouterPollTick`)
    day_router_ticks: dict[str, list[int]] = defaultdict(lambda: [0, 0])  # [total, ok]
    router_ticks: dict[uuid.UUID, list[int]] = defaultdict(lambda: [0, 0, 0, 0])  # [total, ok, dur_sum, dur_cnt]
    global_ticks_total = 0
    global_ticks_ok = 0
    global_poll_ms_sum = 0
    global_poll_ms_cnt = 0

    if router_ids:
        t = RouterPollTick
        tick_bucket = traffic_rollups.bucket_expr(db, t.timestamp, RES_1H)
        tick_stmt = (
            select(
                t.router_id,
                tick_bucket,
                func.count(),
                func.sum(case((t.ok.is_(True), 1), else_=0)),
                func.coalesce(func.sum(t.duration_ms), 0),
                func.count(t.duration_ms),
            )
            .where(t.router_id.in_(router_ids), t.timestamp >= date_from, t.timestamp <= date_to)
            .group_by(t.router_id, tick_bucket)
        )
        for rid, bkt, tot, ok_c, d_sum, d_cnt in db.execute(tick_stmt).all():
            r_key = rid if isinstance(rid, uuid.UUID) else uuid.UUID(str(rid))
            tot_i, ok_i, ds_i, dc_i = int(tot or 0), int(ok_c or 0), int(d_sum or 0), int(d_cnt or 0)
            bkt_dt = traffic_rollups.aware(traffic_rollups._to_dt(bkt))
            day_key = (bkt_dt.astimezone(UTC) + offset_td).strftime("%Y-%m-%d")

            day_router_ticks[day_key][0] += tot_i
            day_router_ticks[day_key][1] += ok_i

            rt = router_ticks[r_key]
            rt[0] += tot_i
            rt[1] += ok_i
            rt[2] += ds_i
            rt[3] += dc_i

            global_ticks_total += tot_i
            global_ticks_ok += ok_i
            global_poll_ms_sum += ds_i
            global_poll_ms_cnt += dc_i

    # 4. Recursos de hardware por router (`RouterResourceSample`)
    router_res: dict[uuid.UUID, tuple[float | None, int | None, float | None, float | None]] = {}
    if router_ids:
        rr = RouterResourceSample
        mem_pct_expr = case(
            ((rr.total_memory > 0) & (rr.free_memory.isnot(None)), (rr.total_memory - rr.free_memory) * 100.0 / rr.total_memory),
            else_=None,
        )
        res_stmt = (
            select(
                rr.router_id,
                func.avg(rr.cpu_load),
                func.max(rr.cpu_load),
                func.avg(mem_pct_expr),
                func.max(rr.temperature),
            )
            .where(rr.router_id.in_(router_ids), rr.timestamp >= date_from, rr.timestamp <= date_to)
            .group_by(rr.router_id)
        )
        for rid, avg_cpu, max_cpu, avg_mem, max_temp in db.execute(res_stmt).all():
            r_key = rid if isinstance(rid, uuid.UUID) else uuid.UUID(str(rid))
            router_res[r_key] = (
                round(float(avg_cpu), 1) if avg_cpu is not None else None,
                int(max_cpu) if max_cpu is not None else None,
                round(float(avg_mem), 1) if avg_mem is not None else None,
                round(float(max_temp), 1) if max_temp is not None else None,
            )

    # 5. Presencia y calidad histórica de clientes (disponibilidad, latencia, pérdida, jitter)
    presence_rows = _presence_hourly_rows(db, client_ids, date_from, date_to)
    g_on = g_off = g_ping = g_loss_cnt = g_loss_sum = g_jit_cnt = 0
    g_lat_sum = g_jit_sum = 0.0

    # [on, off, ping, lat_sum, loss_cnt, loss_sum]
    day_presence: dict[str, list] = defaultdict(lambda: [0, 0, 0, 0.0, 0, 0])
    router_presence: dict[uuid.UUID, list] = defaultdict(lambda: [0, 0, 0, 0.0, 0, 0])
    client_presence: dict[uuid.UUID, list] = defaultdict(lambda: [0, 0, 0, 0.0, 0, 0])

    for cid, bkt_dt, on, off, pc, ls, lc, los, jc, js in presence_rows:
        g_on += on
        g_off += off
        g_ping += pc
        g_lat_sum += ls
        g_loss_cnt += lc
        g_loss_sum += los
        g_jit_cnt += jc
        g_jit_sum += js

        day_key = (bkt_dt.astimezone(UTC) + offset_td).strftime("%Y-%m-%d")
        dp = day_presence[day_key]
        dp[0] += on
        dp[1] += off
        dp[2] += pc
        dp[3] += ls
        dp[4] += lc
        dp[5] += los

        cp = client_presence[cid]
        cp[0] += on
        cp[1] += off
        cp[2] += pc
        cp[3] += ls
        cp[4] += lc
        cp[5] += los

        c_meta = clients_meta.get(cid)
        if c_meta and c_meta.router_id:
            rp = router_presence[c_meta.router_id]
            rp[0] += on
            rp[1] += off
            rp[2] += pc
            rp[3] += ls
            rp[4] += lc
            rp[5] += los

    # 6. Cortes (`ClientOutage`)
    day_outages: dict[str, int] = defaultdict(int)
    router_outages: dict[uuid.UUID, int] = defaultdict(int)
    client_outages: dict[uuid.UUID, list[int]] = defaultdict(lambda: [0, 0])  # [count, downtime_seconds]
    outage_events: list[OutageEventPoint] = []
    total_outages = 0
    ongoing_outages = 0
    total_outage_seconds = 0

    if client_ids:
        o_rows = (
            db.query(ClientOutage)
            .filter(
                ClientOutage.client_id.in_(client_ids),
                ClientOutage.started_at <= date_to,
                or_(ClientOutage.ended_at.is_(None), ClientOutage.ended_at >= date_from),
            )
            .all()
        )
        for o in o_rows:
            started = _aware(o.started_at)
            ended = _aware(o.ended_at)
            ongoing = ended is None
            if o.duration_seconds is not None and not ongoing:
                dur = int(o.duration_seconds)
            elif started is not None:
                ref_end = ended if ended is not None else now
                dur = max(int((ref_end - started).total_seconds()), 0)
            else:
                dur = 0

            total_outages += 1
            if ongoing:
                ongoing_outages += 1
            total_outage_seconds += dur

            c_meta = clients_meta.get(o.client_id)
            r_id = o.router_id or (c_meta.router_id if c_meta else None)
            r_name = router_meta.get(r_id, (c_meta.router_name if c_meta else None, None))[0] if r_id else None

            if started is not None:
                day_key = (started.astimezone(UTC) + offset_td).strftime("%Y-%m-%d")
                day_outages[day_key] += 1
            if r_id:
                router_outages[r_id] += 1

            co = client_outages[o.client_id]
            co[0] += 1
            co[1] += dur

            outage_events.append(
                OutageEventPoint(
                    outage_id=o.id,
                    client_id=o.client_id,
                    client_name=c_meta.full_name if c_meta else "Cliente",
                    router_name=r_name,
                    started_at=o.started_at,
                    ended_at=o.ended_at,
                    duration_seconds=dur,
                    end_reason=o.end_reason,
                    ongoing=ongoing,
                )
            )

    outage_events.sort(key=lambda e: (not e.ongoing, -(_aware(e.started_at).timestamp() if e.started_at else 0)))
    recent_outages_total = len(outage_events)
    if outages_page_size is not None:
        o_page = max(1, outages_page)
        o_size = max(1, outages_page_size)
        o_offset = (o_page - 1) * o_size
        recent_outages = outage_events[o_offset : o_offset + o_size]
    else:
        o_page = 1
        o_size = 30
        recent_outages = outage_events[:30]

    # 7. Último puntaje de salud diario por cliente (`ClientHealthDaily`)
    latest_health: dict[uuid.UUID, ClientHealthDaily] = {}
    if client_ids:
        hd = ClientHealthDaily
        sub = (
            select(hd.client_id, func.max(hd.day).label("max_day"))
            .where(hd.client_id.in_(client_ids))
            .group_by(hd.client_id)
            .subquery()
        )
        h_rows = (
            db.query(hd)
            .join(sub, (hd.client_id == sub.c.client_id) & (hd.day == sub.c.max_day))
            .all()
        )
        for h in h_rows:
            latest_health[h.client_id] = h

    level_counts: dict[str, int] = {"good": 0, "fair": 0, "poor": 0, "unknown": 0}
    scores: list[float] = []
    for cid in client_ids:
        h = latest_health.get(cid)
        if h is None:
            level_counts["unknown"] += 1
        else:
            lvl = h.level if h.level in ("good", "fair", "poor") else "unknown"
            level_counts[lvl] += 1
            scores.append(float(h.score))

    avg_health_score = round(sum(scores) / len(scores), 1) if scores else None
    health_distribution = [
        HealthLevelBucket(
            level=lvl,
            label=lbl,
            count=level_counts[lvl],
            share_pct=_pct(level_counts[lvl], total_active_clients),
        )
        for lvl, lbl in HEALTH_LEVEL_DEFS
    ]

    # 8. Tendencia diaria combinada
    all_days = sorted(set(day_presence.keys()) | set(day_router_ticks.keys()) | set(day_outages.keys()))
    daily_trend: list[NetworkHealthDailyPoint] = []
    for day_key in all_days:
        dp = day_presence.get(day_key)
        dr = day_router_ticks.get(day_key)
        c_avail = round((dp[0] / (dp[0] + dp[1])) * 100.0, 2) if dp and (dp[0] + dp[1]) > 0 else None
        r_up = round((dr[1] / dr[0]) * 100.0, 2) if dr and dr[0] > 0 else None
        d_lat = round(dp[3] / dp[2], 1) if dp and dp[2] > 0 else None
        d_loss = round(dp[5] / dp[4], 2) if dp and dp[4] > 0 else None
        daily_trend.append(
            NetworkHealthDailyPoint(
                date=day_key,
                client_availability_pct=c_avail,
                router_uptime_pct=r_up,
                outages_count=day_outages.get(day_key, 0),
                avg_latency_ms=d_lat,
                avg_packet_loss_pct=d_loss,
            )
        )

    # 9. Resumen por router
    by_router: list[RouterHealthPoint] = []
    for rid, (r_name, s_name) in router_meta.items():
        c_act, c_on, c_off = router_client_counts.get(rid, [0, 0, 0])
        rt = router_ticks.get(rid, [0, 0, 0, 0])
        rp = router_presence.get(rid)
        avg_cpu, max_cpu, avg_mem, max_temp = router_res.get(rid, (None, None, None, None))
        r_uptime = round((rt[1] / rt[0]) * 100.0, 2) if rt[0] > 0 else None
        r_poll_ms = round(rt[2] / rt[3], 1) if rt[3] > 0 else None
        r_c_avail = round((rp[0] / (rp[0] + rp[1])) * 100.0, 2) if rp and (rp[0] + rp[1]) > 0 else None
        r_lat = round(rp[3] / rp[2], 1) if rp and rp[2] > 0 else None
        r_loss = round(rp[5] / rp[4], 2) if rp and rp[4] > 0 else None
        by_router.append(
            RouterHealthPoint(
                router_id=rid,
                router_name=r_name,
                site_name=s_name,
                active_clients=c_act,
                online_clients=c_on,
                offline_clients=c_off,
                router_uptime_pct=r_uptime,
                poll_ticks_total=rt[0],
                poll_ticks_failed=rt[0] - rt[1],
                avg_poll_ms=r_poll_ms,
                client_availability_pct=r_c_avail,
                outages_count=router_outages.get(rid, 0),
                avg_latency_ms=r_lat,
                avg_packet_loss_pct=r_loss,
                avg_cpu_pct=avg_cpu,
                max_cpu_pct=max_cpu,
                avg_mem_pct=avg_mem,
                max_temp_c=max_temp,
            )
        )
    by_router.sort(
        key=lambda r: (
            r.router_uptime_pct if r.router_uptime_pct is not None else 101.0,
            r.client_availability_pct if r.client_availability_pct is not None else 101.0,
            -r.outages_count,
            r.router_name,
        )
    )

    # 10. Clientes con mayor afectación / alertas
    affected: list[AffectedClientPoint] = []
    for cid, c in clients_meta.items():
        h = latest_health.get(cid)
        h_level = h.level if h else None
        h_score = round(float(h.score), 1) if h else None
        if health_level == "offline":
            if c.online is not False:
                continue
        elif health_level in ("good", "fair", "poor") and h_level != health_level:
            continue

        cp = client_presence.get(cid)
        c_avail = round((cp[0] / (cp[0] + cp[1])) * 100.0, 2) if cp and (cp[0] + cp[1]) > 0 else None
        c_lat = round(cp[3] / cp[2], 1) if cp and cp[2] > 0 else None
        c_loss = round(cp[5] / cp[4], 2) if cp and cp[4] > 0 else None
        o_cnt, o_sec = client_outages.get(cid, [0, 0])

        off_sec = None
        if c.online is False and c.offline_since is not None:
            off_sec = max(int((now - _aware(c.offline_since)).total_seconds()), 0)

        alerts_list = h.alerts if (h and isinstance(h.alerts, list)) else []
        top_alert = None
        if alerts_list:
            first = alerts_list[0]
            top_alert = first.get("message") if isinstance(first, dict) else str(first)
        elif c.online is False:
            top_alert = "Cliente actualmente fuera de línea"
        elif c.mac_mismatch:
            top_alert = "MAC detectada no coincide con la registrada"

        affected.append(
            AffectedClientPoint(
                client_id=cid,
                client_name=c.full_name,
                plan_name=c.plan_name,
                router_name=c.router_name,
                site_name=c.site_name,
                online=c.online,
                offline_seconds=off_sec,
                mac_mismatch=bool(c.mac_mismatch),
                health_score=h_score,
                health_level=h_level,
                availability_pct=c_avail,
                outages_count=o_cnt,
                downtime_seconds=o_sec,
                avg_latency_ms=c_lat,
                avg_packet_loss_pct=c_loss,
                alert_count=int(h.alert_count) if h else (1 if (c.online is False or c.mac_mismatch) else 0),
                top_alert=top_alert,
            )
        )

    level_rank = {"poor": 0, "fair": 1, "good": 2, None: 3}
    affected.sort(
        key=lambda a: (
            0 if a.online is False else 1,
            level_rank.get(a.health_level, 3),
            -a.alert_count,
            a.health_score if a.health_score is not None else 101.0,
            a.availability_pct if a.availability_pct is not None else 101.0,
            -a.outages_count,
            -a.downtime_seconds,
        )
    )

    client_availability_pct = round((g_on / (g_on + g_off)) * 100.0, 2) if (g_on + g_off) > 0 else None
    router_uptime_pct = round((global_ticks_ok / global_ticks_total) * 100.0, 2) if global_ticks_total > 0 else None
    avg_poll_ms = round(global_poll_ms_sum / global_poll_ms_cnt, 1) if global_poll_ms_cnt > 0 else None
    avg_outage_seconds = int(total_outage_seconds / total_outages) if total_outages > 0 else 0
    avg_latency_ms = round(g_lat_sum / g_ping, 1) if g_ping > 0 else None
    avg_packet_loss_pct = round(g_loss_sum / g_loss_cnt, 2) if g_loss_cnt > 0 else None
    avg_jitter_ms = round(g_jit_sum / g_jit_cnt, 1) if g_jit_cnt > 0 else None

    filters_applied = _resolve_filter_labels(
        db, site_id=site_id, router_id=router_id, plan_id=plan_id, health_level=health_level
    )

    affected_total = len(affected)
    if affected_page_size is not None:
        page = max(1, affected_page)
        page_size = max(1, affected_page_size)
        offset_idx = (page - 1) * page_size
        paged_affected = affected[offset_idx : offset_idx + page_size]
    else:
        page = 1
        page_size = limit
        paged_affected = affected[:limit]

    return NetworkHealthReport(
        date_from=date_from,
        date_to=date_to,
        total_active_clients=total_active_clients,
        online_clients=online_clients,
        offline_clients=offline_clients,
        mac_mismatch_clients=mac_mismatch_clients,
        client_availability_pct=client_availability_pct,
        router_uptime_pct=router_uptime_pct,
        routers_monitored=len(router_meta),
        avg_poll_ms=avg_poll_ms,
        total_outages=total_outages,
        ongoing_outages=ongoing_outages,
        avg_outage_seconds=avg_outage_seconds,
        avg_latency_ms=avg_latency_ms,
        avg_packet_loss_pct=avg_packet_loss_pct,
        avg_jitter_ms=avg_jitter_ms,
        avg_health_score=avg_health_score,
        health_distribution=health_distribution,
        daily_trend=daily_trend,
        by_router=by_router,
        affected_clients=paged_affected,
        affected_clients_total=affected_total,
        affected_page=page,
        affected_page_size=page_size,
        recent_outages=recent_outages,
        recent_outages_total=recent_outages_total,
        outages_page=o_page,
        outages_page_size=o_size,
        filters_applied=filters_applied,
    )
