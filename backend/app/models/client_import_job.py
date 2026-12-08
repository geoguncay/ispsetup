import uuid
from datetime import datetime
from typing import Optional

from sqlalchemy import JSON, DateTime, ForeignKey, Integer, String, Text, Uuid
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.sql import func

from app.core.database import Base


class ClientImportJob(Base):
    """Importación masiva de clientes ejecutada en segundo plano (ver app/workers/client_import.py)."""

    __tablename__ = "client_import_jobs"

    id: Mapped[uuid.UUID] = mapped_column(Uuid(native_uuid=False), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        Uuid(native_uuid=False), ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    # pending | running | done | failed
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="pending", index=True)
    total: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    processed: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    imported_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    updated_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    on_duplicate: Mapped[str] = mapped_column(String(10), nullable=False, default="skip")
    failed_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    sync_pending_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    # Filas a importar. Contiene contraseñas PPPoE: se vacía al terminar (éxito o fallo).
    payload: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    failures: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    error: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    started_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    finished_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
