"""Salud de clientes: configuración, alertas y puntaje diario."""
import uuid
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.database import Base
from app.models.client_status import ClientStatus
from app.models.client_status_history import ClientHealthDaily
from app.models.equipment_snmp import EquipmentSnmpSample
from app.models.traffic_rollup import RES_1H, TrafficClientRollup
from app.schemas.client_health import ClientHealthConfig, parse_config
from app.services import client_health as ch
from app.services import client_stats as cs

NOW = datetime(2026, 12, 20, 12, 0, tzinfo=timezone.utc)
CID = uuid.UUID(int=10)


@pytest.fixture
def db():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    session = sessionmaker(bind=engine)()
    yield session
    session.close()


def _avail(pct=None, ongoing=None):
    return {"availability_pct": pct, "outages": {"ongoing": ongoing}}


def _quality(p95=None, loss=None):
    return {"latency_p95_ms": p95, "packet_loss_avg_pct": loss}


PLAN = SimpleNamespace(speed_down_kbps=0, speed_down_mbps=10)


def test_config_defaults_validation_and_fallback():
    cfg = ClientHealthConfig()
    assert cfg.weights.availability == 30 and cfg.alert_availability_pct == 95.0
    with pytest.raises(ValueError):
        ClientHealthConfig(weights={"availability": 0, "quality": 0, "radio": 0, "billing": 0, "support": 0})
    with pytest.raises(ValueError):
        ClientHealthConfig(latency_good_ms=200, latency_bad_ms=100)
    # Guardada inválida o ausente: la de por defecto.
    assert parse_config(None) == cfg and parse_config({"saturation_pct": 5}) == cfg
    assert parse_config({"saturation_pct": 80}).saturation_pct == 80


def test_health_score_uses_configured_weights_and_scales():
    avail, quality = {"availability_pct": 95.0}, {"latency_p95_ms": None}
    radio, billing = {"devices": []}, {"on_time_pct": None, "overdue_debt": 0}
    support = {"tickets": 0}
    default = cs.health_score(avail, quality, radio, billing, support)
    # 95 % entre 90 (0) y 99,5 (100) → 52,6; con soporte 100 y pesos 30/10 → 64,5.
    assert default["components"]["availability"]["score"] == pytest.approx(52.6)
    assert default["score"] == pytest.approx(64.5, abs=0.1) and default["level"] == "fair"

    cfg = ClientHealthConfig(availability_bad_pct=80, weights={"availability": 100, "quality": 0, "radio": 0,
                                                               "billing": 0, "support": 0})
    custom = cs.health_score(avail, quality, radio, billing, support, cfg)
    assert custom["score"] == pytest.approx(76.9, abs=0.1)  # (95-80)/(99,5-80)
    assert custom["components"]["support"]["weight"] == 0


def test_alerts_network_thresholds(db):
    client = SimpleNamespace(id=CID, active=True)
    cfg = ClientHealthConfig()
    alerts = ch.compute_alerts(db, client, NOW, cfg, _avail(92.0, {"duration_seconds": 3 * 3600}),
                               _quality(p95=180, loss=7.5), PLAN)
    codes = [a["code"] for a in alerts]
    assert codes[:2] == ["outage", "low_availability"]  # críticas primero
    assert set(codes) == {"outage", "low_availability", "high_latency", "packet_loss"}
    assert "3,0 h" in alerts[0]["message"] and "92,00 %" in alerts[1]["message"]

    # Todo dentro de los umbrales, corte corto: sin alertas.
    assert ch.compute_alerts(db, client, NOW, cfg, _avail(99.9, {"duration_seconds": 600}), _quality(20, 0), PLAN) == []
    # Suspendido: no hay alertas de red.
    assert ch.compute_alerts(db, SimpleNamespace(id=CID, active=False), NOW, cfg, _avail(50.0), _quality(500, 50),
                             PLAN) == []


def test_alerts_signal_mac_and_saturation(db):
    for days_ago, signal in ((5, -62.0), (3, -64.0), (0.5, -70.0)):  # bajada de 7 dB
        db.add(EquipmentSnmpSample(client_id=CID, ip="10.1.1.2", timestamp=NOW - timedelta(days=days_ago),
                                   signal_dbm=signal))
    # Otra antena débil, recién monitoreada (sin semana anterior): igual avisa.
    db.add(EquipmentSnmpSample(client_id=CID, ip="10.1.1.3", timestamp=NOW - timedelta(hours=2), signal_dbm=-78.0))
    db.add(ClientStatus(client_id=CID, online=True, mac_mismatch=True, mac_detected="AA:BB:CC:DD:EE:FF",
                        checked_at=NOW))
    for h in range(25):  # 25 h a ≥90 % de 10 Mbps en la semana
        db.add(TrafficClientRollup(resolution=RES_1H, bucket=NOW - timedelta(hours=h + 1), client_id=CID,
                                   rx_rate_max=9_500_000))
    db.commit()

    alerts = ch.compute_alerts(db, SimpleNamespace(id=CID, active=True), NOW, ClientHealthConfig(),
                               _avail(), _quality(), PLAN)
    by_code = {a["code"]: a["message"] for a in alerts}
    assert "bajó 7 dB" in by_code["signal_drop"] and "10.1.1.2" in by_code["signal_drop"]
    assert "10.1.1.3" in by_code["weak_signal"]
    assert "AA:BB:CC:DD:EE:FF" in by_code["mac_mismatch"]
    assert by_code["plan_saturation"].startswith("25 h")

    # Umbral de saturación más alto que las horas vistas: sin alerta.
    alerts = ch.compute_alerts(db, SimpleNamespace(id=CID, active=True), NOW,
                               ClientHealthConfig(alert_saturated_hours_week=30), _avail(), _quality(), PLAN)
    assert "plan_saturation" not in {a["code"] for a in alerts}


def test_purge_and_history_and_latest(db):
    other = uuid.UUID(int=11)
    for cid, day_offset, score in ((CID, 0, 90.0), (CID, 1, 70.0), (CID, 500, 10.0), (other, 3, 40.0)):
        db.add(ClientHealthDaily(client_id=cid, day=(NOW - timedelta(days=day_offset)).date(), score=score,
                                 level=cs.health_level(score), alert_count=0, computed_at=NOW))
    db.commit()
    assert ch.purge_old(db, NOW) == 1
    hist = ch.health_history(db, CID, NOW - timedelta(days=7), NOW)
    assert [h["score"] for h in hist] == [70.0, 90.0]
    latest = ch.latest_health(db, [CID, other])
    assert latest[CID].score == 90.0 and latest[other].level == "poor"
