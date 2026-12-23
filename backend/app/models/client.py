"""
Modelo SQLAlchemy: Client
"""
import uuid
from datetime import datetime

from sqlalchemy import (
    Boolean,
    Column,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    Numeric,
    String,
    Table,
    Uuid,
    func,
    true,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base

client_custom_services_association = Table(
    "client_custom_services",
    Base.metadata,
    Column("client_id", Uuid(native_uuid=False), ForeignKey("clients.id", ondelete="CASCADE"), primary_key=True),
    Column("custom_service_id", Uuid(native_uuid=False), ForeignKey("custom_services.id", ondelete="CASCADE"), primary_key=True),
    # Condiciones pactadas con el cliente (null = las del catálogo). `unit_price` lo usa la facturación
    # hasta `price_locked_until` (null = sin fecha de fin); el resto se usa desde fases posteriores de
    # docs/PLAN_INSTALACION_SERVICIOS.md.
    Column("unit_price", Numeric(10, 2), nullable=True),
    Column("price_locked_until", DateTime(timezone=True), nullable=True),
    Column("quantity", Integer, nullable=False, default=1, server_default="1"),
    Column("start_date", DateTime(timezone=True), nullable=True),
    Column("end_date", DateTime(timezone=True), nullable=True),
    Column("notes", String(255), nullable=True),
)


class Client(Base):
    __tablename__ = "clients"

    id: Mapped[uuid.UUID] = mapped_column(
        Uuid(native_uuid=False), primary_key=True, default=uuid.uuid4
    )
    full_name: Mapped[str] = mapped_column(String(120), nullable=False)
    last_name: Mapped[str] = mapped_column(String(60), nullable=False, default="")
    first_name: Mapped[str] = mapped_column(String(60), nullable=False, default="")
    cedula: Mapped[str] = mapped_column(String(20), unique=True, index=True, nullable=False)
    phone: Mapped[str | None] = mapped_column(String(40), nullable=True)
    address: Mapped[str] = mapped_column(String(255), nullable=False)
    latitude: Mapped[float | None] = mapped_column(Float, nullable=True)
    longitude: Mapped[float | None] = mapped_column(Float, nullable=True)
    router_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(native_uuid=False), ForeignKey("routers.id"), nullable=False
    )
    # Punto de acceso (AP) asignado cuando el cliente es de radioenlace (sincronizado con MapLink).
    access_point_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(native_uuid=False), ForeignKey("map_access_points.id", ondelete="SET NULL"), nullable=True, index=True
    )
    # Ruta de aprovisionamiento en el router MikroTik (NO es el medio físico; ver `medium`):
    #   "static" -> firewall address-list + /queue/simple ; "pppoe" -> /ppp/profile + /ppp/secret
    access_method: Mapped[str] = mapped_column("access_method", String(20), nullable=False, default="static")
    # Medio físico de acceso de última milla. Informativo por ahora; no afecta
    # aprovisionamiento / suspensión / shaping.
    #   "radio" | "fiber" | "unspecified" ("unspecified" solo para backfill de filas antiguas).
    medium: Mapped[str] = mapped_column(
        String(20), nullable=False, default="unspecified", server_default="unspecified"
    )
    active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    email: Mapped[str | None] = mapped_column(String(100), nullable=True)
    billing_start: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    billing_period_start_day: Mapped[int] = mapped_column(default=1)
    invoice_advance_days: Mapped[int] = mapped_column(default=0)
    billing_type: Mapped[str] = mapped_column(String(20), default="forward")
    auto_apply_payment: Mapped[bool] = mapped_column(Boolean, default=True)
    # Políticas de automatización de la facturación del cliente.
    # auto_approve_send: aprobar y enviar las facturas sin revisión (el envío llegará con WhatsApp).
    # stop_billing_when_suspended: no generar facturas mientras el cliente esté suspendido.
    auto_approve_send: Mapped[bool] = mapped_column(Boolean, default=True, server_default=true(), nullable=False)
    stop_billing_when_suspended: Mapped[bool] = mapped_column(
        Boolean, default=True, server_default=true(), nullable=False
    )
    use_auto_credit: Mapped[bool] = mapped_column(Boolean, default=True)
    separate_proration: Mapped[bool] = mapped_column(Boolean, default=True)
    scheduled_suspension: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    scheduled_suspension_reason: Mapped[str | None] = mapped_column(String(255), nullable=True)
    scheduled_reactivation: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Cambio de plan diferido: el cliente conserva su plan/velocidad actual hasta
    # que la tarea de facturación mensual (generate_monthly_invoices) lo aplique
    # automáticamente justo antes de generar la factura de su próximo periodo.
    pending_plan_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(native_uuid=False), ForeignKey("plans.id", ondelete="SET NULL"), nullable=True
    )
    pending_plan_requested_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Baja del servicio (Fase 6): retirado = tiene `terminated_at`. Queda fuera de la facturación y la
    # suspensión automáticas, pero sigue en reportes, estado de cuenta y cobranza.
    terminated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True, index=True)
    termination_reason: Mapped[str | None] = mapped_column(String(30), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    # Relaciones
    router = relationship("Router")
    access_point = relationship("MapAccessPoint")
    pending_plan = relationship("Plan", foreign_keys=[pending_plan_id])
    client_plans = relationship("ClientPlan", back_populates="client", cascade="all, delete-orphan")
    static_ip = relationship("StaticIP", back_populates="client", uselist=False, cascade="all, delete-orphan")
    pppoe_secret = relationship("PPPoESecret", back_populates="client", uselist=False, cascade="all, delete-orphan")
    payments = relationship("ClientPayment", back_populates="client", cascade="all, delete-orphan")
    invoices = relationship("Invoice", back_populates="client", cascade="all, delete-orphan")
    credit_movements = relationship("ClientCreditMovement", back_populates="client", cascade="all, delete-orphan")
    tickets = relationship("ClientTicket", back_populates="client", cascade="all, delete-orphan")
    documents = relationship("ClientDocument", back_populates="client", cascade="all, delete-orphan")
    custom_services = relationship("CustomService", secondary=client_custom_services_association)
    inventory_items = relationship("ClientInventoryItem", back_populates="client", cascade="all, delete-orphan")
    # Estado de conexión visto desde el router (worker client_presence).
    connection_status = relationship("ClientStatus", back_populates="client", uselist=False, cascade="all, delete-orphan")

    @property
    def site_id(self) -> uuid.UUID | None:
        return self.router.site_id if self.router else None

    @property
    def site_name(self) -> str | None:
        return self.router.site.name if (self.router and self.router.site) else None

    @property
    def access_point_name(self) -> str | None:
        return self.access_point.name if self.access_point else None

    def __repr__(self) -> str:
        return f"<Client id={self.id} name={self.full_name} cedula={self.cedula}>"

