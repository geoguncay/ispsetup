"""
Particiones mensuales de las tablas de muestras (traffic_samples, lb_interface_samples,
router_poll_ticks).

Fuente única de la lógica de particiones. Antes cada tick de 5 s ejecutaba un
`CREATE TABLE IF NOT EXISTS ... PARTITION OF` (DDL con locks sobre la tabla padre) desde
tres sitios. Ahora:
  - `ensure_partition_exists` solo ejecuta DDL la primera vez que un proceso ve un mes
    (memoria del proceso); el resto de ticks es una consulta a un set.
  - `ensure_partitions_ahead` la corre una tarea diaria de Celery y crea los próximos meses
    con margen, de modo que el camino caliente casi nunca llega a crear nada.
No se usa partición DEFAULT: si contuviera filas de un mes, `CREATE ... PARTITION OF` de ese
mes fallaría y habría que mover los datos a mano.
"""
import logging
from datetime import datetime

from sqlalchemy import text
from sqlalchemy.orm import Session

logger = logging.getLogger(__name__)

TRAFFIC_TABLE = "traffic_samples"
LB_TABLE = "lb_interface_samples"
TICKS_TABLE = "router_poll_ticks"
APP_TABLE = "app_usage_samples"
PARTITIONED_TABLES = (TRAFFIC_TABLE, LB_TABLE, TICKS_TABLE, APP_TABLE)

# Meses futuros que crea la tarea diaria además del actual.
MONTHS_AHEAD = 3

# (tabla, año, mes) ya verificados en este proceso.
_verified: set[tuple[str, int, int]] = set()


def _month_bounds(year: int, month: int) -> tuple[str, str]:
    next_year, next_month = (year + 1, 1) if month == 12 else (year, month + 1)
    return f"{year}-{month:02d}-01", f"{next_year}-{next_month:02d}-01"


def partition_name(table: str, year: int, month: int) -> str:
    return f"{table}_y{year}m{month:02d}"


def _add_months(year: int, month: int, n: int) -> tuple[int, int]:
    index = year * 12 + (month - 1) + n
    return index // 12, index % 12 + 1


def create_partition(db: Session, table: str, year: int, month: int) -> str:
    """Crea (si no existe) la partición del mes. Devuelve su nombre. No-op en SQLite."""
    if table not in PARTITIONED_TABLES:
        raise ValueError(f"Tabla no particionada: {table}")
    if db.bind.dialect.name == "sqlite":
        return table

    name = partition_name(table, year, month)
    start, end = _month_bounds(year, month)
    try:
        db.execute(text(
            f"CREATE TABLE IF NOT EXISTS {name} PARTITION OF {table} "
            f"FOR VALUES FROM ('{start}') TO ('{end}');"
        ))
        db.commit()
        _verified.add((table, year, month))
        logger.debug("Partición de base de datos verificada: %s", name)
    except Exception as e:
        db.rollback()
        logger.error("Error al crear partición %s: %s", name, e)
    return name


def ensure_partition_exists(db: Session, dt: datetime, table: str = TRAFFIC_TABLE) -> str:
    """
    Garantiza la partición del mes de `dt`. Seguro de llamar en el camino caliente: solo hace
    DDL la primera vez que este proceso ve ese mes (o si el intento anterior falló).
    """
    if (table, dt.year, dt.month) in _verified:
        return partition_name(table, dt.year, dt.month)
    return create_partition(db, table, dt.year, dt.month)


def ensure_partitions_ahead(db: Session, now: datetime, months_ahead: int = MONTHS_AHEAD) -> dict[str, list[str]]:
    """Crea el mes actual y los `months_ahead` siguientes de todas las tablas particionadas."""
    created: dict[str, list[str]] = {}
    for table in PARTITIONED_TABLES:
        created[table] = [
            create_partition(db, table, *_add_months(now.year, now.month, offset))
            for offset in range(months_ahead + 1)
        ]
    return created
