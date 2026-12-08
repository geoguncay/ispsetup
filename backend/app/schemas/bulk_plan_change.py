"""Schemas del cambio de plan masivo."""
import uuid
from typing import Literal

from pydantic import BaseModel, Field


class PlanChangeSelection(BaseModel):
    """Qué clientes. Los filtros son los de la lista; `cedulas` (si viene) los acota a esa lista."""
    router_id: uuid.UUID | None = None
    plan_id: uuid.UUID | None = None
    active: bool | None = None
    access_method: str | None = None
    search: str | None = None
    cedulas: list[str] | None = None


class PlanChangeTarget(BaseModel):
    """A qué plan.

    - single: `plan_id` para todos.
    - map: `plan_map` {id del plan actual | "none" (sin plan) -> id del plan nuevo}.
    - file: `rows` [{cedula, plan}] (plan por id o nombre); la selección sale de las cédulas del archivo.
    """
    kind: Literal["single", "map", "file"]
    plan_id: uuid.UUID | None = None
    plan_map: dict[str, str] = Field(default_factory=dict)
    rows: list[dict] = Field(default_factory=list)


class PlanChangeSpec(BaseModel):
    selection: PlanChangeSelection = Field(default_factory=PlanChangeSelection)
    target: PlanChangeTarget
    apply: Literal["immediate", "next_period"] = "immediate"
