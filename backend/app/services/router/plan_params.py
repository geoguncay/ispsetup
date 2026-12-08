"""Parámetros de ráfaga (burst) de un plan, comunes a colas simples y perfiles PPP.

RouterOS permite que un cliente supere su límite (`max-limit`) hasta `burst-limit` mientras su
promedio de los últimos `burst-time` segundos esté por debajo de `burst-threshold`.
La ráfaga dura como máximo: burst-threshold x burst-time / burst-limit.
"""


def burst_is_configured(limit_up, limit_down, threshold_up, threshold_down, time_seconds) -> bool:
    return all((limit_up, limit_down, threshold_up, threshold_down, time_seconds))


def burst_duration_seconds(threshold_kbps: int, time_seconds: int, limit_kbps: int) -> float:
    """Duración máxima de la ráfaga, con el mismo cálculo que muestra la interfaz."""
    return threshold_kbps * time_seconds / limit_kbps


def validate_burst(
    speed_up, speed_down, limit_up, limit_down, threshold_up, threshold_down, time_seconds
) -> list[str]:
    """Errores de una configuración de ráfaga. Sin ningún campo de ráfaga es válida (no hay ráfaga)."""
    values = (limit_up, limit_down, threshold_up, threshold_down, time_seconds)
    if not any(values):
        return []
    errors: list[str] = []
    if not all(values):
        errors.append(
            'La ráfaga necesita los cuatro datos: velocidad de ráfaga y umbral (subida y bajada) y tiempo.'
        )
        return errors
    if limit_up <= speed_up or limit_down <= speed_down:
        errors.append('La velocidad de ráfaga debe ser mayor que la velocidad del plan.')
    if threshold_up > speed_up or threshold_down > speed_down:
        errors.append('El umbral de ráfaga no puede superar la velocidad del plan.')
    return errors


def plan_burst_kwargs(plan) -> dict:
    """Argumentos de ráfaga para `sync_client_queue` a partir de un plan."""
    return {
        'burst_limit_up': getattr(plan, 'burst_limit_up_kbps', None),
        'burst_limit_down': getattr(plan, 'burst_limit_down_kbps', None),
        'burst_time': getattr(plan, 'burst_time_seconds', None),
    }
