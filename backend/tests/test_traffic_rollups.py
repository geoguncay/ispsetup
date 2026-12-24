import uuid
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import create_engine, func, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.database import Base
from app.models.router_poll_tick import RouterPollTick
from app.models.traffic_rollup import (
    RES_1D,
    RES_1H,
    RES_5M,
    TrafficClientRollup,
    TrafficRollupState,
    TrafficRouterRollup,
)
from app.models.traffic_sample import TrafficSample
from app.models.static_ip import StaticIP
from app.services import traffic_rollups as tr

BASE = datetime(2026, 12, 1, 0, 0, tzinfo=UTC)
ROUTER = uuid.UUID(int=1)
C1, C2 = uuid.UUID(int=11), uuid.UUID(int=12)


@pytest.fixture
def db():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine, tables=[
        TrafficSample.__table__, RouterPollTick.__table__, TrafficClientRollup.__table__,
        TrafficRouterRollup.__table__, TrafficRollupState.__table__, StaticIP.__table__,
    ])
    session = sessionmaker(bind=engine)()
    yield session
    session.close()


def _sample(ts, client, rx, tx, rxr=100, txr=50):
    return TrafficSample(router_id=ROUTER, client_id=client, rx_bytes=0, tx_bytes=0,
                         rx_delta_bytes=rx, tx_delta_bytes=tx, rx_rate=rxr, tx_rate=txr, timestamp=ts)


def _seed(db, hours=3, step=10, skip_ticks=None):
    """C1 siempre con tráfico; C2 casi siempre en 0. Un latido por tick (menos los saltados)."""
    n = 0
    for offset in range(0, hours * 3600, step):
        ts = BASE + timedelta(seconds=offset)
        db.add(_sample(ts, C1, 1000, 500, 100, 50))
        db.add(_sample(ts, C2, 10 if offset % 600 == 0 else 0, 0, 20, 0))
        if not (skip_ticks and skip_ticks[0] <= offset < skip_ticks[1]):
            db.add(RouterPollTick(timestamp=ts, router_id=ROUTER, ok=True, flow_ok=None, duration_ms=5))
        n += 1
    db.commit()
    return n


NOW = BASE + timedelta(hours=4)  # todo el crudo (3 h) queda cerrado


def test_rollup_sin_datos_no_hace_nada(db):
    report = tr.run_rollup(db, NOW)
    assert report.watermark_5m is None and report.windows_5m == 0


def test_rollup_coincide_con_el_crudo_y_es_idempotente(db):
    _seed(db)
    report = tr.run_rollup(db, NOW)
    assert report.windows_5m >= 1 and report.windows_1h >= 1
    v = tr.verify_rollups(db, BASE, BASE + timedelta(hours=3))
    assert v["ok"], v
    assert v["raw_total"] > 0

    counts = (db.scalar(select(func.count()).select_from(TrafficClientRollup)),
              db.scalar(select(func.count()).select_from(TrafficRouterRollup)))
    tr.run_rollup(db, NOW)
    tr.run_rollup(db, NOW)
    assert counts == (db.scalar(select(func.count()).select_from(TrafficClientRollup)),
                      db.scalar(select(func.count()).select_from(TrafficRouterRollup)))
    assert tr.verify_rollups(db, BASE, BASE + timedelta(hours=3))["ok"]
    # 3 h = 36 buckets de 5 min y 3 de 1 h por cliente
    assert db.scalar(select(func.count()).select_from(TrafficClientRollup).where(
        TrafficClientRollup.resolution == RES_5M, TrafficClientRollup.client_id == C1)) == 36
    assert db.scalar(select(func.count()).select_from(TrafficClientRollup).where(
        TrafficClientRollup.resolution == RES_1H, TrafficClientRollup.client_id == C1)) == 3


def test_valores_del_bucket_de_5_min(db):
    _seed(db)
    tr.run_rollup(db, NOW)
    row = db.scalars(select(TrafficClientRollup).where(
        TrafficClientRollup.resolution == RES_5M, TrafficClientRollup.client_id == C1,
        TrafficClientRollup.bucket == BASE.replace(tzinfo=None))).one()
    assert row.rx_bytes == 30 * 1000 and row.tx_bytes == 30 * 500   # 30 ticks de 10 s en 5 min
    assert row.rx_rate_sum == 30 * 100 and row.rx_rate_max == 100 and row.samples == 30


