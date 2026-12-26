"""
Lectura SNMP (v2c, con respaldo v1) del equipo del cliente: antena/CPE (fase 2 del monitoreo de clientes).

Requiere activar SNMP en cada equipo, con una community de solo lectura y acceso permitido
desde la IP del servidor. El fabricante se detecta por `sysObjectID`:

  ubiquiti  airOS (M y AC): UBNT-AirMAX-MIB — señal, ruido, CCQ, tasas, airMAX quality/capacity.
  mikrotik  RouterOS (wireless clásico, modo estación): MIKROTIK-MIB mtxrWlStatTable.
  generic   cualquier otro: solo sysDescr, sysName y uptime (confirma que el equipo responde).

Las métricas viven en tablas indexadas por interfaz; se lee la primera fila con un GETNEXT por
columna (todas en un solo paquete).
"""
import asyncio
import logging
from dataclasses import asdict, dataclass
from typing import Any

logger = logging.getLogger(__name__)

SYS_DESCR = "1.3.6.1.2.1.1.1.0"
SYS_OBJECT_ID = "1.3.6.1.2.1.1.2.0"
SYS_UPTIME = "1.3.6.1.2.1.1.3.0"
SYS_NAME = "1.3.6.1.2.1.1.5.0"
IF_PHYS_ADDRESS = "1.3.6.1.2.1.2.2.1.6"  # ifPhysAddress: MAC de cada interfaz (la primera sirve de referencia)

VENDOR_PREFIXES = {
    "ubiquiti": ("1.3.6.1.4.1.41112", "1.3.6.1.4.1.10002"),
    "mikrotik": ("1.3.6.1.4.1.14988",),
}

_UBNT_WL = "1.3.6.1.4.1.41112.1.4.5.1"     # ubntWlStatTable
_UBNT_AIRMAX = "1.3.6.1.4.1.41112.1.4.6.1"  # ubntAirMaxTable
_UBNT_RADIO = "1.3.6.1.4.1.41112.1.4.1.1"   # ubntRadioTable
_MTX_WL = "1.3.6.1.4.1.14988.1.1.1.1.1"     # mtxrWlStatTable (interfaz en modo estación)

# métrica -> columna de la tabla
PROFILES: dict[str, dict[str, str]] = {
    "ubiquiti": {
        "ssid": f"{_UBNT_WL}.2",
        "ap_mac": f"{_UBNT_WL}.4",
        "signal_dbm": f"{_UBNT_WL}.5",
        "ccq": f"{_UBNT_WL}.7",
        "noise_dbm": f"{_UBNT_WL}.8",
        "tx_rate": f"{_UBNT_WL}.9",
        "rx_rate": f"{_UBNT_WL}.10",
        "quality": f"{_UBNT_AIRMAX}.3",
        "capacity": f"{_UBNT_AIRMAX}.4",
        "frequency_mhz": f"{_UBNT_RADIO}.4",
    },
    "mikrotik": {
        "tx_rate": f"{_MTX_WL}.2",
        "rx_rate": f"{_MTX_WL}.3",
        "signal_dbm": f"{_MTX_WL}.4",
        "ssid": f"{_MTX_WL}.5",
        "ap_mac": f"{_MTX_WL}.6",
        "frequency_mhz": f"{_MTX_WL}.7",
        "ccq": f"{_MTX_WL}.9",
    },
}
# Unidad de las tasas: airOS y RouterOS las dan en bps (verificado en una LiteBeam M5:
# 43333000 = 43,3 Mbps).
RATE_DIVISOR = {"ubiquiti": 1_000_000, "mikrotik": 1_000_000}


@dataclass
class CpeReading:
    reachable: bool
    error: str | None = None
    vendor: str | None = None
    sys_descr: str | None = None
    sys_name: str | None = None
    uptime_seconds: int | None = None
    signal_dbm: float | None = None
    noise_dbm: float | None = None
    ccq: float | None = None
    tx_rate_mbps: float | None = None
    rx_rate_mbps: float | None = None
    quality: int | None = None
    capacity: int | None = None
    frequency_mhz: int | None = None
    ssid: str | None = None
    ap_mac: str | None = None
    snmp_version: str | None = None  # "v2c" | "v1": con cuál respondió (no se guarda)

    def as_dict(self) -> dict:
        return asdict(self)


def detect_vendor(sys_object_id: str | None) -> str:
    oid = sys_object_id or ""
    for vendor, prefixes in VENDOR_PREFIXES.items():
        if any(oid == p or oid.startswith(p + ".") for p in prefixes):
            return vendor
    return "generic"


