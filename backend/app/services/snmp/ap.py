"""
Lectura SNMP (v2c con respaldo v1) para puntos de acceso (APs PtP y PtMP).

Extiende `SnmpClient` (app/services/snmp/cpe.py) para leer tanto métricas de interfaz
inalámbrica en modo AP o Estación como la tabla de estaciones conectadas y el tráfico de
la interfaz principal:

  ubiquiti  UBNT-AirMAX-MIB (ubntWlStatTable, ubntAirMaxTable, ubntRadioTable, ubntStaTable)
  mikrotik  MIKROTIK-MIB (mtxrWlApTable, mtxrWlStatTable, mtxrWlRtabTable) + hrProcessorLoad
  generic   sysDescr, sysName, uptime, CPU (si existe) y contadores IF-MIB.
"""
from __future__ import annotations

import asyncio
import ipaddress
import logging
import re
import time
from dataclasses import asdict, dataclass, field
from typing import Any

from app.services.snmp.cpe import (
    SYS_DESCR,
    SYS_NAME,
    SYS_OBJECT_ID,
    SYS_UPTIME,
    SnmpClient,
    SnmpError,
    SnmpStatusError,
    _mac,
    _number,
    _short_error,
    _text,
    _to_python,
    detect_vendor,
)

logger = logging.getLogger(__name__)

# ── OIDs Ubiquiti airOS (M y AC) ─────────────────────────────────────────────
_UBNT_RADIO = "1.3.6.1.4.1.41112.1.4.1.1"
_UBNT_WL = "1.3.6.1.4.1.41112.1.4.5.1"
_UBNT_AIRMAX = "1.3.6.1.4.1.41112.1.4.6.1"
_UBNT_STA = "1.3.6.1.4.1.41112.1.4.7.1"

UBNT_AP_COLUMNS: dict[str, str] = {
    "ssid": f"{_UBNT_WL}.2",
    "mac": f"{_UBNT_WL}.4",
    "signal_dbm": f"{_UBNT_WL}.5",
    "ccq": f"{_UBNT_WL}.7",
    "noise_dbm": f"{_UBNT_WL}.8",
    "tx_rate": f"{_UBNT_WL}.9",
    "rx_rate": f"{_UBNT_WL}.10",
    "channel_width_mhz": f"{_UBNT_WL}.14",
    "connected_stations": f"{_UBNT_WL}.15",
    "airmax_quality": f"{_UBNT_AIRMAX}.3",
    "airmax_capacity": f"{_UBNT_AIRMAX}.4",
    "frequency_mhz": f"{_UBNT_RADIO}.4",
    # IEEE802dot11-MIB: nombre comercial del modelo (ej. "LiteAP AC", "Rocket M5") y firmware airOS.
    "dot11_model": "1.2.840.10036.3.1.2.1.3",
    "dot11_version": "1.2.840.10036.3.1.2.1.4",
}

UBNT_STA_COLUMNS: dict[str, str] = {
    "mac": f"{_UBNT_STA}.1",
    "name": f"{_UBNT_STA}.2",
    "signal_dbm": f"{_UBNT_STA}.3",
    "noise_dbm": f"{_UBNT_STA}.4",
    "distance_m": f"{_UBNT_STA}.5",
    "ccq": f"{_UBNT_STA}.6",
    "ip": f"{_UBNT_STA}.10",
    "tx_rate": f"{_UBNT_STA}.11",
    "rx_rate": f"{_UBNT_STA}.12",
    "uptime_ticks": f"{_UBNT_STA}.15",
    # airOS 8 (airMAX AC) expone capacidad TX/RX en kbps en lugar de CCQ por estación.
    "tx_capacity": f"{_UBNT_STA}.17",
    "rx_capacity": f"{_UBNT_STA}.18",
}

# ── OIDs MikroTik RouterOS ───────────────────────────────────────────────────
_MTX_WL_STAT = "1.3.6.1.4.1.14988.1.1.1.1.1"
_MTX_WL_RTAB = "1.3.6.1.4.1.14988.1.1.1.2.1"
_MTX_WL_AP = "1.3.6.1.4.1.14988.1.1.1.3.1"

