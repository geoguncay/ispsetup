"""
Lista blanca de IPs del panel (Ajustes > Seguridad, `sec_ip_whitelist`).

- Vacía = sin restricción.
- Con entradas, toda petición (también el login) debe venir de una IP o red incluida,
  salvo las rutas de salud, métricas y medición pública, que nunca se bloquean.
- Detrás del proxy nginx de docker-compose, la IP real llega en `X-Real-IP`. Solo se
  lee esa cabecera si la conexión directa viene de una red privada (el proxy), así un
  cliente externo no puede falsificarla.
"""
import ipaddress

from fastapi import Depends, HTTPException, status
from sqlalchemy.orm import Session
from starlette.requests import HTTPConnection

from app.core.deps import get_db
from app.models.system_settings import SystemSettings

# Estas rutas no pasan por la lista: sondas de Docker, Prometheus, estáticos y medición pública.
RUTAS_LIBRES = ("/api/health", "/api/ready", "/api/metrics", "/api/speedtest/", "/static")

_REDES_PROXY = [
    ipaddress.ip_network(red)
    for red in ("127.0.0.0/8", "::1/128", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")
]


def _es_red_privada(host: str) -> bool:
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return False
    return any(ip in red for red in _REDES_PROXY)


def ip_del_cliente(conn: HTTPConnection) -> str | None:
    host = conn.client.host if conn.client else None
    if host and _es_red_privada(host):
        real = conn.headers.get("x-real-ip", "").strip()
        try:
            return str(ipaddress.ip_address(real))
        except ValueError:
            pass
    return host


def ip_permitida(ip: str | None, entradas: list[str]) -> bool:
    if not entradas:
        return True
    if not ip:
        return False
    try:
        direccion = ipaddress.ip_address(ip)
    except ValueError:
        return False
    for entrada in entradas:
        try:
            if direccion in ipaddress.ip_network(entrada, strict=False):
                return True
        except ValueError:
            continue
    return False


def normalizar_lista(entradas: list[str]) -> list[str]:
    limpias: list[str] = []
    for bruta in entradas:
        entrada = bruta.strip()
        if not entrada:
            continue
        try:
            ipaddress.ip_network(entrada, strict=False)
        except ValueError:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=f"Entrada no válida en la lista blanca: '{entrada}'",
            ) from None
        limpias.append(entrada)
    return limpias


def asegurar_acceso_propio(ip_actual: str | None, entradas: list[str]) -> None:
    """Impide guardar una lista que dejaría fuera a quien la guarda."""
    if entradas and not ip_permitida(ip_actual, entradas):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=(
                f"La lista no incluye tu IP actual ({ip_actual or 'desconocida'}). "
                "Agrégala antes de guardar para no perder el acceso."
            ),
        )


def verificar_lista_blanca(conn: HTTPConnection, db: Session = Depends(get_db)) -> None:
    """Dependencia global de la app: aplica la lista blanca a cada petición HTTP y WebSocket."""
    if conn.url.path.startswith(RUTAS_LIBRES):
        return
    cfg = db.query(SystemSettings).first()
    entradas = (cfg.sec_ip_whitelist or []) if cfg else []
    if not entradas:
        return
    if not ip_permitida(ip_del_cliente(conn), entradas):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Acceso denegado desde esta dirección IP",
        )
