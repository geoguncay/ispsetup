"""
Modelo SQLAlchemy: ClientDocument (contratos, copias de cédula y otros archivos del cliente).

El archivo vive en el almacén privado (ver app/core/storage.py), nunca bajo /static: se descarga
solo por un endpoint autenticado.
"""
import uuid
from datetime import datetime

from sqlalchemy import BigInteger, DateTime, ForeignKey, String, Uuid, func
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base


class ClientDocument(Base):
    __tablename__ = "client_documents"

    id: Mapped[uuid.UUID] = mapped_column(
        Uuid(native_uuid=False), primary_key=True, default=uuid.uuid4
    )
    client_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(native_uuid=False), ForeignKey("clients.id", ondelete="CASCADE"), nullable=False, index=True
    )
    # Nombre original, solo para mostrar y para el nombre de la descarga.
    filename: Mapped[str] = mapped_column(String(255), nullable=False)
    # Ruta relativa dentro del almacén privado (`<client_id>/<uuid>.<ext>`).
    stored_path: Mapped[str] = mapped_column(String(300), nullable=False)
    content_type: Mapped[str] = mapped_column(String(100), nullable=False)
    size_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False)
    uploaded_by: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(native_uuid=False), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    client = relationship("Client", back_populates="documents")
    user = relationship("User")

    @property
    def uploaded_by_name(self) -> str | None:
        return self.user.name if self.user else None

    def __repr__(self) -> str:
        return f"<ClientDocument id={self.id} client_id={self.client_id} filename={self.filename}>"
