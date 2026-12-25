"""Fecha del último cambio de contraseña (base de la expiración de contraseñas).

Revision ID: 0055_user_password_changed_at
Revises: 0054_traffic_device_mac
"""
import sqlalchemy as sa

from alembic import op

revision = "0055_user_password_changed_at"
down_revision = "0054_traffic_device_mac"
branch_labels = None
depends_on = None


def upgrade() -> None:
    columns = {column["name"] for column in sa.inspect(op.get_bind()).get_columns("users")}
    if "password_changed_at" not in columns:
        op.add_column(
            "users",
            sa.Column("password_changed_at", sa.DateTime(timezone=True), nullable=True),
        )
    # Usuarios existentes: el reloj empieza en su fecha de alta.
    op.execute("UPDATE users SET password_changed_at = created_at WHERE password_changed_at IS NULL")


def downgrade() -> None:
    op.drop_column("users", "password_changed_at")
