"""Alertas ampliadas: APs, salud de routers, WAN de respaldo, respaldos, resumen, línea de tiempo y seguimiento."""
import os
from datetime import timedelta

import pytest

from app.core.config import settings
from app.core.security import encrypt_secret
from app.models.alert import AlertEvent, AlertRule, BackupRun
from app.models.ap_monitoring import AccessPointOutage, AccessPointSnmpSample, AccessPointSnmpStatus
from app.models.load_balancer import LoadBalancer
from app.models.map_topology import MapAccessPoint
from app.models.router_resource_sample import RouterResourceSample
from app.models.system_settings import SystemSettings
from app.services import backup_jobs
from app.services.alerts.digest import build_digest, is_due, send_digest
from app.services.alerts.thresholds import evaluate_all
from app.services.notifications.alert_engine import evaluate_device_alert, failover_info
from tests.test_alerts import NOW, FakeRedis, Session, _db, _headers, _router, client  # noqa: F401


def _ap(db, name="AP-Norte", router=None, status="online", signal=-60.0, ccq=95.0, stations=10, **kw) -> MapAccessPoint:
    ap = MapAccessPoint(name=name, ip="10.10.0.2", router_id=router.id if router else None, snmp_enabled=True, active=True)
    db.add(ap)
    db.flush()
    db.add(AccessPointSnmpStatus(ap_id=ap.id, status=status, reachable=status != "offline", signal_dbm=signal,
                                 ccq=ccq, connected_stations=stations, checked_at=NOW, last_ok_at=kw.get("last_ok_at", NOW)))
    db.flush()
    return ap


def _ap_samples(db, ap, minutes=15, step=5, end=NOW, **values):
    t = end - timedelta(minutes=minutes)
    while t <= end:
        db.add(AccessPointSnmpSample(ap_id=ap.id, timestamp=t, reachable=True, **values))
        t += timedelta(minutes=step)
    db.commit()


def _rule(db, rule_type, threshold=0, duration=5, channels=None, **kw) -> AlertRule:
    rule = AlertRule(name=rule_type, rule_type=rule_type, threshold=threshold, duration_minutes=duration,
                     direction="down", channels=channels if channels is not None else ["telegram"], **kw)
    db.add(rule)
    db.commit()
    return rule


def _open(db):
    return db.query(AlertEvent).filter(AlertEvent.resolved_at.is_(None)).all()


# ── APs ──────────────────────────────────────────────────────────────────────
def test_ap_down_waits_for_duration_then_alerts_and_recovers():
    db = Session()
    ap = _ap(db, status="offline")
    db.add(AccessPointOutage(ap_id=ap.id, started_at=NOW - timedelta(minutes=3)))
    _rule(db, "ap_down", duration=5)
    notes = []
    evaluate_all(db, NOW, notify=lambda **kw: notes.append(kw))
    assert _open(db) == []  # 3 min < 5 min

    evaluate_all(db, NOW + timedelta(minutes=3), notify=lambda **kw: notes.append(kw))
    [ev] = _open(db)
    assert ev.alert_type == "ap_down" and ev.severity == "critical" and ev.entity_type == "AccessPoint"
    assert "AP-Norte" in notes[0]["html_text"]

    db.query(AccessPointSnmpStatus).filter_by(ap_id=ap.id).update({"status": "online"})
    db.commit()
    evaluate_all(db, NOW + timedelta(minutes=10), notify=lambda **kw: notes.append(kw))
    db.refresh(ev)
    assert ev.resolved_at is not None
    assert [t["label"] for t in ev.timeline] == ["Fuera de línea", "Normalizado"]
    assert "normalizado" in notes[-1]["html_text"]
    db.close()