def test_router_suma_clientes_por_tick_y_cuenta_ticks(db):
    _seed(db)
    tr.run_rollup(db, NOW)
    row = db.scalars(select(TrafficRouterRollup).where(
        TrafficRouterRollup.resolution == RES_5M, TrafficRouterRollup.bucket == BASE.replace(tzinfo=None))).one()
    assert row.ticks_ok == 30 and row.ticks_with_data == 30
    assert row.rx_rate_sum == 30 * (100 + 20)        # tasa total de ambos clientes en cada tick
    assert row.rx_rate_max == 120                    # máximo de la SUMA por tick
    assert row.rx_bytes == 30 * 1000 + 10            # C2 solo aporta 10 B en el tick 0


def test_ticks_ok_refleja_un_corte_aunque_no_haya_muestras_perdidas(db):
    _seed(db, skip_ticks=(1200, 1500))  # 5 min sin latido (pero con filas de clientes)
    tr.run_rollup(db, NOW)
    ok = {b: t for b, t in db.execute(select(TrafficRouterRollup.bucket, TrafficRouterRollup.ticks_ok)
                                      .where(TrafficRouterRollup.resolution == RES_5M)).all()}
    assert ok[(BASE + timedelta(seconds=1200)).replace(tzinfo=None)] == 0
    assert ok[BASE.replace(tzinfo=None)] == 30


def test_router_inactivo_con_latido_tiene_fila_sin_bytes(db):
    for offset in range(0, 600, 10):
        db.add(RouterPollTick(timestamp=BASE + timedelta(seconds=offset), router_id=ROUTER, ok=True,
                              flow_ok=True, duration_ms=5))
    db.commit()
    tr.run_rollup(db, BASE + timedelta(hours=1))
    rows = db.scalars(select(TrafficRouterRollup).where(TrafficRouterRollup.resolution == RES_5M)).all()
    assert len(rows) == 2 and all(r.rx_bytes == 0 and r.ticks_ok == 30 for r in rows)


def test_router_rollup_lectures_include_unassigned_ip_samples(db):
    end = BASE + timedelta(hours=1)
    db.add_all([
        TrafficRollupState(key="5m", watermark=end),
        TrafficRollupState(key="1h", watermark=end),
        TrafficRouterRollup(
            resolution=RES_5M, bucket=BASE.replace(tzinfo=None), router_id=ROUTER,
            rx_bytes=100, tx_bytes=20, rx_rate_sum=0, tx_rate_sum=0,
            rx_rate_max=0, tx_rate_max=0, ticks_with_data=1, ticks_ok=1,
        ),
        TrafficSample(
            router_id=ROUTER, client_id=None, ip_address="192.0.2.44", interface_name=None,
            rx_bytes=500, tx_bytes=300, rx_delta_bytes=500, tx_delta_bytes=300,
            rx_rate=0, tx_rate=0, timestamp=BASE + timedelta(minutes=1),
        ),
    ])
    db.commit()

    assert tr.bucket_totals(db, BASE, BASE + timedelta(minutes=5), ROUTER) == [(BASE, 920)]
    assert tr.router_split_buckets(db, BASE, BASE + timedelta(minutes=5), ROUTER) == [(BASE, 600, 320)]
    assert tr.detailed_bucket_totals(db, BASE, BASE + timedelta(minutes=5), router_id=ROUTER) == [(BASE, 600, 320)]


def test_muestras_tardias_se_recalculan_dentro_del_solapamiento(db):
    _seed(db, hours=1)
    tr.run_rollup(db, BASE + timedelta(hours=1, minutes=3))
    late_ts = BASE + timedelta(minutes=57)  # dentro de los últimos 10 min ya calculados
    db.add(_sample(late_ts, C1, 999, 1))
    db.commit()
    tr.run_rollup(db, BASE + timedelta(hours=1, minutes=8))
    assert tr.verify_rollups(db, BASE, BASE + timedelta(hours=1))["5m"]["mismatched_clients"] == {}


def test_verify_detecta_diferencias(db):
    _seed(db, hours=1)
    tr.run_rollup(db, BASE + timedelta(hours=2))
    row = db.scalars(select(TrafficClientRollup).where(TrafficClientRollup.resolution == RES_5M)).first()
    row.rx_bytes += 1
    db.commit()
    v = tr.verify_rollups(db, BASE, BASE + timedelta(hours=1))
    assert v["ok"] is False and v["5m"]["mismatched_clients"]