MTX_AP_COLUMNS: dict[str, str] = {
    "ssid": f"{_MTX_WL_AP}.4",
    "mac": f"{_MTX_WL_AP}.5",
    "connected_stations": f"{_MTX_WL_AP}.6",
    "frequency_mhz": f"{_MTX_WL_AP}.7",
    "noise_dbm": f"{_MTX_WL_AP}.9",
    "ccq": f"{_MTX_WL_AP}.10",
}

MTX_STAT_COLUMNS: dict[str, str] = {
    "tx_rate": f"{_MTX_WL_STAT}.2",
    "rx_rate": f"{_MTX_WL_STAT}.3",
    "signal_dbm": f"{_MTX_WL_STAT}.4",
    "ssid": f"{_MTX_WL_STAT}.5",
    "mac": f"{_MTX_WL_STAT}.6",
    "frequency_mhz": f"{_MTX_WL_STAT}.7",
    "ccq": f"{_MTX_WL_STAT}.9",
}

MTX_RTAB_COLUMNS: dict[str, str] = {
    "mac": f"{_MTX_WL_RTAB}.1",
    "signal_dbm": f"{_MTX_WL_RTAB}.3",
    "tx_rate": f"{_MTX_WL_RTAB}.8",
    "rx_rate": f"{_MTX_WL_RTAB}.9",
    "uptime_ticks": f"{_MTX_WL_RTAB}.12",
    "ccq": f"{_MTX_WL_RTAB}.17",
}

# ── Estándar (HOST-RESOURCES-MIB / IF-MIB) ───────────────────────────────────
HR_PROCESSOR_LOAD = "1.3.6.1.2.1.25.3.3.1.2"
IF_DESCR = "1.3.6.1.2.1.2.2.1.2"
IF_IN_OCTETS = "1.3.6.1.2.1.2.2.1.10"
IF_OUT_OCTETS = "1.3.6.1.2.1.2.2.1.16"
IF_HC_IN_OCTETS = "1.3.6.1.2.1.31.1.1.1.6"
IF_HC_OUT_OCTETS = "1.3.6.1.2.1.31.1.1.1.10"

_PREFERRED_IF_PATTERNS = ("ath", "wlan", "wifi", "ra0", "br0", "bridge", "eth0", "ether1")
_FIRMWARE_RE = re.compile(r"(RouterOS\s+[\w.\-]+|[A-Z]{2}\.v[\d.\-]+|airOS\s*[\w.\-]+)", re.IGNORECASE)


@dataclass
class ApStationReading:
    mac: str | None = None
    name: str | None = None
    ip: str | None = None
    signal_dbm: float | None = None
    noise_dbm: float | None = None
    ccq: float | None = None
    ccq_source: str | None = None
    tx_rate_mbps: float | None = None
    rx_rate_mbps: float | None = None
    tx_capacity_mbps: float | None = None
    rx_capacity_mbps: float | None = None
    distance_m: int | None = None
    uptime_seconds: int | None = None

    def as_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class ApReading:
    reachable: bool
    status: str = "offline"  # "online" | "degraded" | "offline"
    error: str | None = None
    vendor_detected: str | None = None
    model_detected: str | None = None
    sys_descr: str | None = None
    sys_name: str | None = None
    firmware: str | None = None
    uptime_seconds: int | None = None
    cpu_load: float | None = None
    signal_dbm: float | None = None
    noise_dbm: float | None = None
    ccq: float | None = None
    tx_rate_mbps: float | None = None
    rx_rate_mbps: float | None = None
    airmax_quality: int | None = None
    airmax_capacity: int | None = None
    frequency_mhz: int | None = None
    channel_width_mhz: int | None = None
    ssid_detected: str | None = None
    mac_detected: str | None = None
    connected_stations: int | None = None
    if_in_octets: int | None = None
    if_out_octets: int | None = None
    stations: list[dict[str, Any]] = field(default_factory=list)
    snmp_version: str | None = None

    def as_dict(self) -> dict[str, Any]:
        return asdict(self)


def _ipv4(value: Any) -> str | None:
    if isinstance(value, bytes) and len(value) == 4:
        return str(ipaddress.IPv4Address(value))
    text = _text(value, 45)
    if text:
        try:
            return str(ipaddress.ip_address(text))
        except ValueError:
            return None
    return None


