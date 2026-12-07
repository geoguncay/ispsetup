from datetime import datetime, timezone

from sqlalchemy import create_engine, func, select
from sqlalchemy.orm import sessionmaker

from app.core.database import Base
from app.models.traffic_sample import TrafficSample
from app.services.bulk_insert import bulk_insert


def _session():
    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine, tables=[TrafficSample.__table__], checkfirst=True)
    return sessionmaker(bind=engine)()


def test_bulk_insert_aplica_default_de_id_y_filas_mixtas():
    import uuid
    db = _session()
    now = datetime.now(timezone.utc)
    base = {"rx_bytes": 1, "tx_bytes": 2, "rx_rate": 3, "tx_rate": 4, "timestamp": now}
    rows = [
        {**base, "router_id": uuid.uuid4(), "client_id": uuid.uuid4(), "interface_name": None,
         "rx_delta_bytes": 5, "tx_delta_bytes": 6},
        {**base, "router_id": uuid.uuid4(), "client_id": None, "interface_name": "ether1",
         "rx_delta_bytes": 0, "tx_delta_bytes": 0},
    ]
    assert bulk_insert(db, TrafficSample, rows) == 2
    db.commit()
    assert db.scalar(select(func.count()).select_from(TrafficSample)) == 2
    assert db.scalar(select(func.count(TrafficSample.id.distinct()))) == 2


def test_bulk_insert_vacio_no_hace_nada():
    db = _session()
    assert bulk_insert(db, TrafficSample, []) == 0
