"""Test de velocidad entre el navegador y este servidor (ping, descarga y subida).

- `GET /speedtest/ping` es público y mínimo: solo devuelve la IP con la que llega el equipo.
- Descarga y subida piden sesión iniciada, para que nadie use el servidor como fuente de tráfico.
- Los datos de descarga son aleatorios (no se pueden comprimir) y la respuesta lleva
  `X-Accel-Buffering: no` para que nginx no la almacene antes de enviarla.
"""
import os
from collections.abc import AsyncIterator

from fastapi import APIRouter, HTTPException, Query, Request, status
from fastapi.responses import JSONResponse, StreamingResponse

from app.core.deps import CurrentUser

router = APIRouter(prefix="/speedtest", tags=["Test de velocidad"])

MAX_DOWNLOAD_BYTES = 50 * 1024 * 1024
MAX_UPLOAD_BYTES = 32 * 1024 * 1024
_BLOCK = os.urandom(256 * 1024)
NO_CACHE = {"Cache-Control": "no-store, no-cache, no-transform", "Pragma": "no-cache"}


def client_ip(request: Request) -> str | None:
    real = request.headers.get("x-real-ip")
    if real:
        return real.strip()
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        return forwarded.split(",")[0].strip()
    return request.client.host if request.client else None


@router.get("/ping")
def ping(request: Request) -> JSONResponse:
    return JSONResponse({"ip": client_ip(request)}, headers=NO_CACHE)


async def _random_bytes(size: int) -> AsyncIterator[bytes]:
    block = memoryview(_BLOCK)
    sent = 0
    while sent < size:
        n = min(len(block), size - sent)
        yield bytes(block[:n])
        sent += n


@router.get("/download")
def download(
    _user: CurrentUser,
    size: int = Query(default=10 * 1024 * 1024, ge=1024, le=MAX_DOWNLOAD_BYTES, alias="bytes"),
) -> StreamingResponse:
    headers = {**NO_CACHE, "Content-Length": str(size), "X-Accel-Buffering": "no"}
    return StreamingResponse(_random_bytes(size), media_type="application/octet-stream", headers=headers)


@router.post("/upload")
async def upload(request: Request, _user: CurrentUser) -> JSONResponse:
    received = 0
    async for chunk in request.stream():
        received += len(chunk)
        if received > MAX_UPLOAD_BYTES:
            raise HTTPException(
                status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                detail=f"Máximo {MAX_UPLOAD_BYTES // (1024 * 1024)} MB por envío",
            )
    return JSONResponse({"bytes": received}, headers=NO_CACHE)