def test_ap_low_signal_and_ccq_use_window_average_with_hysteresis():
    db = Session()
    weak = _ap(db, name="AP-Debil")
    good = _ap(db, name="AP-Bueno")
    _ap_samples(db, weak, signal_dbm=-80, ccq=50)
    _ap_samples(db, good, signal_dbm=-60, ccq=95)
    _rule(db, "ap_low_signal", threshold=-75, duration=15)
    _rule(db, "ap_low_ccq", threshold=60, duration=15)
    evaluate_all(db, NOW, notify=lambda **kw: None)
    assert sorted((e.alert_type, e.entity_name) for e in _open(db)) == [
        ("ap_low_ccq", "AP-Debil"), ("ap_low_signal", "AP-Debil")]

    # -74 dBm: ya no cruza el umbral pero está dentro de la histéresis (3 dB): sigue abierta
    db.query(AccessPointSnmpSample).delete()
    _ap_samples(db, weak, end=NOW + timedelta(minutes=20), signal_dbm=-74, ccq=90)
    evaluate_all(db, NOW + timedelta(minutes=20), notify=lambda **kw: None)
    assert [e.alert_type for e in _open(db)] == ["ap_low_signal"]
    db.close()


def test_ap_stations_drop_keeps_baseline_until_recovery():
    db = Session()
    ap = _ap(db, stations=4)
    _ap_samples(db, ap, connected_stations=20)
    _rule(db, "ap_stations_drop", threshold=50, duration=15)
    evaluate_all(db, NOW, notify=lambda **kw: None)
    [ev] = _open(db)
    assert ev.details["baseline"] == 20 and ev.details["current"] == 4

    # Una hora después el máximo reciente ya es bajo, pero la línea base del evento se conserva.
    db.query(AccessPointSnmpSample).delete()
    _ap_samples(db, ap, end=NOW + timedelta(hours=1), connected_stations=4)
    evaluate_all(db, NOW + timedelta(hours=1), notify=lambda **kw: None)
    assert len(_open(db)) == 1

    db.query(AccessPointSnmpStatus).update({"connected_stations": 18})
    db.commit()
    evaluate_all(db, NOW + timedelta(hours=2), notify=lambda **kw: None)
    assert _open(db) == []
    db.close()


# ── Salud de routers ─────────────────────────────────────────────────────────
def test_device_cpu_memory_and_temperature_rules():
    db = Session()
    r = _router(db)
    for i in range(10):
        db.add(RouterResourceSample(router_id=r.id, timestamp=NOW - timedelta(minutes=i), cpu_load=95,
                                    free_memory=50, total_memory=1000, temperature=80))
    db.commit()
    _rule(db, "device_cpu", threshold=90, duration=10)
    _rule(db, "device_memory", threshold=90, duration=10)
    _rule(db, "device_temperature", threshold=75, duration=10)
    notes = []
    evaluate_all(db, NOW, notify=lambda **kw: notes.append(kw))
    events = {e.alert_type: e for e in _open(db)}
    assert set(events) == {"device_cpu", "device_memory", "device_temperature"}
    assert events["device_memory"].details["value"] == pytest.approx(95.0)
    assert any("80 °C" in n["html_text"] for n in notes)
    db.close()


# ── WAN de respaldo ──────────────────────────────────────────────────────────
def _lb(db, algorithm="failover"):
    lb = LoadBalancer(name="LB-Matriz", ip="10.0.0.9", api_port=8728, api_username="a",
                      password_enc=encrypt_secret("x"), alert_notifications=True, algorithm=algorithm,
                      wan_links=[{"interface": "ether1", "name": "Fibra", "priority": 0},
                                 {"interface": "ether2", "name": "Starlink", "priority": 1}])
    db.add(lb)
    db.commit()
    return lb


def test_failover_info_only_when_primary_is_down():
    db = Session()
    lb = _lb(db)
    assert failover_info("load_balancer", lb, "degraded", ["ether1 (Fibra)"]) == {
        "primary": "ether1 (Fibra)", "active_backup": "ether2 (Starlink)"}
    assert failover_info("load_balancer", lb, "degraded", ["ether2 (Starlink)"]) is None
    lb.algorithm = "pcc"
    assert failover_info("load_balancer", lb, "degraded", ["ether1 (Fibra)"]) is None
    db.close()