def test_lectura_combina_rollup_y_crudo_posterior_a_la_marca(db):
    _seed(db, hours=3)
    # Rollup solo hasta ~1 h 55 min: el resto lo debe aportar el crudo.
    tr.run_rollup(db, BASE + timedelta(hours=2))
    assert tr.get_watermark(db, tr.KEY_5M) < BASE + timedelta(hours=3)
    end = BASE + timedelta(hours=3)
    for res in (RES_5M, RES_1H):
        series = tr.read_client_series(db, C1, BASE, end, res)
        assert sum(rx for _, rx, _ in series) == 1000 * 1080
        assert sum(tx for _, _, tx in series) == 500 * 1080


def test_lectura_de_router_promedio_cuenta_ticks(db):
    _seed(db, hours=3)
    tr.run_rollup(db, NOW)
    end = BASE + timedelta(hours=3)
    series = tr.read_router_series(db, ROUTER, BASE, end, RES_1H)
    assert len(series) == 3
    for point in series:
        assert point["ticks_ok"] == 360
        assert point["rx_rate_sum"] / point["ticks_ok"] == pytest.approx(120)


def test_sin_rollup_la_lectura_devuelve_none(db):
    assert tr.read_client_series(db, C1, BASE, BASE + timedelta(hours=1), RES_5M) is None
    assert tr.read_router_series(db, ROUTER, BASE, BASE + timedelta(hours=1), RES_1H) is None


def test_presupuesto_agotado_reanuda_en_la_siguiente_pasada(db):
    _seed(db, hours=3)
    first = tr.run_rollup(db, NOW, budget_seconds=-1)   # presupuesto ya vencido
    assert first.timed_out is True and first.windows_5m == 0
    second = tr.run_rollup(db, NOW)
    assert second.windows_5m >= 1 and tr.verify_rollups(db, BASE, BASE + timedelta(hours=3))["ok"]


# ── totales exactos por rango (reportes) ────────────────────────────────────

def _raw_total(db, a, b):
    return db.scalar(select(func.sum(TrafficSample.rx_delta_bytes + TrafficSample.tx_delta_bytes)).where(
        TrafficSample.client_id.is_not(None), TrafficSample.timestamp >= a, TrafficSample.timestamp <= b))


@pytest.mark.parametrize("a_off,b_off", [
    (0, 10800 - 10),           # todo el rango, b justo en la última muestra
    (123, 7777),               # bordes en mitad de bucket y de hora
    (3600, 7200),              # horas completas alineadas
    (3600 + 10, 3600 + 20),    # rango muy corto
    (5, 5),                    # un solo instante
    (0, 6 * 3600),             # b más allá del crudo y de la marca de agua
])
def test_totales_por_cliente_exactos_con_rollup_parcial(db, a_off, b_off):
    _seed(db, hours=3)
    tr.run_rollup(db, BASE + timedelta(hours=2, minutes=20))  # marca de agua ~2 h 15 min
    a, b = BASE + timedelta(seconds=a_off), BASE + timedelta(seconds=b_off)
    totals = tr.totals_by_client(db, a, b)
    assert sum(totals.values()) == (_raw_total(db, a, b) or 0)
    hours = tr.totals_by_hour_of_day(db, a, b)
    assert sum(hours.values()) == (_raw_total(db, a, b) or 0)


def test_segments_no_solapan_ni_dejan_huecos():
    a, b = BASE + timedelta(seconds=123), BASE + timedelta(hours=5, seconds=77)
    wm1, wm5 = BASE + timedelta(hours=4), BASE + timedelta(hours=4, minutes=55)
    parts = tr.segments(a, b, wm1, wm5)
    assert parts[0][1] == a and parts[-1][2] == b and parts[-1][0] == 0
    for (_, _, end_prev), (_, start_next, _) in zip(parts, parts[1:]):
        assert end_prev == start_next
    assert any(res == RES_1H for res, _, _ in parts) and any(res == RES_5M for res, _, _ in parts)


def test_totales_sin_rollup_devuelven_none(db):
    assert tr.totals_by_client(db, BASE, BASE + timedelta(hours=1)) is None
    assert tr.totals_by_hour_of_day(db, BASE, BASE + timedelta(hours=1)) is None


def test_agrupacion_para_graficas():
    series = [(BASE + timedelta(minutes=5 * i), 10, 1) for i in range(24)]  # 2 h en 5 min
    assert tr.client_volume_points(series, 3600) == [(BASE, 120, 12), (BASE + timedelta(hours=1), 120, 12)]
    router = [{"bucket": BASE + timedelta(minutes=5 * i), "rx_rate_sum": 600, "tx_rate_sum": 300,
               "ticks_ok": 30, "ticks_with_data": 28} for i in range(12)]
    ((b, rx, tx),) = tr.router_rate_points(router, 3600)
    assert (rx, tx) == (20.0, 10.0)   # 7200 / 360 ticks con cobertura
    legacy = [{**p, "ticks_ok": 0} for p in router]
    assert tr.router_rate_points(legacy, 3600)[0][1] == pytest.approx(7200 / 336)


