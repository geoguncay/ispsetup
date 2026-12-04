"""Alembic: una sola cabeza, baseline aplicable y comprobación de versión."""
import sqlalchemy as sa
from alembic.script import ScriptDirectory

from app.core import migrations
from app.core.config import settings


def test_single_head_and_baseline_is_root():
    script = ScriptDirectory.from_config(migrations.alembic_config())
    assert len(script.get_heads()) == 1
    assert script.get_revision("0001_baseline").down_revision is None


def test_upgrade_to_head_creates_schema_and_is_idempotent(tmp_path, monkeypatch):
    url = f"sqlite:///{tmp_path / 'app.db'}"
    monkeypatch.setattr(settings, "DATABASE_URL", url)
    engine = sa.create_engine(url)

    migrations.upgrade_to_head(engine)
    tables = set(sa.inspect(engine).get_table_names())
    assert {"users", "routers", "clients", "alembic_version", "product_categories"} <= tables
    assert migrations.schema_is_current(engine)

    migrations.upgrade_to_head(engine)  # segunda vez: no falla ni cambia nada
    assert migrations.schema_is_current(engine)


def test_schema_is_not_current_on_empty_database(tmp_path):
    engine = sa.create_engine(f"sqlite:///{tmp_path / 'empty.db'}")
    assert migrations.schema_is_current(engine) is False


def test_migration_lock_is_noop_outside_postgres(tmp_path):
    engine = sa.create_engine(f"sqlite:///{tmp_path / 'x.db'}")
    with migrations.migration_lock(engine):
        pass
