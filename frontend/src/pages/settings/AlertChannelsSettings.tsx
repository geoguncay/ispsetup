/**
 * Canales adicionales de alertas (Ajustes ▸ Notificaciones): destinatarios de correo y webhook.
 * Telegram tiene su propio formulario; el servidor SMTP se configura en "Correo (SMTP)".
 */
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CalendarClock, CheckCircle2, Loader2, Mail, Save, Send, Webhook, XCircle } from 'lucide-react'
import {
  CHANNEL_LABELS,
  EXTERNAL_ALERT_CHANNELS,
  getAlertChannels,
  getDigestSettings,
  sendDigestNow,
  updateDigestSettings,
  type DigestSettings,
  testAlertChannel,
  updateAlertChannels,
  type AlertChannel,
  type AlertChannelsRead,
  type AlertChannelsWrite,
  type AlertChannelTestResult,
} from '@/services/alerts'
import { saveButtonClass } from '@/lib/utils'

type StatusSetter = (msg: { type: 'success' | 'error'; text: string } | null) => void

function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${checked ? 'bg-brand-500' : 'bg-secondary'}`}
    >
      <span className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${checked ? 'translate-x-5' : 'translate-x-0'}`} />
    </button>
  )
}

function TestResultBox({ result }: { result: AlertChannelTestResult }) {
  return (
    <div className={`rounded-lg p-3.5 flex items-start gap-3 text-xs ${result.success
      ? 'bg-emerald-500/10 border border-emerald-500/30 text-emerald-300'
      : 'bg-destructive/10 border border-destructive/30 text-destructive'}`}
    >
      {result.success ? <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" /> : <XCircle className="w-4 h-4 shrink-0 mt-0.5" />}
      <div className="space-y-0.5">
        <p className="font-semibold">{result.message}</p>
        {result.error && <p className="text-muted-foreground break-all">{result.error}</p>}
      </div>
    </div>
  )
}

function useChannelMutations(setStatusMessage: StatusSetter, okText: string) {
  const queryClient = useQueryClient()
  const save = useMutation({
    mutationFn: (payload: AlertChannelsWrite) => updateAlertChannels(payload),
    onSuccess: (data) => {
      queryClient.setQueryData(['alert-channels'], data)
      queryClient.invalidateQueries({ queryKey: ['notification-preferences'] })
      setStatusMessage({ type: 'success', text: okText })
    },
    onError: (err: unknown) => {
      const msg = (err as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail
      setStatusMessage({ type: 'error', text: typeof msg === 'string' ? msg : 'No se pudo guardar la configuración.' })
    },
  })
  const [testResult, setTestResult] = useState<AlertChannelTestResult | null>(null)
  const test = useMutation({
    mutationFn: (channel: AlertChannel) => testAlertChannel(channel),
    onSuccess: setTestResult,
    onError: () => setTestResult({ success: false, message: 'Error al probar el canal.' }),
  })
  return { save, test, testResult, setTestResult }
}

function EmailAlertsForm({ data, setStatusMessage }: { data: AlertChannelsRead; setStatusMessage: StatusSetter }) {
  const [enabled, setEnabled] = useState(data.alert_email_enabled)
  const [recipients, setRecipients] = useState(data.alert_email_recipients ?? '')
  const { save, test, testResult, setTestResult } = useChannelMutations(setStatusMessage, 'Alertas por correo guardadas.')
  const isDirty = enabled !== data.alert_email_enabled || (recipients.trim() || null) !== (data.alert_email_recipients ?? null)

  return (
    <form
      onSubmit={(e) => { e.preventDefault(); save.mutate({ alert_email_enabled: enabled, alert_email_recipients: recipients.trim() || null }) }}
      className="glass-card p-6 space-y-5"
    >
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="text-lg font-semibold text-foreground flex items-center gap-2">
            <Mail className="w-5 h-5 text-brand-400" /> Alertas por correo
          </h3>
          <p className="text-muted-foreground text-xs mt-1">
            Envía las alertas a estos correos usando el servidor SMTP de arriba.
          </p>
        </div>
        <Switch checked={enabled} onChange={(v) => { setEnabled(v); setTestResult(null) }} label="Habilitar alertas por correo" />
      </div>

      {!data.smtp_configured && (
        <p className="text-xs text-amber-400">Configura y guarda primero el servidor SMTP.</p>
      )}

      <div className="space-y-1.5">
        <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider block">Destinatarios</label>
        <input
          value={recipients}
          onChange={(e) => { setRecipients(e.target.value); setTestResult(null) }}
          placeholder="noc@miisp.com, soporte@miisp.com"
          className="input-field"
        />
        <span className="text-[11px] text-muted-foreground block">Separados por coma.</span>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => test.mutate('email')}
          disabled={test.isPending || isDirty || !data.smtp_configured || !data.alert_email_recipients}
          className="btn-secondary text-xs px-3.5 py-2"
          title={isDirty ? 'Guarda los cambios antes de probar' : undefined}
        >
          {test.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
          Enviar correo de prueba
        </button>
        <button type="submit" disabled={save.isPending} className={saveButtonClass(isDirty, save.isPending)}>
          {save.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
          Guardar
        </button>
      </div>
      {testResult && <TestResultBox result={testResult} />}
    </form>
  )
}

function WebhookForm({ data, setStatusMessage }: { data: AlertChannelsRead; setStatusMessage: StatusSetter }) {
  const [enabled, setEnabled] = useState(data.webhook_enabled)
  const [url, setUrl] = useState(data.webhook_url ?? '')
  const [secret, setSecret] = useState('')
  const { save, test, testResult, setTestResult } = useChannelMutations(setStatusMessage, 'Webhook de alertas guardado.')
  const isDirty = enabled !== data.webhook_enabled || (url.trim() || null) !== (data.webhook_url ?? null) || secret !== ''

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        save.mutate(
          { webhook_enabled: enabled, webhook_url: url.trim() || null, ...(secret ? { webhook_secret: secret } : {}) },
          { onSuccess: () => setSecret('') },
        )
      }}
      className="glass-card p-6 space-y-5"
    >
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="text-lg font-semibold text-foreground flex items-center gap-2">
            <Webhook className="w-5 h-5 text-brand-400" /> Webhook de alertas
          </h3>
          <p className="text-muted-foreground text-xs mt-1">
            ISPSETUP hace un POST JSON a esta URL con cada alerta (campos <span className="font-mono">event</span>,{' '}
            <span className="font-mono">entity_name</span>, <span className="font-mono">title</span>,{' '}
            <span className="font-mono">text</span>…). Sirve para Slack, Discord, n8n o tu propio sistema.
          </p>
        </div>
        <Switch checked={enabled} onChange={(v) => { setEnabled(v); setTestResult(null) }} label="Habilitar webhook" />
      </div>

      <div className="space-y-1.5">
        <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider block">URL</label>
        <input
          type="url"
          value={url}
          onChange={(e) => { setUrl(e.target.value); setTestResult(null) }}
          placeholder="https://hooks.slack.com/services/..."
          className="input-field font-mono"
        />
      </div>

      <div className="space-y-1.5">
        <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider block">
          Secreto de firma <span className="normal-case font-normal">(opcional)</span>{' '}
          {data.webhook_secret_set && <span className="text-emerald-400 normal-case">(configurado)</span>}
        </label>
        <input
          type="password"
          value={secret}
          onChange={(e) => setSecret(e.target.value)}
          placeholder={data.webhook_secret_set ? '••••••••' : ''}
          className="input-field font-mono"
        />
        <span className="text-[11px] text-muted-foreground block">
          Si lo defines, cada petición lleva la cabecera <span className="font-mono">X-ISPSETUP-Signature: sha256=…</span>{' '}
          (HMAC del cuerpo). Déjalo vacío para mantener el actual.
        </span>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => test.mutate('webhook')}
          disabled={test.isPending || isDirty || !data.webhook_url}
          className="btn-secondary text-xs px-3.5 py-2"
          title={isDirty ? 'Guarda los cambios antes de probar' : undefined}
        >
          {test.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
          Enviar prueba
        </button>
        <button type="submit" disabled={save.isPending} className={saveButtonClass(isDirty, save.isPending)}>
          {save.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
          Guardar
        </button>
      </div>
      {testResult && <TestResultBox result={testResult} />}
    </form>
  )
}

function useChannelsQuery(isAdmin: boolean) {
  return useQuery({ queryKey: ['alert-channels'], queryFn: getAlertChannels, enabled: isAdmin })
}

function Loading() {
  return (
    <div className="glass-card p-10 flex items-center justify-center gap-2 text-muted-foreground text-sm">
      <Loader2 className="w-4 h-4 animate-spin" /> Cargando...
    </div>
  )
}

export function EmailAlertsSection({ isAdmin, setStatusMessage }: { isAdmin: boolean; setStatusMessage: StatusSetter }) {
  const { data } = useChannelsQuery(isAdmin)
  if (!data) return <Loading />
  return <EmailAlertsForm key={JSON.stringify(data)} data={data} setStatusMessage={setStatusMessage} />
}

export function WebhookSection({ isAdmin, setStatusMessage }: { isAdmin: boolean; setStatusMessage: StatusSetter }) {
  const { data } = useChannelsQuery(isAdmin)
  if (!data) return <Loading />
  return <WebhookForm key={JSON.stringify(data)} data={data} setStatusMessage={setStatusMessage} />
}

// ── Resumen periódico ────────────────────────────────────────────────────────
const WEEKDAYS = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo']

function DigestForm({ initial, setStatusMessage }: { initial: DigestSettings; setStatusMessage: StatusSetter }) {
  const queryClient = useQueryClient()
  const [form, setForm] = useState<DigestSettings>({
    digest_enabled: initial.digest_enabled,
    digest_frequency: initial.digest_frequency,
    digest_hour: initial.digest_hour,
    digest_weekday: initial.digest_weekday,
    digest_channels: initial.digest_channels,
  })
  const [testResult, setTestResult] = useState<AlertChannelTestResult | null>(null)
  const set = <K extends keyof DigestSettings>(k: K, v: DigestSettings[K]) => setForm((f) => ({ ...f, [k]: v }))
  const save = useMutation({
    mutationFn: () => updateDigestSettings(form),
    onSuccess: (data) => {
      queryClient.setQueryData(['alert-digest'], data)
      setStatusMessage({ type: 'success', text: 'Resumen periódico guardado.' })
    },
    onError: () => setStatusMessage({ type: 'error', text: 'No se pudo guardar el resumen.' }),
  })
  const test = useMutation({ mutationFn: sendDigestNow, onSuccess: setTestResult })
  const toggle = (c: AlertChannel) =>
    set('digest_channels', form.digest_channels.includes(c) ? form.digest_channels.filter((x) => x !== c) : [...form.digest_channels, c])

  return (
    <form onSubmit={(e) => { e.preventDefault(); save.mutate() }} className="glass-card p-6 space-y-5">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="text-base font-semibold text-foreground flex items-center gap-2">
            <CalendarClock className="w-5 h-5 text-brand-400" /> Resumen periódico de alertas
          </h3>
          <p className="text-xs text-muted-foreground mt-1 max-w-xl">
            Alertas nuevas por tipo, equipos con más tiempo caídos, alertas activas, pendientes de revisión y
            estado de los respaldos del período.
          </p>
        </div>
        <Switch checked={form.digest_enabled} onChange={(v) => set('digest_enabled', v)} label="Activar resumen" />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="space-y-1.5">
          <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider block">Frecuencia</label>
          <select value={form.digest_frequency} onChange={(e) => set('digest_frequency', e.target.value as DigestSettings['digest_frequency'])} className="input-field">
            <option value="daily">Diario</option>
            <option value="weekly">Semanal</option>
          </select>
        </div>
        {form.digest_frequency === 'weekly' && (
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider block">Día</label>
            <select value={form.digest_weekday} onChange={(e) => set('digest_weekday', Number(e.target.value))} className="input-field">
              {WEEKDAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}
            </select>
          </div>
        )}
        <div className="space-y-1.5">
          <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider block">Hora</label>
          <select value={form.digest_hour} onChange={(e) => set('digest_hour', Number(e.target.value))} className="input-field">
            {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, '0')}:00</option>)}
          </select>
        </div>
      </div>

      <div className="space-y-1.5">
        <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider block">Enviar por</label>
        <div className="flex flex-wrap gap-2">
          {EXTERNAL_ALERT_CHANNELS.map((c) => (
            <label key={c} className={`flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs cursor-pointer select-none ${form.digest_channels.includes(c) ? 'border-brand-500/60 bg-brand-500/10 text-foreground' : 'border-border/60 text-muted-foreground'}`}>
              <input type="checkbox" className="sr-only" checked={form.digest_channels.includes(c)} onChange={() => toggle(c)} />
              {CHANNEL_LABELS[c]}
            </label>
          ))}
        </div>
        {initial.digest_last_sent_at && (
          <p className="text-[11px] text-muted-foreground">Último envío: {new Date(initial.digest_last_sent_at).toLocaleString()}</p>
        )}
      </div>

      {testResult && <TestResultBox result={testResult} />}

      <div className="flex justify-end gap-2 pt-4 border-t border-border/50">
        <button type="button" onClick={() => test.mutate()} disabled={test.isPending || !initial.digest_channels.length} className="btn-secondary"
          title={initial.digest_channels.length ? 'Envía ahora el resumen del período' : 'Guarda primero al menos un canal'}>
          {test.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />} Enviar ahora
        </button>
        <button type="submit" disabled={save.isPending} className="btn-primary">
          {save.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />} Guardar
        </button>
      </div>
    </form>
  )
}

export function DigestSection({ isAdmin, setStatusMessage }: { isAdmin: boolean; setStatusMessage: StatusSetter }) {
  const { data } = useQuery({ queryKey: ['alert-digest'], queryFn: getDigestSettings, enabled: isAdmin })
  if (!data) return null
  return <DigestForm key={JSON.stringify(data)} initial={data} setStatusMessage={setStatusMessage} />
}
