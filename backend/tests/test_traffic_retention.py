import uuid
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import create_engine, func, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.config import settings
from app.core.database import Base
from app.models.router_poll_tick import RouterPollTick
from app.models.traffic_rollup import RES_1D, RES_1H, RES_5M, TrafficClientRollup, TrafficRollupState, TrafficRouterRollup
from app.models.traffic_sample import TrafficSample
from app.services import traffic_retention as ret
from app.services import traffic_rollups as tr

NOW = datetime(2026, 12, 15, 12, 0, tzinfo=timezone.utc)
ROUTER = uuid.UUID(int=1)
CLIENT = uuid.UUID(int=11)


@pytest.fixture
def db():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine, tables=[
        TrafficSample.__table__, RouterPollTick.__table__, TrafficClientRollup.__table__,
        TrafficRouterRollup.__table__, TrafficRollupState.__table__,
    ])
    session = sessionmaker(bind=engine)()
    yield session
    session.close()


def test_partition_end():
    assert ret.partition_end("traffic_samples_y2026m11", "traffic_samples") == datetime(2026, 12, 1, tzinfo=timezone.utc)
    assert ret.partition_end("traffic_samples_y2026m12", "traffic_samples") == datetime(2027, 1, 1, tzinfo=timezone.utc)
    assert ret.partition_end("router_poll_ticks_y2026m01", "traffic_samples") is None
    assert ret.partition_end("traffic_samples_pkey", "traffic_samples") is None


def test_expired_partitions_respeta_retencion_y_cobertura():
    names = [f"traffic_samples_y2026m{m:02d}" for m in range(8, 13)]  # ago..dic
    covered = datetime(2026, 12, 15, tzinfo=timezone.utc)
    drop, skipped = ret.expired_partitions(names, "traffic_samples", NOW, 45, covered, covered)
    # corte = 31 oct: vencidas las que terminan <= 31 oct (ago, sep y oct termina 1 nov -> se conserva)
    assert drop == ["traffic_samples_y2026m08", "traffic_samples_y2026m09"]
    assert skipped == {}

    # Sin cobertura del rollup nada se elimina, y se explica por qué.
    behind = datetime(2026, 8, 15, tzinfo=timezone.utc)
    drop, skipped = ret.expired_partitions(names, "traffic_samples", NOW, 45, behind, behind)
    assert drop == [] and set(skipped) == {"traffic_samples_y2026m08", "traffic_samples_y2026m09"}
    drop, _ = ret.expired_partitions(names, "traffic_samples", NOW, 45, None, None)
    assert drop == []


def test_nunca_elimina_el_mes_en_curso_ni_futuros():
    names = ["traffic_samples_y2026m12", "traffic_samples_y2027m01"]
    far = datetime(2030, 1, 1, tzinfo=timezone.utc)
    drop, _ = ret.expired_partitions(names, "traffic_samples", NOW, 7, far, far)
    assert drop == []


def test_retencion_minima_y_desactivada_por_defecto(monkeypatch):
    monkeypatch.setattr(settings, "TRAFFIC_RAW_RETENTION_DAYS", 0)
    assert ret.raw_retention_days() == 0
    monkeypatch.setattr(settings, "TRAFFIC_RAW_RETENTION_DAYS", 2)
    assert ret.raw_retention_days() == ret.MIN_RAW_RETENTION_DAYS


def test_raw_horizon_exige_bandera_de_lectura_activa(monkeypatch):
    monkeypatch.setattr(settings, "TRAFFIC_RAW_RETENTION_DAYS", 45)
    monkeypatch.setattr(settings, "TRAFFIC_ROLLUP_READS", False)
    assert ret.raw_horizon(NOW) is None
    monkeypatch.setattr(settings, "TRAFFIC_ROLLUP_READS", True)
    assert ret.raw_horizon(NOW) == datetime(2026, 10, 1, tzinfo=timezone.utc)   # mes de (15 dic - 45 d)


def test_purga_de_crudo_omitida_sin_bandera(db, monkeypatch):
    monkeypatch.setattr(settings, "TRAFFIC_RAW_RETENTION_DAYS", 45)
    monkeypatch.setattr(settings, "TRAFFIC_ROLLUP_READS", False)
    report = ret.run_retention(db, NOW)
    assert report.dropped_partitions == []
    assert any("TRAFFIC_ROLLUP_READS" in n for n in report.notes)


def _rollup_rows(db, days_back_list):
    for res in (RES_5M, RES_1H):
        for d in days_back_list:
            bucket = (NOW - timedelta(days=d)).replace(minute=0, second=0, microsecond=0)
            db.add(TrafficClientRollup(resolution=res, bucket=bucket, client_id=CLIENT, rx_bytes=1))
            db.add(TrafficRouterRollup(resolution=res, bucket=bucket, router_id=ROUTER, rx_bytes=1))
    db.commit()


def test_purga_de_agregados_por_resolucion(db, monkeypatch):
    monkeypatch.setattr(settings, "TRAFFIC_ROLLUP_5M_RETENTION_DAYS", 180)
    monkeypatch.setattr(settings, "TRAFFIC_ROLLUP_1H_RETENTION_DAYS", 730)
    _rollup_rows(db, [10, 100, 200, 400, 800])
    tr.set_watermark(db, tr.KEY_1D, NOW)  # el diario ya cubre lo que se purga de 1 h
    db.commit()
    report = ret.run_retention(db, NOW)
    # 5 min: se van los de 200, 400 y 800 d (x2 tablas); 1 h: solo el de 800 d (x2 tablas)
    assert report.deleted_rollup_rows == {"5m": 6, "1h": 2}
    left = {(r, ) for r in db.scalars(select(TrafficClientRollup.resolution)).all()}
    assert db.scalar(select(func.count()).select_from(TrafficClientRollup).where(
        TrafficClientRollup.resolution == RES_5M)) == 2
    assert db.scalar(select(func.count()).select_from(TrafficClientRollup).where(
        TrafficClientRollup.resolution == RES_1H)) == 4
    # idempotente
    assert ret.run_retention(db, NOW).deleted_rollup_rows == {"5m": 0, "1h": 0}


