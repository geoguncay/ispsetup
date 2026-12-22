/**
 * Ajustes de Notificaciones — contenedor de la categoría "Notificaciones" en SettingsPage.
 * Sub-pestañas: Telegram Bot (credenciales globales del canal), Correo (SMTP + destinatarios de
 * alertas) y Webhook.
 * Los eventos a notificar y la verificación de salida a Internet se personalizan por equipo
 * en Ajustes de cada router y balanceador.
 */
import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Bell, Save, Loader2, Send, CheckCircle2, XCircle, HelpCircle, Info,
} from 'lucide-react'
import {
  getSystemSettings,
  getTelegramSettings,
  testTelegramSettings,
  updateNotifications,
  updateTelegramSettings,
  type SmtpSettingsRead,
  type TelegramSettingsRead,
  type TelegramTestResult,
} from '@/services/systemSettings'
import { saveButtonClass } from '@/lib/utils'
import { useFormDirty } from '@/hooks/useFormDirty'
import { SettingsSubTabs } from './SettingsSubTabs'
import { EmailAlertsSection, DigestSection, WebhookSection } from './AlertChannelsSettings'
import { NotificationMatrixPanel } from './NotificationMatrixPanel'
import { AlertRulesPanel } from '@/pages/alerts/AlertRulesPanel'

type StatusSetter = (msg: { type: 'success' | 'error'; text: string } | null) => void

type SubTab = 'matrix' | 'telegram' | 'smtp' | 'webhook' | 'digest' | 'rules'

const SUB_TABS: { id: SubTab; label: string }[] = [
  { id: 'matrix', label: 'Eventos y Canales' },
  { id: 'telegram', label: 'Telegram Bot' },
  { id: 'smtp', label: 'Correo (SMTP)' },
  { id: 'webhook', label: 'Webhook' },
  { id: 'digest', label: 'Resumen' },
  { id: 'rules', label: 'Reglas por Router' },
]

