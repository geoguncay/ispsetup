/**
 * Ejecuta las fases del test de velocidad contra /api/speedtest. Varias conexiones en paralelo
 * (como hacen los test conocidos) para llenar enlaces rápidos con una sola PC.
 */
import { api } from '@/services/api'
import type { Sample } from './stats'

const BASE = '/api/speedtest'
const MB = 1024 * 1024
const MAX_DOWNLOAD_CHUNK = 25 * MB
const MAX_UPLOAD_CHUNK = 16 * MB
const SAMPLE_EVERY_MS = 200

const now = () => performance.now()
const bust = () => `r=${Math.random().toString(36).slice(2)}`

export class SpeedTestError extends Error {}

/** Asegura una sesión vigente (el cliente de la API renueva el token si venció) y lo devuelve. */
export async function sessionToken(): Promise<string> {
  await api.get('/auth/me')
  const token = localStorage.getItem('access_token')
  if (!token) throw new SpeedTestError('No hay sesión iniciada')
  return token
}

export async function measurePing(count: number, signal: AbortSignal): Promise<{ rtts: number[]; ip: string | null }> {
  const rtts: number[] = []
  let ip: string | null = null
  for (let i = 0; i <= count; i++) {
    const t0 = now()
    const res = await fetch(`${BASE}/ping?${bust()}`, { cache: 'no-store', signal })
    if (!res.ok) throw new SpeedTestError(`El servidor respondió ${res.status} al ping`)
    const data = (await res.json()) as { ip: string | null }
    rtts.push(now() - t0)
    ip = data.ip
  }
  return { rtts, ip }
}

interface PhaseOptions {
  seconds: number
  streams: number
  token: string
  signal: AbortSignal
  onSample: (samples: Sample[]) => void
}

/** Corre `streams` tareas en paralelo durante `seconds` y va tomando muestras de los bytes. */
async function timedPhase(
  opts: PhaseOptions,
  worker: (ctrl: AbortController, add: (n: number) => void, start: number, durationMs: number) => Promise<void>,
): Promise<Sample[]> {
  const ctrl = new AbortController()
  const onOuterAbort = () => ctrl.abort()
  opts.signal.addEventListener('abort', onOuterAbort, { once: true })
  const durationMs = opts.seconds * 1000
  const start = now()
  let bytes = 0
  const add = (n: number) => { bytes += n }
  const samples: Sample[] = [{ t: 0, bytes: 0 }]
  const timer = setInterval(() => {
    samples.push({ t: now() - start, bytes })
    opts.onSample(samples)
  }, SAMPLE_EVERY_MS)
  const stopper = setTimeout(() => ctrl.abort(), durationMs)
  try {
    await Promise.all(
      Array.from({ length: opts.streams }, () =>
        worker(ctrl, add, start, durationMs).catch((err) => {
          if (!ctrl.signal.aborted) throw err
        }),
      ),
    )
  } finally {
    clearInterval(timer)
    clearTimeout(stopper)
    samples.push({ t: now() - start, bytes })
    ctrl.abort()
    opts.signal.removeEventListener('abort', onOuterAbort)
  }
  if (opts.signal.aborted) throw new DOMException('Cancelado', 'AbortError')
  opts.onSample(samples)
  return samples
}

export function measureDownload(opts: PhaseOptions): Promise<Sample[]> {
  return timedPhase(opts, async (ctrl, add, start, durationMs) => {
    let size = MB
    while (!ctrl.signal.aborted && now() - start < durationMs) {
      const t0 = now()
      const res = await fetch(`${BASE}/download?bytes=${size}&${bust()}`, {
        headers: { Authorization: `Bearer ${opts.token}` },
        cache: 'no-store',
        signal: ctrl.signal,
      })
      if (!res.ok || !res.body) throw new SpeedTestError(`El servidor respondió ${res.status} a la descarga`)
      const reader = res.body.getReader()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        add(value.byteLength)
      }
      // Pedidos más grandes si el enlace es rápido: menos tiempo perdido entre pedidos.
      if (now() - t0 < 1500) size = Math.min(size * 2, MAX_DOWNLOAD_CHUNK)
    }
  })
}

let payload: Uint8Array | null = null
/** 1 MB aleatorio (crypto.getRandomValues entrega como máximo 64 KB por llamada). */
function randomPayload(): Uint8Array {
  if (payload) return payload
  const buf = new Uint8Array(MB)
  for (let i = 0; i < buf.length; i += 65536) crypto.getRandomValues(buf.subarray(i, i + 65536))
  payload = buf
  return buf
}

function sendOnce(size: number, token: string, ctrl: AbortController, add: (n: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const chunk = randomPayload()
    const blob = new Blob(Array.from({ length: Math.max(1, Math.round(size / MB)) }, () => chunk as BlobPart), { type: 'application/octet-stream' })
    const xhr = new XMLHttpRequest()
    let sent = 0
    const onAbort = () => xhr.abort()
    const done = () => ctrl.signal.removeEventListener('abort', onAbort)
    xhr.open('POST', `${BASE}/upload?${bust()}`)
    xhr.setRequestHeader('Authorization', `Bearer ${token}`)
    xhr.setRequestHeader('Content-Type', 'application/octet-stream')
    xhr.upload.onprogress = (e) => {
      add(e.loaded - sent)
      sent = e.loaded
    }
    xhr.onload = () => {
      done()
      if (xhr.status >= 200 && xhr.status < 300) resolve()
      else reject(new SpeedTestError(`El servidor respondió ${xhr.status} a la subida`))
    }
    xhr.onerror = () => { done(); reject(new SpeedTestError('Error de red durante la subida')) }
    xhr.onabort = () => { done(); resolve() }
    ctrl.signal.addEventListener('abort', onAbort, { once: true })
    xhr.send(blob)
  })
}

export function measureUpload(opts: PhaseOptions): Promise<Sample[]> {
  return timedPhase(opts, async (ctrl, add, start, durationMs) => {
    let size = MB
    while (!ctrl.signal.aborted && now() - start < durationMs) {
      const t0 = now()
      await sendOnce(size, opts.token, ctrl, add)
      if (now() - t0 < 1500) size = Math.min(size * 2, MAX_UPLOAD_CHUNK)
    }
  })
}