def test_purga_de_1h_exige_agregados_diarios(db, monkeypatch):
    monkeypatch.setattr(settings, "TRAFFIC_ROLLUP_5M_RETENTION_DAYS", 0)
    monkeypatch.setattr(settings, "TRAFFIC_ROLLUP_1H_RETENTION_DAYS", 730)
    _rollup_rows(db, [10, 800])
    report = ret.run_retention(db, NOW)           # sin marca '1d': no se borra nada de 1 h
    assert report.deleted_rollup_rows == {} and report.notes
    tr.set_watermark(db, tr.KEY_1D, NOW - timedelta(days=900))  # el diario solo llega a hace 900 d
    db.commit()
    assert ret.run_retention(db, NOW).deleted_rollup_rows == {"1h": 0}  # 800 d > 900 d de cobertura: se conserva
    tr.set_watermark(db, tr.KEY_1D, NOW - timedelta(days=100))
    db.commit()
    assert ret.run_retention(db, NOW).deleted_rollup_rows == {"1h": 2}


def test_purga_de_agregados_diarios(db, monkeypatch):
    monkeypatch.setattr(settings, "TRAFFIC_ROLLUP_5M_RETENTION_DAYS", 0)
    monkeypatch.setattr(settings, "TRAFFIC_ROLLUP_1H_RETENTION_DAYS", 0)
    monkeypatch.setattr(settings, "TRAFFIC_ROLLUP_1D_RETENTION_DAYS", 365)
    for days in (10, 400):
        for model, key in ((TrafficClientRollup, {"client_id": CLIENT}), (TrafficRouterRollup, {"router_id": ROUTER})):
            db.add(model(resolution=RES_1D, bucket=NOW - timedelta(days=days), **key))
    db.commit()
    assert ret.run_retention(db, NOW).deleted_rollup_rows == {"1d": 2}


def test_cero_desactiva_la_purga_de_agregados(db, monkeypatch):
    monkeypatch.setattr(settings, "TRAFFIC_ROLLUP_5M_RETENTION_DAYS", 0)
    monkeypatch.setattr(settings, "TRAFFIC_ROLLUP_1H_RETENTION_DAYS", 0)
    _rollup_rows(db, [10, 4000])
    assert ret.run_retention(db, NOW).deleted_rollup_rows == {}
    assert db.scalar(select(func.count()).select_from(TrafficClientRollup)) == 4


def test_huecos_de_cobertura_desde_agregados(db):
    start = datetime(2026, 6, 1, 0, 0, tzinfo=timezone.utc)
    for i in range(12 * 4):                     # 4 h de buckets de 5 min
        if 24 <= i < 36:                        # 1 h sin bucket cubierto (i=24..35)
            continue
        db.add(TrafficRouterRollup(resolution=RES_5M, bucket=start + timedelta(minutes=5 * i), router_id=ROUTER,
                                   ticks_ok=60, ticks_with_data=60))
    # un bucket con muy pocos ticks no cuenta como cubierto
    db.add(TrafficRouterRollup(resolution=RES_5M, bucket=start + timedelta(minutes=5 * 24), router_id=ROUTER,
                               ticks_ok=3, ticks_with_data=3))
    db.commit()
    gaps = tr.router_coverage_gaps(db, ROUTER, start, start + timedelta(hours=4))
    assert gaps == [(start + timedelta(hours=2), start + timedelta(hours=3))]
    # sin ningún dato: todo el rango es hueco
    assert tr.router_coverage_gaps(db, uuid.UUID(int=9), start, start + timedelta(hours=1)) == [
        (start, start + timedelta(hours=1))]
    # historia previa al latido: ticks_with_data basta como evidencia
    db.add(TrafficRouterRollup(resolution=RES_5M, bucket=start - timedelta(hours=1), router_id=uuid.UUID(int=5),
                               ticks_ok=0, ticks_with_data=60))
    db.commit()
    assert tr.router_coverage_gaps(db, uuid.UUID(int=5), start - timedelta(hours=1), start - timedelta(minutes=55)) == []


def test_criterios_de_decision_del_reporte():
    from scripts.traffic_storage_report import decide

    sin_datos = decide(0, 0, 0, None, 45)
    assert len(sin_datos) == 1 and "no se puede decidir" in sin_datos[0]

    pequeno = decide(client_rows_24h=1_000_000, client_rows_1h=40_000, zero_rows_1h=4_000, bytes_per_row=300, raw_days=45)
    assert "no conviene" in pequeno[0]
    assert pequeno[1].endswith("no.") or "no." in pequeno[1]
    assert pequeno[2].endswith("-> no.")

    grande = decide(client_rows_24h=500_000_000, client_rows_1h=21_000_000, zero_rows_1h=9_000_000,
                    bytes_per_row=300, raw_days=45)
    assert "SÍ conviene" in grande[0] and "SÍ" in grande[1] and "SÍ, evaluar TimescaleDB" in grande[2]