// ── Telegram Bot (canal global) ──────────────────────────────────────────────
function TelegramSettingsForm({
  data,
  onSaved,
  setStatusMessage,
}: {
  data: TelegramSettingsRead
  onSaved: () => void
  setStatusMessage: StatusSetter
}) {
  const [tgEnabled, setTgEnabled] = useState(data.tg_enabled)
  const [botToken, setBotToken] = useState('')
  const [chatId, setChatId] = useState(data.tg_chat_id ?? '')
  const [threadId, setThreadId] = useState(data.tg_thread_id != null ? String(data.tg_thread_id) : '')
  const [testResult, setTestResult] = useState<TelegramTestResult | null>(null)

  const parsedThread = threadId.trim() ? parseInt(threadId.trim(), 10) : null

  const isDirty =
    tgEnabled !== data.tg_enabled ||
    botToken.trim() !== '' ||
    (chatId.trim() || null) !== (data.tg_chat_id ?? null) ||
    (Number.isNaN(parsedThread) ? null : parsedThread) !== (data.tg_thread_id ?? null)

  const saveMutation = useMutation({
    mutationFn: () =>
      updateTelegramSettings({
        tg_enabled: tgEnabled,
        ...(botToken.trim() ? { tg_bot_token: botToken.trim() } : {}),
        tg_chat_id: chatId.trim() || null,
        tg_thread_id: parsedThread && !Number.isNaN(parsedThread) ? parsedThread : null,
      }),
    onSuccess: () => {
      setBotToken('')
      onSaved()
      setStatusMessage({ type: 'success', text: 'Configuración del bot de Telegram guardada.' })
    },
    onError: (err: unknown) => {
      const msg = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail
      setStatusMessage({ type: 'error', text: msg || 'No se pudo guardar la configuración de Telegram.' })
    },
  })

  const testMutation = useMutation({
    mutationFn: () =>
      testTelegramSettings({
        ...(botToken.trim() ? { tg_bot_token: botToken.trim() } : {}),
        ...(chatId.trim() ? { tg_chat_id: chatId.trim() } : {}),
        tg_thread_id: parsedThread && !Number.isNaN(parsedThread) ? parsedThread : null,
      }),
    onSuccess: (res) => setTestResult(res),
    onError: (err: unknown) => {
      const msg = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail
      setTestResult({ success: false, message: msg || 'Error al probar el envío a Telegram.' })
    },
  })

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        saveMutation.mutate()
      }}
      className="glass-card p-6 space-y-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h3 className="text-lg font-semibold text-foreground flex items-center gap-2">
            <Send className="w-5 h-5 text-sky-400" />
            Alertas por Telegram Bot
          </h3>
          <p className="text-muted-foreground text-xs mt-1">
            Configura el bot y el chat o grupo destino donde ISPSETUP enviará las alertas de red.
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={tgEnabled}
          aria-label="Habilitar alertas por Telegram"
          onClick={() => setTgEnabled((v) => !v)}
          className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors focus:outline-none ${
            tgEnabled ? 'bg-brand-500' : 'bg-secondary'
          }`}
        >
          <span
            className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${
              tgEnabled ? 'translate-x-5' : 'translate-x-0'
            }`}
          />
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="space-y-1.5 sm:col-span-2">
          <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider block">
            Bot Token {data.tg_bot_token_set && <span className="text-emerald-400 normal-case">(configurado)</span>}
          </label>
          <input
            type="password"
            value={botToken}
            onChange={(e) => { setBotToken(e.target.value); setTestResult(null) }}
            placeholder={data.tg_bot_token_set ? '••••••••••••••••••••••••••••' : '123456789:ABCdefGHIjklMNO...'}
            className="input-field font-mono"
          />
          <span className="text-[11px] text-muted-foreground block">
            Se guarda cifrado. Déjalo vacío para mantener el token actual.
          </span>
        </div>

        <div className="space-y-1.5">
          <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider block">
            Topic / Thread ID <span className="normal-case font-normal">(opcional)</span>
          </label>
          <input
            type="number"
            min={1}
            value={threadId}
            onChange={(e) => { setThreadId(e.target.value); setTestResult(null) }}
            placeholder="Ej. 12"
            className="input-field font-mono"
          />
          <span className="text-[11px] text-muted-foreground block">
            Solo para supergrupos con temas activados.
          </span>
        </div>

        <div className="space-y-1.5 sm:col-span-3">
          <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider block">
            Chat ID(s) de destino
          </label>
          <input
            type="text"
            value={chatId}
            onChange={(e) => { setChatId(e.target.value); setTestResult(null) }}
            placeholder="-1001234567890 (o varios separados por coma)"
            className="input-field font-mono"
          />
        </div>
      </div>

      <div className="flex items-start gap-2.5 rounded-lg border border-brand-500/25 bg-brand-500/5 px-3.5 py-2.5 text-xs text-muted-foreground">
        <Info className="w-4 h-4 shrink-0 mt-0.5 text-brand-400" />
        <span>
          Los <strong className="text-foreground">Eventos a notificar</strong> y la{' '}
          <strong className="text-foreground">Verificación de salida a Internet</strong> se personalizan de forma independiente dentro de{' '}
          <strong className="text-foreground">Ajustes ▸ Notificaciones</strong> en cada router y balanceador. Las alertas
          de consumo y saturación se definen en <strong className="text-foreground">Notificaciones ▸ Reglas</strong>.
        </span>
      </div>

      {/* Guía rápida colapsable */}
      <details className="rounded-lg border border-border/50 bg-secondary/15 p-3 text-xs text-muted-foreground">
        <summary className="cursor-pointer font-medium text-foreground flex items-center gap-1.5">
          <HelpCircle className="w-3.5 h-3.5 text-brand-400" />
          ¿Cómo crear el bot y obtener el Chat ID?
        </summary>
        <ol className="mt-2.5 ml-4 list-decimal space-y-1 leading-relaxed">
          <li>Abre <span className="font-mono text-foreground">@BotFather</span> en Telegram, envía <span className="font-mono">/newbot</span> y copia el <strong>Bot Token</strong>.</li>
          <li>Agrega el bot a tu grupo de técnicos (o envíale un mensaje privado <span className="font-mono">/start</span>).</li>
          <li>Para obtener el <strong>Chat ID</strong>, reenvía un mensaje del grupo a <span className="font-mono text-foreground">@userinfobot</span> o <span className="font-mono text-foreground">@RawDataBot</span> (los grupos empiezan con <span className="font-mono">-100...</span>).</li>
        </ol>
      </details>

      {/* Botón probar envío */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/50 bg-secondary/10 p-4">
        <div>
          <p className="text-sm font-medium text-foreground">Probar envío</p>
          <p className="text-xs text-muted-foreground">Envía un mensaje de verificación inmediata al Chat ID configurado.</p>
        </div>
        <button
          type="button"
          onClick={() => testMutation.mutate()}
          disabled={testMutation.isPending || (!botToken.trim() && !data.tg_bot_token_set) || !chatId.trim()}
          className="btn-secondary text-xs px-3.5 py-2"
        >
          {testMutation.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
          {testMutation.isPending ? 'Enviando...' : 'Enviar mensaje de prueba'}
        </button>
      </div>

      {testResult && (
        <div
          className={`rounded-lg p-3.5 flex items-start gap-3 text-xs ${
            testResult.success
              ? 'bg-emerald-500/10 border border-emerald-500/30 text-emerald-300'
              : 'bg-destructive/10 border border-destructive/30 text-destructive'
          }`}
        >
          {testResult.success ? (
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-400" />
          ) : (
            <XCircle className="w-4 h-4 shrink-0 mt-0.5 text-destructive" />
          )}
          <div className="space-y-0.5">
            <p className="font-semibold">{testResult.message}</p>
            {testResult.error && <p className="text-muted-foreground">{testResult.error}</p>}
          </div>
        </div>
      )}

      <div className="flex justify-end pt-3 border-t border-border/50">
        <button
          type="submit"
          disabled={saveMutation.isPending}
          className={saveButtonClass(isDirty, saveMutation.isPending)}
        >
          {saveMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
          {saveMutation.isPending ? 'Guardando...' : 'Guardar'}
        </button>
      </div>
    </form>
  )
}

// ── Correo (SMTP) ────────────────────────────────────────────────────────────
function NotificationSettingsForm({
  data, onSaved, setStatusMessage,
}: { data: SmtpSettingsRead; onSaved: () => void; setStatusMessage: StatusSetter }) {
  const { formRef, isDirty, snapshot, checkDirty } = useFormDirty()
  useEffect(() => { snapshot() }, [snapshot])

  const mutation = useMutation({
    mutationFn: updateNotifications,
    onSuccess: () => {
      onSaved()
      snapshot()
      setStatusMessage({ type: 'success', text: 'Configuración de notificaciones guardada.' })
    },
    onError: (err: unknown) => {
      const msg = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail
      setStatusMessage({ type: 'error', text: msg || 'Error al guardar las notificaciones.' })
    },
  })

  return (
    <div className="glass-card p-6 space-y-6">
      <div>
        <h3 className="text-lg font-semibold text-foreground flex items-center gap-2">
          <Bell className="w-5 h-5 text-brand-400" />
          Correo electrónico (SMTP)
        </h3>
        <p className="text-muted-foreground text-xs mt-1">
          Servidor SMTP para los correos automáticos. Las alertas por correo se activan abajo, en
          "Alertas por correo".
        </p>
      </div>

      <form
        ref={formRef}
        onSubmit={(e) => {
          e.preventDefault()
          const target = e.currentTarget as HTMLFormElement & {
            smtpHost: HTMLInputElement
            smtpPort: HTMLInputElement
            smtpUser: HTMLInputElement
            smtpPassword: HTMLInputElement
            smtpFromEmail: HTMLInputElement
            smtpFromName: HTMLInputElement
            smtpUseTls: HTMLInputElement
          }
          mutation.mutate({
            smtp_host: target.smtpHost.value || null,
            smtp_port: target.smtpPort.value ? parseInt(target.smtpPort.value, 10) : null,
            smtp_user: target.smtpUser.value || null,
            smtp_password: target.smtpPassword.value || undefined,
            smtp_from_email: target.smtpFromEmail.value || null,
            smtp_from_name: target.smtpFromName.value || null,
            smtp_use_tls: target.smtpUseTls.checked,
          })
        }}
        onChange={checkDirty}
        className="space-y-6"
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider block">Servidor SMTP</label>
            <input name="smtpHost" type="text" defaultValue={data.smtp_host ?? ''} className="input-field" placeholder="smtp.gmail.com" />
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider block">Puerto</label>
            <input name="smtpPort" type="number" min={1} max={65535} defaultValue={data.smtp_port ?? 587} className="input-field font-mono" />
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider block">Usuario</label>
            <input name="smtpUser" type="text" defaultValue={data.smtp_user ?? ''} className="input-field" />
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider block">
              Contraseña {data.smtp_password_set && <span className="text-emerald-400 normal-case">(configurada)</span>}
            </label>
            <input name="smtpPassword" type="password" className="input-field" placeholder={data.smtp_password_set ? '••••••••' : ''} />
            <span className="text-[10px] text-muted-foreground block">Deje en blanco para mantener la contraseña actual.</span>
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider block">Correo remitente</label>
            <input name="smtpFromEmail" type="email" defaultValue={data.smtp_from_email ?? ''} className="input-field" />
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider block">Nombre remitente</label>
            <input name="smtpFromName" type="text" defaultValue={data.smtp_from_name ?? ''} className="input-field" />
          </div>
        </div>

        <hr className="border-border/50" />

        <div className="space-y-4">
          <div className="flex items-center gap-4">
            <label className="relative inline-flex items-center cursor-pointer select-none flex-shrink-0">
              <input name="smtpUseTls" type="checkbox" defaultChecked={data.smtp_use_tls} className="sr-only peer" />
              <div className="w-11 h-6 bg-secondary peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-muted-foreground after:border-border after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-brand-500 peer-checked:after:bg-white peer-checked:after:border-brand-500"></div>
            </label>
            <div>
              <span className="text-sm font-medium text-foreground block">Usar TLS</span>
              <span className="text-xs text-muted-foreground">Habilita conexión segura al servidor SMTP.</span>
            </div>
          </div>
        </div>

        <div className="flex justify-end pt-4 border-t border-border/50">
          <button type="submit" disabled={mutation.isPending} className={saveButtonClass(isDirty, mutation.isPending)}>
            {mutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            {mutation.isPending ? 'Guardando...' : 'Guardar'}
          </button>
        </div>
      </form>
    </div>
  )
}

export function Notifications({ isAdmin, setStatusMessage }: { isAdmin: boolean; setStatusMessage: StatusSetter }) {
  const queryClient = useQueryClient()
  const [subTab, setSubTab] = useState<SubTab>('matrix')

  const { data: sysSettings, isLoading: loadingSys } = useQuery({
    queryKey: ['system-settings'],
    queryFn: getSystemSettings,
    enabled: isAdmin,
  })

  const { data: tgSettings, isLoading: loadingTg } = useQuery({
    queryKey: ['telegram-settings'],
    queryFn: getTelegramSettings,
    enabled: isAdmin,
  })

  return (
    <div className="space-y-4">
      <SettingsSubTabs<SubTab> tabs={SUB_TABS} active={subTab} onChange={setSubTab} />

      {subTab === 'matrix' && (
        <NotificationMatrixPanel
          onJumpToChannel={(ch) => setSubTab(ch)}
          onOpenAdvancedRules={() => setSubTab('rules')}
          setStatusMessage={setStatusMessage}
        />
      )}

      {subTab === 'telegram' && (
        loadingTg || !tgSettings ? (
          <div className="glass-card p-10 flex items-center justify-center gap-2 text-muted-foreground text-sm">
            <Loader2 className="w-4 h-4 animate-spin" /> Cargando configuración de Telegram...
          </div>
        ) : (
          <TelegramSettingsForm
            key={JSON.stringify(tgSettings)}
            data={tgSettings}
            onSaved={() => {
              queryClient.invalidateQueries({ queryKey: ['telegram-settings'] })
              queryClient.invalidateQueries({ queryKey: ['alert-channels'] })
              queryClient.invalidateQueries({ queryKey: ['notification-preferences'] })
            }}
            setStatusMessage={setStatusMessage}
          />
        )
      )}

      {subTab === 'smtp' && (
        loadingSys || !sysSettings ? (
          <div className="glass-card p-10 flex items-center justify-center gap-2 text-muted-foreground text-sm">
            <Loader2 className="w-4 h-4 animate-spin" /> Cargando configuración SMTP...
          </div>
        ) : (
          <>
            <NotificationSettingsForm
              data={sysSettings.notifications}
              onSaved={() => {
                queryClient.invalidateQueries({ queryKey: ['system-settings'] })
                queryClient.invalidateQueries({ queryKey: ['alert-channels'] })
                queryClient.invalidateQueries({ queryKey: ['notification-preferences'] })
              }}
              setStatusMessage={setStatusMessage}
            />
            <EmailAlertsSection isAdmin={isAdmin} setStatusMessage={setStatusMessage} />
          </>
        )
      )}

      {subTab === 'webhook' && <WebhookSection isAdmin={isAdmin} setStatusMessage={setStatusMessage} />}
      {subTab === 'digest' && <DigestSection isAdmin={isAdmin} setStatusMessage={setStatusMessage} />}
      {subTab === 'rules' && <AlertRulesPanel isAdmin={isAdmin} />}
    </div>
  )
}