@pytest.mark.asyncio
async def test_failover_alert_message_event_and_recovery():
    db = Session()
    lb = _lb(db)
    cache, sent = FakeRedis(), []
    await evaluate_device_alert(db=db, kind="load_balancer", device=lb, old_status="online", new_status="degraded",
                                now=NOW, cache=cache, wans_down=["ether1 (Fibra)"], dispatch_fn=lambda **kw: sent.append(kw))
    assert "Operando por WAN de respaldo" in sent[0]["html_text"]
    assert "Starlink" in sent[0]["html_text"] and sent[0]["event_type"] == "wan_failover"
    [ev] = _open(db)
    assert ev.alert_type == "wan_failover" and ev.details["failover"]["primary"] == "ether1 (Fibra)"

    await evaluate_device_alert(db=db, kind="load_balancer", device=lb, old_status="degraded", new_status="online",
                                now=NOW + timedelta(minutes=8), cache=cache, dispatch_fn=lambda **kw: sent.append(kw))
    assert "WAN principal restablecida" in sent[1]["html_text"]
    db.refresh(ev)
    assert ev.timeline[-1]["label"] == "WAN principal restablecida"
    db.close()


@pytest.mark.asyncio
async def test_connectivity_timeline_records_each_state_change():
    db = Session()
    r = _router(db)
    db.commit()
    cache = FakeRedis()
    for minute, (old, new) in enumerate([("online", "degraded"), ("degraded", "no_internet"),
                                         ("no_internet", "offline"), ("offline", "online")]):
        await evaluate_device_alert(db=db, kind="router", device=r, old_status=old, new_status=new,
                                    now=NOW + timedelta(minutes=minute), cache=cache, wans_down=["ether1"],
                                    dispatch_fn=lambda **kw: None)
    ev = db.query(AlertEvent).one()
    assert [t["label"] for t in ev.timeline] == [
        "Degradado (WAN caída)", "Sin salida a Internet", "Fuera de línea", "En línea"]
    assert ev.resolved_at is not None
    db.close()


# ── Respaldos ────────────────────────────────────────────────────────────────
@pytest.fixture
def backup_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "BACKUP_DIR", str(tmp_path))
    return tmp_path


def test_router_backup_saves_detects_changes_and_prunes(backup_dir):
    db = Session()
    db.query(SystemSettings).update({"backup_retention": 2})
    r = _router(db)
    db.commit()
    configs = iter([
        "# 2026-12-15 01:00:00 by RouterOS 7.25\n/ip address add address=10.0.0.1/24\n",
        "# 2026-12-16 01:00:00 by RouterOS 7.25\n/ip address add address=10.0.0.1/24\n",
        "# 2026-12-17 01:00:00 by RouterOS 7.25\n/ip address add address=10.0.0.2/24\n",
    ])
    runs = [backup_jobs.run_router_backup(db, r, now=NOW + timedelta(days=i), exporter=lambda _r: next(configs))
            for i in range(3)]
    assert [run.changed for run in runs] == [None, False, True]
    assert runs[0].filename is None  # podado por retención (2)
    assert os.path.exists(backup_jobs.full_path(runs[2].filename))

    def boom(_r):
        raise RuntimeError("timed out")

    failed = backup_jobs.run_router_backup(db, r, now=NOW + timedelta(days=4), exporter=boom)
    assert failed.status == "error" and "timed out" in failed.error
    with pytest.raises(ValueError):
        backup_jobs.full_path("../etc/passwd")
    db.close()


def test_scheduled_backups_run_once_per_day_after_hour(backup_dir, monkeypatch):
    db = Session()
    db.query(SystemSettings).update({"router_backup_enabled": True, "backup_hour": 3, "loc_timezone": "UTC"})
    _router(db)
    db.commit()
    exporter = lambda _r: "/system identity set name=x\n"  # noqa: E731
    early = NOW.replace(hour=2)
    assert backup_jobs.run_scheduled(db, early, exporter=exporter)["routers"] == 0
    assert backup_jobs.run_scheduled(db, NOW.replace(hour=4), exporter=exporter)["routers"] == 1
    assert backup_jobs.run_scheduled(db, NOW.replace(hour=5), exporter=exporter)["routers"] == 0
    assert backup_jobs.run_scheduled(db, NOW.replace(hour=4) + timedelta(days=1), exporter=exporter)["routers"] == 1
    db.close()


