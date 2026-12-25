"""
Modelo SQLAlchemy: User
"""
import uuid
from datetime import UTC, datetime

from sqlalchemy import JSON, Boolean, DateTime, Enum, Integer, String, Uuid, func
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class User(Base):
    __tablename__ = "users"

    # Uuid con native_uuid=False → guarda como string en SQLite,
    # como UUID nativo en PostgreSQL. Compatible con ambos dialectos.
    id: Mapped[uuid.UUID] = mapped_column(
        Uuid(native_uuid=False), primary_key=True, default=uuid.uuid4
    )
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    email: Mapped[str] = mapped_column(String(255), unique=True, index=True, nullable=False)
    hashed_password: Mapped[str] = mapped_column(String(255), nullable=False)
    # Fecha del último cambio de contraseña: base de la expiración (Ajustes > Seguridad).
    password_changed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, default=lambda: datetime.now(UTC)
    )
    role: Mapped[str] = mapped_column(
        Enum("admin", "technician", "viewer", name="user_role"),
        nullable=False,
        default="viewer",
    )
    active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    inactivity_timeout: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    avatar_url: Mapped[str | None] = mapped_column(String(500), nullable=True)
    operator_type: Mapped[str | None] = mapped_column(String(50), nullable=True)
    router_permissions: Mapped[str | None] = mapped_column(String(255), nullable=True)
    access_schedule: Mapped[str | None] = mapped_column(String(100), nullable=True)
    permissions: Mapped[str | None] = mapped_column(String(500), nullable=True)
    notification_preferences: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    # Marca de "leído" de las notificaciones: los avisos con cambios posteriores son no leídos.
    notifications_read_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    def __repr__(self) -> str:
        return f"<User id={self.id} email={self.email} role={self.role}>"
