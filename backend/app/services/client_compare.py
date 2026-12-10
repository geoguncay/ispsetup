"""
Comparación del cliente con los demás clientes de su router y de su plan
(docs/PLAN_ESTADISTICAS_CLIENTE.md, fase 5): ¿el problema es del cliente o del nodo?

Para que la comparación sea justa, el valor del cliente y los de sus pares salen de la misma fuente:
la presencia (resúmenes por hora mientras el periodo quepa en su retención, si no por día, más las
muestras crudas desde la marca de agua, como la pestaña) y la media de señal SNMP del periodo.
"""
import uuid
from datetime import timedelta
from statistics import median

from sqlalchemy import case, func, select
from sqlalchemy.orm import Session

from app.models.client import Client
from app.models.client_plan import ClientPlan
from app.models.client_status_history import (
    HOURLY_RETENTION_DAYS,
    STATE_OFFLINE,
    STATE_ONLINE,
    ClientStatusRollup,
    ClientStatusSample,
)
from app.models.equipment_snmp import EquipmentSnmpSample
from app.models.router import Router
from app.schemas.client_health import ClientHealthConfig
from app.services.client_health import latest_health
from app.services.client_history import WATERMARK_KEYS
from app.services.client_stats import Period
from app.services.plan_assignment import current_plan_of
from app.services.traffic_rollups import RES_1D, RES_1H, floor_to, get_watermark

METRICS = ("availability_pct", "latency_avg_ms", "packet_loss_avg_pct", "signal_avg_dbm", "health_score")
# Para cada métrica, si un valor mayor es mejor.
HIGHER_IS_BETTER = {"availability_pct": True, "latency_avg_ms": False, "packet_loss_avg_pct": False,
                    "signal_avg_dbm": True, "health_score": True}


def _fmt(value: float, digits: int = 1) -> str:
    return f"{value:.{digits}f}".replace(".", ",")


def client_metrics(db: Session, client_ids: list[uuid.UUID], period: Period) -> dict[uuid.UUID, dict]:
    """Métricas del periodo por cliente (solo los que tienen algún dato)."""
    if not client_ids:
        return {}
    out: dict[uuid.UUID, dict] = {cid: dict.fromkeys(METRICS) for cid in client_ids}
    # Por hora incluye más del día en curso (el resumen diario solo tiene días cerrados).
    resolution = RES_1H if period.duration <= timedelta(days=HOURLY_RETENTION_DAYS) else RES_1D
    start = floor_to(period.start, resolution)
    wm = get_watermark(db, WATERMARK_KEYS[resolution])
    totals: dict[uuid.UUID, list[float]] = {}  # online, offline, latencia (suma, n), pérdida (suma, n)

    def add(rows):
        for cid, *vals in rows:
            acc = totals.setdefault(cid, [0.0] * 6)
            for i, v in enumerate(vals):
                acc[i] += v or 0

    r = ClientStatusRollup
    if wm is not None and start < wm:
        add(db.execute(
            select(r.client_id, func.sum(r.rounds_online), func.sum(r.rounds_offline), func.sum(r.latency_sum),
                   func.sum(r.ping_count), func.sum(r.loss_sum), func.sum(r.loss_count))
            .where(r.client_id.in_(client_ids), r.resolution == resolution, r.bucket >= start,
                   r.bucket < min(period.end, wm))
            .group_by(r.client_id)).all())
    tail_from = max(start, wm) if wm is not None else start
    if tail_from < period.end:
        # Mismo criterio que los resúmenes: la calidad solo cuenta con el cliente en línea.
        sm = ClientStatusSample
        online = sm.state == STATE_ONLINE
        lat = case((online, sm.latency_ms))
        loss = case((online, sm.packet_loss))
        add(db.execute(
            select(sm.client_id, func.sum(case((online, 1), else_=0)),
                   func.sum(case((sm.state == STATE_OFFLINE, 1), else_=0)),
                   func.sum(lat), func.count(lat), func.sum(loss), func.count(loss))
            .where(sm.client_id.in_(client_ids), sm.timestamp >= tail_from, sm.timestamp < period.end)
            .group_by(sm.client_id)).all())

    for cid, (online, offline, lat_sum, pings, loss_sum, loss_n) in totals.items():
        m = out[cid]
        if online + offline:
            m["availability_pct"] = round(online * 100 / (online + offline), 2)
        if pings:
            m["latency_avg_ms"] = round(lat_sum / pings, 2)
        if loss_n:
            m["packet_loss_avg_pct"] = round(loss_sum / loss_n, 2)

    s = EquipmentSnmpSample
    for cid, signal in db.execute(
            select(s.client_id, func.avg(s.signal_dbm))
            .where(s.client_id.in_(client_ids), s.timestamp >= period.start, s.timestamp < period.end,
                   s.signal_dbm.isnot(None))
            .group_by(s.client_id)).all():
        if signal is not None:
            out[cid]["signal_avg_dbm"] = round(float(signal), 1)

    for cid, h in latest_health(db, client_ids).items():
        if h.level != "unknown":
            out[cid]["health_score"] = h.score
    return {cid: m for cid, m in out.items() if any(v is not None for v in m.values())}