def _extract_firmware(sys_descr: str | None) -> str | None:
    if not sys_descr:
        return None
    match = _FIRMWARE_RE.search(sys_descr)
    return match.group(1)[:120] if match else None


def _rate_mbps(value: Any) -> float | None:
    rate = _number(value)
    if not rate or rate <= 0:
        return None
    return round(rate / 1_000_000, 1)


def _kbps_to_mbps(value: Any) -> float | None:
    rate = _number(value)
    if not rate or rate <= 0:
        return None
    return round(rate / 1_000, 1)


def _valid_ccq(value: Any) -> float | None:
    ccq = _number(value)
    if ccq is None or ccq <= 0 or ccq > 100:
        return None
    return round(ccq, 1)


def _parse_ubnt_stations(columns_by_suffix: dict[str, dict[str, Any]]) -> list[dict[str, Any]]:
    stations: list[dict[str, Any]] = []
    for row in columns_by_suffix.values():
        mac = _mac(row.get("mac"))
        name = _text(row.get("name"), 120)
        sig = _number(row.get("signal_dbm"))
        noise = _number(row.get("noise_dbm"))
        dist = _number(row.get("distance_m"))
        ticks = _number(row.get("uptime_ticks"))
        if not mac and not name and sig is None:
            continue
        ccq_val = _valid_ccq(row.get("ccq"))
        stations.append(ApStationReading(
            mac=mac,
            name=name,
            ip=_ipv4(row.get("ip")),
            signal_dbm=sig if sig else None,
            noise_dbm=noise if noise else None,
            ccq=ccq_val,
            ccq_source="ap" if ccq_val is not None else None,
            tx_rate_mbps=_rate_mbps(row.get("tx_rate")),
            rx_rate_mbps=_rate_mbps(row.get("rx_rate")),
            tx_capacity_mbps=_kbps_to_mbps(row.get("tx_capacity")),
            rx_capacity_mbps=_kbps_to_mbps(row.get("rx_capacity")),
            distance_m=int(dist) if dist is not None and dist >= 0 else None,
            # ubntStaConnTime se reporta en TimeTicks (1/100 s), igual que sysUpTime.
            uptime_seconds=int(ticks // 100) if ticks is not None and ticks >= 0 else None,
        ).as_dict())
    return stations


def _parse_mtx_stations(columns_by_suffix: dict[str, dict[str, Any]]) -> list[dict[str, Any]]:
    stations: list[dict[str, Any]] = []
    for row in columns_by_suffix.values():
        mac = _mac(row.get("mac"))
        sig = _number(row.get("signal_dbm"))
        ticks = _number(row.get("uptime_ticks"))
        if not mac and sig is None:
            continue
        ccq_val = _valid_ccq(row.get("ccq"))
        stations.append(ApStationReading(
            mac=mac,
            signal_dbm=sig if sig else None,
            ccq=ccq_val,
            ccq_source="ap" if ccq_val is not None else None,
            tx_rate_mbps=_rate_mbps(row.get("tx_rate")),
            rx_rate_mbps=_rate_mbps(row.get("rx_rate")),
            uptime_seconds=int(ticks // 100) if ticks is not None and ticks >= 0 else None,
        ).as_dict())
    return stations


def pick_primary_interface(
    descrs: dict[str, Any], in_octets: dict[str, Any], out_octets: dict[str, Any]
) -> tuple[int | None, int | None]:
    """Elige la interfaz más representativa del AP (ath0/wlan1/br0/eth0) y devuelve (in, out)."""
    candidates: list[tuple[int, int, int]] = []
    for idx, raw_name in descrs.items():
        name = (_text(raw_name, 64) or "").lower()
        if not name or name == "lo" or name.startswith("loopback"):
            continue
        in_val = _number(in_octets.get(idx))
        out_val = _number(out_octets.get(idx))
        if in_val is None or out_val is None:
            continue
        priority = len(_PREFERRED_IF_PATTERNS)
        for rank, pattern in enumerate(_PREFERRED_IF_PATTERNS):
            if pattern in name:
                priority = rank
                break
        candidates.append((priority, int(in_val), int(out_val)))
    if not candidates:
        return None, None
    candidates.sort(key=lambda item: (item[0], -(item[1] + item[2])))
    _, best_in, best_out = candidates[0]
    return best_in, best_out


def parse_ap_reading(
    system: dict[str, Any],
    metrics: dict[str, Any],
    stations: list[dict[str, Any]] | None = None,
    cpu_loads: list[float] | None = None,
    if_octets: tuple[int | None, int | None] = (None, None),
) -> ApReading:
    """Construye una `ApReading` normalizada a partir de los valores SNMP ya decodificados."""
    vendor = detect_vendor(system.get(SYS_OBJECT_ID))
    sys_descr = _text(system.get(SYS_DESCR), 255)
    uptime = _number(system.get(SYS_UPTIME))
    stations = stations or []

    dot11_model = _text(metrics.get("dot11_model"), 120)
    dot11_version = _text(metrics.get("dot11_version"), 120)
    model_detected = dot11_model
    if not model_detected and vendor == "mikrotik" and sys_descr and sys_descr.lower().startswith("routeros "):
        model_detected = sys_descr[len("routeros "):].strip()[:120] or None

    reading = ApReading(
        reachable=True,
        status="online",
        vendor_detected=vendor,
        model_detected=model_detected,
        sys_descr=sys_descr,
        sys_name=_text(system.get(SYS_NAME), 120),
        firmware=dot11_version or _extract_firmware(sys_descr),
        uptime_seconds=int(uptime // 100) if uptime is not None else None,
        stations=stations,
        if_in_octets=if_octets[0],
        if_out_octets=if_octets[1],
    )

    if cpu_loads:
        valid_loads = [v for v in cpu_loads if 0 <= v <= 100]
        if valid_loads:
            reading.cpu_load = round(sum(valid_loads) / len(valid_loads), 1)

    sig = _number(metrics.get("signal_dbm"))
    noise = _number(metrics.get("noise_dbm"))
    reading.signal_dbm = sig if sig else None
    reading.noise_dbm = noise if noise else None
    reading.ccq = _valid_ccq(metrics.get("ccq"))
    reading.tx_rate_mbps = _rate_mbps(metrics.get("tx_rate"))
    reading.rx_rate_mbps = _rate_mbps(metrics.get("rx_rate"))

    for field_name in ("airmax_quality", "airmax_capacity", "frequency_mhz", "channel_width_mhz"):
        val = _number(metrics.get(field_name))
        setattr(reading, field_name, int(val) if val and val > 0 else None)

    sta_count = _number(metrics.get("connected_stations"))
    if sta_count is not None and sta_count >= 0:
        reading.connected_stations = int(sta_count)
    elif stations:
        reading.connected_stations = len(stations)

    reading.ssid_detected = _text(metrics.get("ssid"), 64)
    reading.mac_detected = _mac(metrics.get("mac"))

    # En modo AP PtMP muchos equipos no reportan señal/CCQ global en la fila del radio, pero sí
    # por estación: promediamos la señal/CCQ de las estaciones conectadas para dar un resumen útil.
    if reading.signal_dbm is None and stations:
        sigs = [s["signal_dbm"] for s in stations if s.get("signal_dbm") is not None]
        if sigs:
            reading.signal_dbm = round(sum(sigs) / len(sigs), 1)
    if reading.ccq is None and stations:
        ccqs = [s["ccq"] for s in stations if s.get("ccq") is not None]
        if ccqs:
            reading.ccq = round(sum(ccqs) / len(ccqs), 1)

    return reading


async def tcp_probe(ip: str, port: int, timeout: float = 2.5) -> bool:
    """Comprueba si el equipo responde por TCP en su puerto de gestión (ej. 443 u 80)."""
    try:
        _, writer = await asyncio.wait_for(asyncio.open_connection(ip, port), timeout=timeout)
        writer.close()
        try:
            await writer.wait_closed()
        except Exception:  # noqa: BLE001
            pass
        return True
    except Exception:  # noqa: BLE001
        return False


# Caché ligero por IP de la última versión SNMP que respondió (evita perder 4 s probando v2c en
# equipos airOS solo-v1 en cada ronda de sondeo).
_SNMP_VERSION_CACHE: dict[str, str] = {}
_SNMP_VERSION_CACHE_MAX = 2048


def _remember_snmp_version(ip: str, version: str) -> None:
    if ip not in _SNMP_VERSION_CACHE and len(_SNMP_VERSION_CACHE) >= _SNMP_VERSION_CACHE_MAX:
        _SNMP_VERSION_CACHE.pop(next(iter(_SNMP_VERSION_CACHE)), None)
    _SNMP_VERSION_CACHE[ip] = version


def _candidate_versions(ip: str) -> tuple[str, ...]:
    cached = _SNMP_VERSION_CACHE.get(ip)
    if cached == "v1":
        return ("v1", "v2c")
    return ("v2c", "v1")


class ApSnmpClient(SnmpClient):
    """Cliente SNMP con soporte de WALK para tablas de estaciones e interfaces de APs."""

    async def walk_column(
        self,
        ip: str,
        base_oid: str,
        version: str = "v2c",
        max_rows: int = 128,
        *,
        start_oid: str | None = None,
        deadline: float | None = None,
    ) -> dict[str, Any]:
        """Recorre una columna MIB y devuelve `{sufijo: valor}`."""
        prefix = base_oid + "."
        current = start_oid or base_oid
        result: dict[str, Any] = {}
        for _ in range(max_rows):
            if deadline is not None and time.monotonic() >= deadline:
                break
            try:
                var_binds = await self._next(ip, {"c": current}, version)
            except (SnmpError, SnmpStatusError):
                break
            if not var_binds:
                break
            oid, raw_value = var_binds[0]
            dotted = ".".join(str(n) for n in tuple(oid))
            if not dotted.startswith(prefix) or dotted == current:
                break
            val = _to_python(raw_value)
            if val is not None:
                result[dotted[len(prefix):]] = val
            current = dotted
        return result

    async def walk_table(
        self,
        ip: str,
        columns: dict[str, str],
        version: str = "v2c",
        max_rows: int = 128,
        *,
        deadline: float | None = None,
    ) -> dict[str, dict[str, Any]]:
        """Recorre varias columnas en paralelo por fila (multi-varbind GETNEXT).

        Reduce las rondas de `columnas * filas` a `filas` paquetes; si el agente responde con
        error SNMP de estado (ej. `noSuchName` en v1), cae limpiamente a caminar las columnas
        restantes de forma individual sin descartar las filas ya leídas.
        """
        if not columns or max_rows <= 0:
            return {}
        rows: dict[str, dict[str, Any]] = {}
        active: dict[str, str] = dict(columns)
        prefixes = {name: oid + "." for name, oid in columns.items()}

        for step in range(max_rows):
            if not active:
                break
            if deadline is not None and time.monotonic() >= deadline:
                break
            col_names = list(active.keys())
            try:
                var_binds = await self._next(ip, active, version)
            except SnmpStatusError:
                remaining_rows = max_rows - step
                for col_name in col_names:
                    col_values = await self.walk_column(
                        ip,
                        columns[col_name],
                        version=version,
                        max_rows=remaining_rows,
                        start_oid=active[col_name],
                        deadline=deadline,
                    )
                    for suffix, val in col_values.items():
                        rows.setdefault(suffix, {})[col_name] = val
                break
            except SnmpError:
                # Algunos firmwares (p. ej. Ubiquiti airOS) no contestan al pasar el último OID
                # de la tabla: devolvemos todas las filas ya recolectadas sin perder el sondeo.
                break

            next_active: dict[str, str] = {}
            for col_name, (oid, raw_value) in zip(col_names, var_binds, strict=False):
                dotted = ".".join(str(n) for n in tuple(oid))
                prefix = prefixes[col_name]
                if not dotted.startswith(prefix) or dotted == active[col_name]:
                    continue
                val = _to_python(raw_value)
                if val is not None:
                    rows.setdefault(dotted[len(prefix):], {})[col_name] = val
                next_active[col_name] = dotted
            active = next_active

        return rows

    async def _enrich_stations_ccq_from_cpe(
        self, stations: list[dict[str, Any]], vendor: str, preferred_version: str, *, budget_seconds: float = 6.0
    ) -> None:
        """
        Cuando el AP (p. ej. Ubiquiti airOS 8 / airMAX AC) no reporta un CCQ válido por estación,
        consulta directamente por SNMP la columna de CCQ de cada estación que tenga IP válida.
        Si la estación no responde o no tiene SNMP habilitado, deja `ccq = None`.
        """
        oid = f"{_UBNT_WL}.7" if vendor == "ubiquiti" else (f"{_MTX_WL_STAT}.9" if vendor == "mikrotik" else None)
        if not oid:
            return
        pending = [
            st for st in stations
            if st.get("ccq") is None and st.get("ip") and st.get("ip") != "0.0.0.0"
        ]
        if not pending:
            return

        versions = (preferred_version, "v1" if preferred_version == "v2c" else "v2c")
        sem = asyncio.Semaphore(12)

        async def _probe_one(st: dict[str, Any]) -> None:
            sta_ip = st["ip"]
            async with sem:
                for ver in versions:
                    try:
                        vals = await asyncio.wait_for(
                            self.first_rows(sta_ip, {"ccq": oid}, ver),
                            timeout=1.8,
                        )
                        ccq_val = _valid_ccq(vals.get("ccq"))
                        if ccq_val is not None:
                            st["ccq"] = ccq_val
                            st["ccq_source"] = "cpe"
                        return
                    except (SnmpError, TimeoutError):
                        continue
                    except Exception:  # noqa: BLE001
                        return

        tasks = [asyncio.create_task(_probe_one(st)) for st in pending]
        try:
            await asyncio.wait_for(asyncio.gather(*tasks, return_exceptions=True), timeout=budget_seconds)
        except TimeoutError:
            for task in tasks:
                if not task.done():
                    task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)

    async def _read_cpu_loads(self, ip: str, version: str, budget_seconds: float) -> list[float]:
        try:
            cpu_map = await asyncio.wait_for(
                self.walk_column(ip, HR_PROCESSOR_LOAD, version=version, max_rows=16, deadline=time.monotonic() + budget_seconds),
                timeout=budget_seconds + 1.0,
            )
            return [v for v in (_number(x) for x in cpu_map.values()) if v is not None]
        except Exception:  # noqa: BLE001
            return []

    async def _read_if_octets(self, ip: str, version: str, budget_seconds: float) -> tuple[int | None, int | None]:
        deadline = time.monotonic() + budget_seconds
        try:
            in_oid = IF_HC_IN_OCTETS if version == "v2c" else IF_IN_OCTETS
            out_oid = IF_HC_OUT_OCTETS if version == "v2c" else IF_OUT_OCTETS
            rows = await asyncio.wait_for(
                self.walk_table(
                    ip,
                    {"descr": IF_DESCR, "in": in_oid, "out": out_oid},
                    version=version,
                    max_rows=32,
                    deadline=deadline,
                ),
                timeout=budget_seconds + 1.0,
            )
            descrs = {idx: row["descr"] for idx, row in rows.items() if "descr" in row}
            in_map = {idx: row["in"] for idx, row in rows.items() if "in" in row}
            out_map = {idx: row["out"] for idx, row in rows.items() if "out" in row}
            if descrs and not in_map and version == "v2c" and time.monotonic() < deadline:
                fallback = await asyncio.wait_for(
                    self.walk_table(
                        ip,
                        {"in": IF_IN_OCTETS, "out": IF_OUT_OCTETS},
                        version=version,
                        max_rows=32,
                        deadline=deadline,
                    ),
                    timeout=max(1.5, deadline - time.monotonic() + 1.0),
                )
                in_map = {idx: row["in"] for idx, row in fallback.items() if "in" in row}
                out_map = {idx: row["out"] for idx, row in fallback.items() if "out" in row}
            if descrs:
                return pick_primary_interface(descrs, in_map, out_map)
        except Exception:  # noqa: BLE001
            pass
        return None, None

    async def read_ap(
        self, ip: str, probe_port: int | None = None, *, include_stations: bool = True
    ) -> ApReading:
        system, version, error = None, None, None
        for version in _candidate_versions(ip):
            try:
                system = await self.get(ip, [SYS_OBJECT_ID, SYS_DESCR, SYS_UPTIME, SYS_NAME], version)
                _remember_snmp_version(ip, version)
                break
            except SnmpError as exc:
                error = _short_error(str(exc))
            except Exception as exc:  # noqa: BLE001
                error = _short_error(f"{type(exc).__name__}: {exc}")
                break

        if system is None:
            # Si SNMP falló, comprobamos conectividad TCP al puerto web del equipo para
            # distinguir "AP caído" (offline) de "AP en línea pero sin SNMP" (degraded).
            if probe_port and await tcp_probe(ip, probe_port):
                return ApReading(
                    reachable=False,
                    status="degraded",
                    error="Responde por red pero no por SNMP (¿SNMP activo y community correcta?)",
                )
            return ApReading(reachable=False, status="offline", error=error)

        vendor = detect_vendor(system.get(SYS_OBJECT_ID))
        metrics: dict[str, Any] = {}
        stations: list[dict[str, Any]] = []

        metrics_budget = max(6.0, self.timeout * 4.0)
        stations_budget = max(16.0, self.timeout * 9.0)

        try:
            if vendor == "ubiquiti":
                metrics = await asyncio.wait_for(
                    self.first_rows(ip, UBNT_AP_COLUMNS, version),
                    timeout=metrics_budget,
                )
                if include_stations:
                    sta_hint = _number(metrics.get("connected_stations"))
                    if sta_hint is not None and sta_hint <= 0:
                        sta_rows: dict[str, dict[str, Any]] = {}
                    else:
                        # Limitar al número reportado evita el GETNEXT extra tras la última estación,
                        # donde airOS 8 suele no responder y provocar un timeout innecesario.
                        sta_max = min(128, int(sta_hint)) if sta_hint and sta_hint > 0 else 128
                        sta_rows = await self.walk_table(
                            ip,
                            UBNT_STA_COLUMNS,
                            version=version,
                            max_rows=sta_max,
                            deadline=time.monotonic() + stations_budget,
                        )
                    stations = _parse_ubnt_stations(sta_rows)
            elif vendor == "mikrotik":
                ap_metrics = await asyncio.wait_for(
                    self.first_rows(ip, MTX_AP_COLUMNS, version),
                    timeout=metrics_budget,
                )
                stat_metrics = await asyncio.wait_for(
                    self.first_rows(ip, MTX_STAT_COLUMNS, version),
                    timeout=metrics_budget,
                )
                # Priorizamos tabla AP si existe, completando con tabla Estación (PtP station)
                metrics = {**stat_metrics, **ap_metrics}
                if include_stations:
                    sta_hint = _number(metrics.get("connected_stations"))
                    sta_max = min(128, int(sta_hint)) if sta_hint and sta_hint > 0 else 128
                    rtab_rows = await self.walk_table(
                        ip,
                        MTX_RTAB_COLUMNS,
                        version=version,
                        max_rows=sta_max,
                        deadline=time.monotonic() + stations_budget,
                    )
                    stations = _parse_mtx_stations(rtab_rows)
        except Exception as exc:  # noqa: BLE001
            logger.debug("SNMP AP: sin métricas inalámbricas completas de %s: %s", ip, exc)

        cpu_loads: list[float] = []
        if_octets: tuple[int | None, int | None] = (None, None)

        if include_stations:
            # Las consultas de CCQ a los CPE van a IPs distintas del AP, así que corren en paralelo
            # con la lectura de interfaces/CPU del AP para no sumar latencia ni superar el presupuesto.
            async def _read_ap_extras() -> tuple[list[float], tuple[int | None, int | None]]:
                octets = await self._read_if_octets(ip, version, budget_seconds=max(6.0, self.timeout * 4.0))
                loads = await self._read_cpu_loads(ip, version, budget_seconds=max(3.0, self.timeout * 2.0))
                return loads, octets

            async def _enrich_ccq() -> None:
                if not stations:
                    return
                try:
                    await self._enrich_stations_ccq_from_cpe(stations, vendor, version, budget_seconds=6.0)
                except Exception as exc:  # noqa: BLE001
                    logger.debug("SNMP AP: respaldo de CCQ desde estaciones en %s falló: %s", ip, exc)

            (cpu_loads, if_octets), _ = await asyncio.gather(_read_ap_extras(), _enrich_ccq())

        reading = parse_ap_reading(system, metrics, stations=stations, cpu_loads=cpu_loads, if_octets=if_octets)
        reading.snmp_version = version
        return reading
