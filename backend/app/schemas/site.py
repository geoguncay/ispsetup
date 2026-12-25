"""
Esquemas Pydantic v2 para Sitios (Sites).
"""
import uuid
from datetime import datetime

from pydantic import BaseModel, Field


class SiteCreate(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    latitude: float | None = None
    longitude: float | None = None


class SiteUpdate(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    latitude: float | None = None
    longitude: float | None = None


class SiteRead(BaseModel):
    model_config = {"from_attributes": True}

    id: uuid.UUID
    name: str
    latitude: float | None = None
    longitude: float | None = None
    created_at: datetime
    updated_at: datetime


class SiteDeviceImpact(BaseModel):
    """Cuántos dispositivos de un sitio se reubicarían si cambian sus coordenadas."""

    load_balancers: int
    routers: int
    access_points: int

    @property
    def total(self) -> int:
        return self.load_balancers + self.routers + self.access_points