# ── rollup diario ─────────────────────────────────────────────────────────────

def _seed_days(db, days, step=300):
    for offset in range(0, days * 86400, step):
        ts = BASE + timedelta(seconds=offset)
        db.add(_sample(ts, C1, 1000, 500))
        db.add(RouterPollTick(timestamp=ts, router_id=ROUTER, ok=True, flow_ok=None, duration_ms=5))
    db.commit()


@pytest.mark.parametrize("offset_min", [0, -300])
def test_rollup_diario_coincide_con_el_crudo_e_idempotente(db, monkeypatch, offset_min):
    monkeypatch.setattr(tr.settings, "TRAFFIC_ROLLUP_DAY_OFFSET_MINUTES", offset_min)
    _seed_days(db, 4)
    now = BASE + timedelta(days=4, hours=1)
    report = tr.run_rollup(db, now)
    assert report.watermark_1d is not None and report.windows_1d >= 1
    rows = db.execute(select(TrafficClientRollup).where(TrafficClientRollup.resolution == RES_1D)).scalars().all()
    assert rows
    for row in rows:
        start = tr.aware(row.bucket)
        # el día empieza a medianoche local: UTC - desfase
        assert (start.hour * 60 + start.minute + offset_min) % 1440 == 0
    wm = tr.get_watermark(db, tr.KEY_1D)
    assert sum(r.rx_bytes + r.tx_bytes for r in rows) == _raw_total(db, min(tr.aware(r.bucket) for r in rows), wm - timedelta(microseconds=1))
    before = db.execute(select(func.count()).select_from(TrafficClientRollup)).scalar()
    tr.run_rollup(db, now)  # idempotente
    assert db.execute(select(func.count()).select_from(TrafficClientRollup)).scalar() == before
    assert tr.verify_rollups(db, BASE, now)["ok"]


def test_totales_con_rollup_diario_son_exactos(db, monkeypatch):
    monkeypatch.setattr(tr.settings, "TRAFFIC_ROLLUP_DAY_OFFSET_MINUTES", -300)
    _seed_days(db, 5)
    tr.run_rollup(db, BASE + timedelta(days=5, hours=2))
    a, b = BASE + timedelta(hours=3, seconds=17), BASE + timedelta(days=4, hours=9, seconds=41)
    parts = tr.segments(a, b, tr.get_watermark(db, tr.KEY_1H), tr.get_watermark(db, tr.KEY_5M),
                        tr.get_watermark(db, tr.KEY_1D))
    assert any(res == RES_1D for res, _, _ in parts)
    for (_, _, end_prev), (_, start_next, _) in zip(parts, parts[1:]):
        assert end_prev == start_next
    totals = tr.totals_by_client(db, a, b)
    assert sum(totals.values()) == _raw_total(db, a, b)


def test_lectura_de_serie_diaria_combina_rollup_y_crudo(db, monkeypatch):
    monkeypatch.setattr(tr.settings, "TRAFFIC_ROLLUP_DAY_OFFSET_MINUTES", -300)
    _seed_days(db, 4)
    tr.run_rollup(db, BASE + timedelta(days=3, hours=6))
    series = tr.read_client_series(db, C1, BASE, BASE + timedelta(days=4), RES_1D)
    assert sum(rx + tx for _, rx, tx in series) == _raw_total(db, tr.floor_to(BASE, RES_1D), BASE + timedelta(days=4))
    assert all((tr.aware(b).hour * 60 + tr.aware(b).minute - 300) % 1440 == 0 for b, _, _ in series)


def test_rollup_diario_no_se_calcula_si_el_horario_no_esta_cerrado(db):
    _seed(db, hours=3)
    report = tr.run_rollup(db, NOW)
    assert report.watermark_1d is None  # ni un día completo todavía


def test_totales_se_limitan_a_los_clientes_indicados(db):
    _seed(db)
    tr.run_rollup(db, NOW)
    everyone = tr.totals_by_client(db, BASE, BASE + timedelta(hours=3))
    only_c1 = tr.totals_by_client(db, BASE, BASE + timedelta(hours=3), [C1])
    assert set(only_c1) == {C1}
    assert only_c1[C1] == everyone[C1]
    assert tr.totals_by_client(db, BASE, BASE + timedelta(hours=3), []) == {}
