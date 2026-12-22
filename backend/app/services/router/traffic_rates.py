"""
Tasas de interfaz que calcula el propio router (/interface/monitor-traffic), compartidas por
balanceadores y routers. Es el mismo enfoque de MikroDash: no se restan contadores, así no hay
jitter por nuestro reloj ni tasa en el primer tick. Sin respuesta, el llamador vuelve a los contadores.
"""
import logging

logger = logging.getLogger(__name__)


def is_active(iface: dict) -> bool:
    """Interfaz arriba y no deshabilitada: solo esas se consultan por monitor-traffic."""
    running = iface.get("running") == "true" or iface.get("running") is True
    disabled = iface.get("disabled") == "true" or iface.get("disabled") is True
    return running and not disabled


def collect_monitor_rates(api, names: list[str]) -> dict[str, tuple[int, int]] | None:
    """
    Tasas (rx, tx) en bps de todas las interfaces indicadas, en una sola consulta.
    Devuelve None si el router no responde (el llamador usa la resta de contadores).
    """
    names = [n for n in names if n]
    if not names:
        return {}
    try:
        rows = list(api("/interface/monitor-traffic", interface=",".join(names), once=""))
    except Exception as e:
        logger.warning(f"monitor-traffic no disponible, se calculan tasas por contadores: {e}")
        return None
    rates: dict[str, tuple[int, int]] = {}
    for row in rows:
        name = row.get("name")
        if not name:
            continue
        try:
            rates[name] = (
                int(float(row.get("rx-bits-per-second", 0) or 0)),
                int(float(row.get("tx-bits-per-second", 0) or 0)),
            )
        except (TypeError, ValueError):
            continue
    return rates
