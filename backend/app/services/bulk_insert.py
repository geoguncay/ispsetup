"""Inserción por lotes de muestras sin pasar por objetos ORM."""
from sqlalchemy import insert
from sqlalchemy.orm import Session


def bulk_insert(db: Session, model, rows: list[dict]) -> int:
    """
    Inserta `rows` (diccionarios con las mismas claves) con una sola sentencia `executemany`.
    Los valores por defecto de Python (p. ej. `id`) se aplican igual que con el ORM. No hace
    commit: lo decide quien llama. Devuelve el número de filas.
    """
    if not rows:
        return 0
    db.execute(insert(model), rows)
    return len(rows)
