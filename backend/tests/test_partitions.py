from datetime import datetime
from unittest.mock import MagicMock

import pytest

from app.services import partitions
from app.services.partitions import (
    APP_TABLE,
    LB_TABLE,
    TICKS_TABLE,
    TRAFFIC_TABLE,
    _add_months,
    ensure_partition_exists,
    ensure_partitions_ahead,
    partition_name,
)


def _pg_db():
    db = MagicMock()
    db.bind.dialect.name = "postgresql"
    return db


@pytest.fixture(autouse=True)
def _reset_cache():
    partitions._verified.clear()
    yield
    partitions._verified.clear()


def test_add_months_cruza_anio():
    assert _add_months(2026, 11, 3) == (2027, 2)
    assert _add_months(2026, 12, 1) == (2027, 1)
    assert _add_months(2026, 1, 0) == (2026, 1)


def test_ddl_solo_la_primera_vez_por_mes():
    db = _pg_db()
    dt = datetime(2026, 12, 7)
    for _ in range(5):
        assert ensure_partition_exists(db, dt) == "traffic_samples_y2026m12"
    assert db.execute.call_count == 1
    sql = str(db.execute.call_args[0][0])
    assert "FROM ('2026-12-01') TO ('2027-01-01')" in sql


def test_un_fallo_no_se_memoriza():
    db = _pg_db()
    db.execute.side_effect = [RuntimeError("boom"), None]
    dt = datetime(2026, 12, 7)
    ensure_partition_exists(db, dt)
    ensure_partition_exists(db, dt)
    assert db.execute.call_count == 2


def test_tablas_independientes():
    db = _pg_db()
    dt = datetime(2026, 12, 7)
    ensure_partition_exists(db, dt, TRAFFIC_TABLE)
    ensure_partition_exists(db, dt, LB_TABLE)
    assert db.execute.call_count == 2


def test_ahead_crea_actual_y_siguientes_en_ambas_tablas():
    db = _pg_db()
    created = ensure_partitions_ahead(db, datetime(2026, 11, 15), months_ahead=3)
    assert created[TRAFFIC_TABLE] == [partition_name(TRAFFIC_TABLE, *ym) for ym in
                                      [(2026, 11), (2026, 12), (2027, 1), (2027, 2)]]
    assert len(created[LB_TABLE]) == 4
    assert len(created[TICKS_TABLE]) == 4
    assert len(created[APP_TABLE]) == 4
    assert db.execute.call_count == 16


def test_sqlite_no_hace_ddl():
    db = MagicMock()
    db.bind.dialect.name = "sqlite"
    assert ensure_partition_exists(db, datetime(2026, 12, 7)) == "traffic_samples"
    db.execute.assert_not_called()
