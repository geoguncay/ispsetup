"""Configuración del puntaje de salud de clientes y de sus alertas (Ajustes → Integraciones)."""
from pydantic import BaseModel, Field, model_validator


class HealthWeights(BaseModel):
    """Peso relativo de cada componente; no hace falta que sumen 100 (se normalizan)."""
    availability: int = Field(30, ge=0, le=100)
    quality: int = Field(20, ge=0, le=100)
    radio: int = Field(20, ge=0, le=100)
    billing: int = Field(20, ge=0, le=100)
    support: int = Field(10, ge=0, le=100)

    @model_validator(mode="after")
    def _not_all_zero(self):
        if not any(self.model_dump().values()):
            raise ValueError("Al menos un componente debe tener peso")
        return self


class ClientHealthConfig(BaseModel):
    weights: HealthWeights = HealthWeights()

    # Escalas del puntaje: valor que da 100 ("bueno") y valor que da 0 ("malo"), lineal entre ambos.
    availability_good_pct: float = Field(99.5, ge=50, le=100)
    availability_bad_pct: float = Field(90.0, ge=0, le=100)
    latency_good_ms: float = Field(20.0, ge=1, le=1000)
    latency_bad_ms: float = Field(150.0, ge=1, le=5000)
    signal_good_dbm: float = Field(-60.0, ge=-100, le=-30)
    signal_bad_dbm: float = Field(-80.0, ge=-110, le=-40)

    # Umbrales de las estadísticas.
    weak_signal_dbm: float = Field(-75.0, ge=-100, le=-40)
    saturation_pct: int = Field(90, ge=50, le=100)

    # Alertas.
    alert_availability_pct: float = Field(95.0, ge=50, le=100)
    alert_latency_p95_ms: float = Field(100.0, ge=1, le=5000)
    alert_packet_loss_pct: float = Field(5.0, ge=0, le=100)
    alert_signal_drop_db: float = Field(5.0, ge=1, le=40)
    alert_saturated_hours_week: int = Field(20, ge=1, le=168)
    alert_outage_minutes: int = Field(30, ge=1, le=1440)

    @model_validator(mode="after")
    def _scales(self):
        if self.availability_good_pct <= self.availability_bad_pct:
            raise ValueError("La disponibilidad buena debe ser mayor que la mala")
        if self.latency_good_ms >= self.latency_bad_ms:
            raise ValueError("La latencia buena debe ser menor que la mala")
        if self.signal_good_dbm <= self.signal_bad_dbm:
            raise ValueError("La señal buena debe ser mayor (menos negativa) que la mala")
        return self


def parse_config(raw: dict | None) -> ClientHealthConfig:
    """Config guardada o, si falta o no es válida, la de por defecto."""
    if not raw:
        return ClientHealthConfig()
    try:
        return ClientHealthConfig.model_validate(raw)
    except ValueError:
        return ClientHealthConfig()