def test_backup_rules_alert_on_failure_or_staleness():
    db = Session()
    r = _router(db)
    db.commit()
    db.add(BackupRun(kind="system", target_id="system", target_name="Base de datos ISPSETUP", status="ok",
                     trigger="auto", created_at=NOW - timedelta(hours=30)))
    db.add(BackupRun(kind="router", target_id=str(r.id), target_name=r.name, status="error",
                     trigger="auto", error="timed out", created_at=NOW - timedelta(hours=1)))
    db.commit()
    _rule(db, "backup_system", threshold=26)
    _rule(db, "backup_router", threshold=26)
    notes = []
    evaluate_all(db, NOW, notify=lambda **kw: notes.append(kw))
    titles = sorted(e.title for e in _open(db))
    assert titles == ["Respaldo fallido: RB-Centro", "Sin respaldo reciente: Base de datos ISPSETUP"]

    db.add(BackupRun(kind="router", target_id=str(r.id), target_name=r.name, status="ok",
                     trigger="manual", created_at=NOW))
    db.commit()
    evaluate_all(db, NOW + timedelta(minutes=1), notify=lambda **kw: None)
    assert [e.entity_name for e in _open(db)] == ["Base de datos ISPSETUP"]
    db.close()


# ── Resumen periódico ────────────────────────────────────────────────────────
def test_digest_schedule_and_content():
    db = Session()
    cfg = db.query(SystemSettings).first()
    cfg.digest_enabled, cfg.digest_hour, cfg.digest_channels, cfg.loc_timezone = True, 8, ["telegram"], "UTC"
    db.add(AlertEvent(alert_type="router_down", severity="critical", entity_type="Router", entity_id="1",
                      entity_name="RB-1", dedup_key="a", title="Fuera de línea: RB-1",
                      started_at=NOW - timedelta(hours=3), last_seen_at=NOW, resolved_at=NOW - timedelta(hours=1)))
    db.add(AlertEvent(alert_type="ap_down", severity="critical", entity_type="AccessPoint", entity_id="2",
                      entity_name="AP-1", dedup_key="b", title="AP fuera de línea: AP-1",
                      started_at=NOW - timedelta(minutes=30), last_seen_at=NOW))
    db.add(BackupRun(kind="router", target_id="1", target_name="RB-1", status="ok", trigger="auto",
                     changed=True, created_at=NOW - timedelta(hours=2)))
    db.commit()

    html = build_digest(db, NOW - timedelta(days=1), NOW)
    assert "Alertas nuevas:</b> 2" in html
    assert "RB-1 — 2h 0m" in html
    assert "Activas ahora:</b> 1" in html and "AP fuera de línea: AP-1" in html
    assert "configuración cambiada en RB-1" in html

    at8 = NOW.replace(hour=8)
    assert is_due(cfg, at8) and not is_due(cfg, NOW.replace(hour=9))
    sent = []
    assert send_digest(db, at8, notify=lambda **kw: sent.append(kw)) is True
    assert sent[0]["channels"] == ["telegram"]
    assert send_digest(db, at8 + timedelta(minutes=30), notify=lambda **kw: sent.append(kw)) is False
    assert is_due(db.query(SystemSettings).first(), at8 + timedelta(days=1))
    db.close()