def _group_summary(metrics: dict[uuid.UUID, dict], peers: list[uuid.UUID], mine: dict) -> dict:
    """Mediana de los pares (sin el cliente) y qué parte de ellos está mejor que el cliente."""
    out = {}
    for k in METRICS:
        values = [metrics[p][k] for p in peers if p in metrics and metrics[p][k] is not None]
        own = mine.get(k)
        better = None
        if values and own is not None:
            n_better = sum(1 for v in values if (v > own if HIGHER_IS_BETTER[k] else v < own))
            better = round(n_better * 100 / len(values))
        out[k] = {"median": round(median(values), 2) if values else None, "clients": len(values),
                  "pct_peers_better": better}
    return out


def findings(mine: dict, router: dict | None, cfg: ClientHealthConfig) -> list[dict]:
    """Conclusiones sobre si un problema es del cliente o del nodo (router)."""
    out: list[dict] = []
    if router is None:
        return out
    name = router["name"]

    def med(k):
        return router["metrics"][k]["median"]

    a, ra = mine.get("availability_pct"), med("availability_pct")
    if a is not None and a < cfg.alert_availability_pct and ra is not None:
        if ra < cfg.alert_availability_pct:
            out.append({"scope": "node", "metric": "availability_pct",
                        "message": f"La disponibilidad baja ({_fmt(a, 2)} %) se repite en el router {name} "
                                   f"(mediana {_fmt(ra, 2)} %): parece un problema del nodo."})
        else:
            out.append({"scope": "client", "metric": "availability_pct",
                        "message": f"Disponibilidad de {_fmt(a, 2)} % frente a una mediana de {_fmt(ra, 2)} % en el "
                                   f"router {name}: el problema parece del enlace del cliente."})

    lat, rl = mine.get("latency_avg_ms"), med("latency_avg_ms")
    if lat is not None and rl is not None:
        if rl > cfg.alert_latency_p95_ms / 2 and lat > cfg.alert_latency_p95_ms / 2:
            out.append({"scope": "node", "metric": "latency_avg_ms",
                        "message": f"La latencia media es alta en todo el router {name} (mediana {rl:.0f} ms): "
                                   f"revisar el nodo o su enlace de salida."})
        elif lat - rl > max(10.0, rl * 0.5):
            out.append({"scope": "client", "metric": "latency_avg_ms",
                        "message": f"Latencia media de {lat:.0f} ms frente a {rl:.0f} ms en el router {name}: "
                                   f"revisar el enlace del cliente."})

    loss, rloss = mine.get("packet_loss_avg_pct"), med("packet_loss_avg_pct")
    if loss is not None and rloss is not None and loss > cfg.alert_packet_loss_pct:
        scope = "node" if rloss > cfg.alert_packet_loss_pct else "client"
        out.append({"scope": scope, "metric": "packet_loss_avg_pct",
                    "message": f"Pérdida media de {_fmt(loss)} % (mediana del router {name}: {_fmt(rloss)} %): "
                               + ("afecta a todo el nodo." if scope == "node" else "es propia del cliente.")})

    sig, rsig = mine.get("signal_avg_dbm"), med("signal_avg_dbm")
    if sig is not None and rsig is not None and rsig - sig >= 5:
        out.append({"scope": "client", "metric": "signal_avg_dbm",
                    "message": f"Señal media de {sig:.0f} dBm, {rsig - sig:.0f} dB peor que la mediana del router "
                               f"{name} ({rsig:.0f} dBm): revisar alineación, línea de vista o la antena."})
    return out


def compare_client(db: Session, client: Client, period: Period, cfg: ClientHealthConfig) -> dict:
    router = db.get(Router, client.router_id) if client.router_id else None
    plan = current_plan_of(db, client)
    router_peers = [cid for (cid,) in db.execute(
        select(Client.id).where(Client.router_id == client.router_id, Client.id != client.id))] if router else []
    plan_peers = [cid for (cid,) in db.execute(
        select(ClientPlan.cliente_id).where(ClientPlan.plan_id == plan.id, ClientPlan.estado == "activo",
                                            ClientPlan.cliente_id != client.id))] if plan else []

    metrics = client_metrics(db, list({client.id, *router_peers, *plan_peers}), period)
    mine = metrics.get(client.id, dict.fromkeys(METRICS))
    router_block = {"id": router.id, "name": router.name, "clients": len(router_peers),
                    "metrics": _group_summary(metrics, router_peers, mine)} if router else None
    plan_block = {"id": plan.id, "name": plan.name, "clients": len(plan_peers),
                  "metrics": _group_summary(metrics, plan_peers, mine)} if plan else None
    return {
        "period": {"start": period.start, "end": period.end, "resolution_seconds": period.resolution},
        "client": mine,
        "router": router_block,
        "plan": plan_block,
        "findings": findings(mine, router_block, cfg),
    }