def _text(value: Any, limit: int) -> str | None:
    if value is None:
        return None
    if isinstance(value, bytes):
        value = value.decode("utf-8", errors="replace")
    text = str(value).strip().strip("\x00")
    return text[:limit] or None


def _mac(value: Any) -> str | None:
    if isinstance(value, bytes) and len(value) == 6:
        return ":".join(f"{b:02X}" for b in value)
    text = _text(value, 32)
    if text and len(text.replace("-", ":")) == 17:
        return text.replace("-", ":").upper()
    return None


def _number(value: Any) -> float | None:
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def parse_reading(system: dict[str, Any], metrics: dict[str, Any]) -> CpeReading:
    """Arma la lectura a partir de los valores ya convertidos a tipos de Python."""
    vendor = detect_vendor(system.get(SYS_OBJECT_ID))
    uptime = _number(system.get(SYS_UPTIME))
    reading = CpeReading(
        reachable=True,
        vendor=vendor,
        sys_descr=_text(system.get(SYS_DESCR), 255),
        sys_name=_text(system.get(SYS_NAME), 120),
        uptime_seconds=int(uptime // 100) if uptime is not None else None,  # TimeTicks = 1/100 s
    )
    signal = _number(metrics.get("signal_dbm"))
    noise = _number(metrics.get("noise_dbm"))
    # 0 dBm de señal/ruido es "sin enlace" (la tabla existe pero la estación no está asociada).
    reading.signal_dbm = signal if signal else None
    reading.noise_dbm = noise if noise else None
    ccq = _number(metrics.get("ccq"))
    reading.ccq = ccq if ccq is not None and 0 < ccq <= 100 else None
    divisor = RATE_DIVISOR.get(vendor, 1_000_000)
    for name in ("tx_rate", "rx_rate"):
        rate = _number(metrics.get(name))
        setattr(reading, f"{name}_mbps", round(rate / divisor, 1) if rate else None)
    for name in ("quality", "capacity", "frequency_mhz"):
        value = _number(metrics.get(name))
        setattr(reading, name, int(value) if value else None)
    reading.ssid = _text(metrics.get("ssid"), 64)
    reading.ap_mac = _mac(metrics.get("ap_mac"))
    return reading


# ── Transporte (pysnmp) ─────────────────────────────────────────────────────

def _to_python(value: Any) -> Any:
    """Valor pysnmp -> int / bytes / str (OID con puntos). None si es noSuchObject/endOfMibView."""
    type_name = type(value).__name__
    if type_name in ("NoSuchObject", "NoSuchInstance", "EndOfMibView", "Null"):
        return None
    if type_name in ("ObjectIdentifier", "ObjectIdentity"):
        return ".".join(str(n) for n in tuple(value))
    if type_name in ("OctetString", "IpAddress", "Opaque"):
        return bytes(value)
    try:
        return int(value)
    except (TypeError, ValueError):
        return str(value)


class SnmpClient:
    """Cliente SNMP asíncrono; uno por ronda (comparte el motor entre equipos).

    Prueba v2c y, si el equipo no responde, v1: firmwares viejos (airOS 6 de las M) solo
    contestan v1.
    """

    def __init__(self, community: str, port: int = 161, timeout: int = 2, retries: int = 1):
        from pysnmp.hlapi.v3arch.asyncio import CommunityData, ContextData, SnmpEngine

        self.engine = SnmpEngine()
        self.auths = {"v2c": CommunityData(community, mpModel=1), "v1": CommunityData(community, mpModel=0)}
        self.auth = self.auths["v2c"]
        self.context = ContextData()
        self.port, self.timeout, self.retries = port, timeout, retries

    async def _target(self, ip: str):
        from pysnmp.hlapi.v3arch.asyncio import UdpTransportTarget

        return await UdpTransportTarget.create((ip, self.port), timeout=self.timeout, retries=self.retries)

    async def get(self, ip: str, oids: list[str], version: str = "v2c") -> dict[str, Any]:
        from pysnmp.hlapi.v3arch.asyncio import ObjectIdentity, ObjectType, get_cmd

        error, status, _, var_binds = await get_cmd(
            self.engine, self.auths[version], await self._target(ip), self.context,
            *[ObjectType(ObjectIdentity(oid)) for oid in oids],
        )
        if error or status:
            raise SnmpError(str(error or status.prettyPrint()))
        return {".".join(str(n) for n in tuple(oid)): _to_python(v) for oid, v in var_binds}

    async def _next(self, ip: str, columns: dict[str, str], version: str) -> list:
        from pysnmp.hlapi.v3arch.asyncio import ObjectIdentity, ObjectType, next_cmd

        error, status, _, var_binds = await next_cmd(
            self.engine, self.auths[version], await self._target(ip), self.context,
            *[ObjectType(ObjectIdentity(oid)) for oid in columns.values()],
        )
        if error:
            raise SnmpError(str(error))
        if status:
            raise SnmpStatusError(status.prettyPrint())
        return list(var_binds)

    async def first_rows(self, ip: str, columns: dict[str, str], version: str = "v2c") -> dict[str, Any]:
        """Primera fila de cada columna (GETNEXT); una columna vacía queda fuera."""
        names = list(columns)
        try:
            var_binds = await self._next(ip, columns, version)
        except SnmpStatusError:
            # En v1 una sola columna inexistente anula el paquete entero (noSuchName): una por una.
            var_binds = []
            for name in names:
                try:
                    var_binds += await self._next(ip, {name: columns[name]}, version)
                except SnmpStatusError:
                    var_binds.append((columns[name], None))  # no pasa el filtro de prefijo
        result = {}
        for name, (oid, value) in zip(names, var_binds, strict=False):
            dotted = ".".join(str(n) for n in tuple(oid))
            if dotted.startswith(columns[name] + "."):
                result[name] = _to_python(value)
        return result

    async def read_interface_mac(self, ip: str, version: str = "v2c", max_rows: int = 16) -> str | None:
        """
        MAC del equipo: primera interfaz con una MAC real (no vacía ni 00:00:…).
        La primera fila de ifPhysAddress suele ser el loopback, que no tiene MAC, así que se recorre la columna.
        """
        current = IF_PHYS_ADDRESS
        for _ in range(max_rows):
            try:
                var_binds = await self._next(ip, {"c": current}, version)
            except SnmpError:
                break
            if not var_binds:
                break
            oid, raw = var_binds[0]
            dotted = ".".join(str(n) for n in tuple(oid))
            if not dotted.startswith(IF_PHYS_ADDRESS + ".") or dotted == current:
                break
            mac = _mac(_to_python(raw))
            if mac and mac != "00:00:00:00:00:00":
                return mac
            current = dotted
        return None

    async def read(self, ip: str) -> CpeReading:
        system, version, error = None, None, None
        for version in ("v2c", "v1"):
            try:
                system = await self.get(ip, [SYS_OBJECT_ID, SYS_DESCR, SYS_UPTIME, SYS_NAME], version)
                break
            except SnmpError as exc:
                error = _short_error(str(exc))
            except Exception as exc:  # noqa: BLE001 — DNS, socket, etc.
                return CpeReading(reachable=False, error=_short_error(f"{type(exc).__name__}: {exc}"))
        if system is None:
            return CpeReading(reachable=False, error=error)
        metrics: dict[str, Any] = {}
        profile = PROFILES.get(detect_vendor(system.get(SYS_OBJECT_ID)))
        if profile:
            try:
                metrics = await self.first_rows(ip, profile, version)
            except Exception as exc:  # noqa: BLE001 — se conserva al menos el estado del sistema
                logger.debug("SNMP: sin métricas inalámbricas de %s: %s", ip, exc)
        reading = parse_reading(system, metrics)
        reading.snmp_version = version
        return reading

    async def read_many(self, ips: list[str], concurrency: int = 32) -> dict[str, CpeReading]:
        semaphore = asyncio.Semaphore(concurrency)
        # Por equipo: sistema en v2c y v1 + métricas, cada uno con sus reintentos.
        limit = (self.timeout * (self.retries + 1)) * 3 + 2

        async def one(ip: str) -> CpeReading:
            async with semaphore:
                try:
                    return await asyncio.wait_for(self.read(ip), limit)
                except TimeoutError:
                    return CpeReading(reachable=False, error="Tiempo de espera agotado")

        readings = await asyncio.gather(*[one(ip) for ip in ips])
        return dict(zip(ips, readings, strict=True))

    def close(self) -> None:
        try:
            self.engine.close_dispatcher()
        except Exception:  # noqa: BLE001
            pass


class SnmpError(Exception):
    pass


class SnmpStatusError(SnmpError):
    """El equipo respondió con un error (p. ej. noSuchName en v1)."""


def _short_error(text: str) -> str:
    if "No SNMP response" in text:
        return "Sin respuesta SNMP (¿SNMP activo y community correcta?)"
    return text[:255]