# ── API: seguimiento, recomendadas, resumen, respaldos ───────────────────────
def test_event_review_flow(client):  # noqa: F811
    h = _headers(client)
    db = Session()
    ev = AlertEvent(alert_type="ap_down", severity="critical", entity_type="AccessPoint", entity_id="x",
                    entity_name="AP-1", dedup_key="k", title="AP fuera de línea: AP-1", started_at=NOW, last_seen_at=NOW,
                    timeline=[{"at": NOW.isoformat(), "label": "Fuera de línea"}])
    db.add(ev)
    db.commit()
    eid = str(ev.id)
    db.close()

    taken = client.post(f"/api/alerts/events/{eid}/acknowledge", headers=h).json()
    assert taken["acknowledged_by"] == "Admin" and taken["review_status"] == "in_progress"
    noted = client.post(f"/api/alerts/events/{eid}/notes", headers=h, json={"text": "Se fue la luz en la torre"})
    assert noted.status_code == 201 and noted.json()["notes"][0]["text"] == "Se fue la luz en la torre"

    assert client.post(f"/api/alerts/events/{eid}/review", headers=h, json={"status": "reviewed"}).status_code == 422
    done = client.post(f"/api/alerts/events/{eid}/review", headers=h,
                       json={"status": "reviewed", "note": "Se reemplazó el UPS"}).json()
    assert done["review_status"] == "reviewed" and done["review_note"] == "Se reemplazó el UPS"

    listed = client.get("/api/alerts/events?state=all&review_status=reviewed", headers=h).json()
    assert listed["total"] == 1 and listed["items"][0]["notes_count"] == 1
    assert client.get(f"/api/alerts/events/{eid}", headers=h).json()["timeline"][0]["label"] == "Fuera de línea"


def test_rule_validation_and_recommended(client):  # noqa: F811
    h = _headers(client)
    bad = client.post("/api/alerts/rules", headers=h, json={"name": "Señal", "rule_type": "ap_low_signal", "threshold": 20})
    assert bad.status_code == 422
    ok = client.post("/api/alerts/rules", headers=h, json={"name": "Señal", "rule_type": "ap_low_signal", "threshold": -72})
    assert ok.status_code == 201

    created = client.post("/api/alerts/rules/recommended", headers=h).json()
    types = {r["rule_type"] for r in created}
    assert "ap_low_signal" not in types and {"ap_down", "device_cpu", "backup_router"} <= types
    assert all(r["channels"] == ["telegram"] for r in created)
    assert client.post("/api/alerts/rules/recommended", headers=h).json() == []


def test_digest_and_backup_settings_endpoints(client, backup_dir):  # noqa: F811
    h = _headers(client)
    res = client.put("/api/alerts/digest", headers=h, json={
        "digest_enabled": True, "digest_frequency": "weekly", "digest_hour": 7, "digest_weekday": 0,
        "digest_channels": ["telegram", "email"]})
    assert res.status_code == 200 and res.json()["digest_frequency"] == "weekly"

    res = client.put("/api/backups/settings", headers=h, json={
        "backup_auto_enabled": True, "router_backup_enabled": True, "backup_hour": 2, "backup_retention": 7})
    assert res.json()["backup_retention"] == 7

    db = Session()
    r = _router(db)
    db.commit()
    run = backup_jobs.run_router_backup(db, r, now=NOW, exporter=lambda _r: "/system identity set name=x\n")
    run_id = str(run.id)
    db.close()
    runs = client.get("/api/backups/runs?kind=router", headers=h).json()
    assert runs["total"] == 1 and runs["items"][0]["target_name"] == "RB-Centro"
    dl = client.get(f"/api/backups/runs/{run_id}/download", headers=h)
    assert dl.status_code == 200 and "identity" in dl.text


def test_router_backup_task_accepts_string_id(backup_dir, monkeypatch):
    from app.core import database
    from app.workers import backup as backup_worker

    db = Session()
    r = _router(db)
    db.commit()
    rid = str(r.id)
    db.close()
    monkeypatch.setattr(database, "SessionLocal", Session)
    # El worker recibe el id como texto (JSON de Celery); el export se simula.
    monkeypatch.setattr(backup_jobs.run_router_backup, "__defaults__",
                        ("auto", None, lambda _r: "/system identity set name=x\n"))
    out = backup_worker.run_router_backup.run(rid)
    assert out["ok"] is True and out["run_id"]
