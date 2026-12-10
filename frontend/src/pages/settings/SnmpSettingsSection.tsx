/**
 * SnmpSettingsSection — tarjeta "Monitoreo SNMP de equipos" en Ajustes → Integraciones.
 * Community, intervalo y parámetros con los que el worker `cpe_snmp` lee las antenas/CPE
 * marcadas con "Monitorear por SNMP", más una prueba contra un equipo para validar su activación.
 */
import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Antenna, Save, Loader2, Search, CheckCircle2, XCircle } from 'lucide-react'
import {
  getSystemSettings, updateSnmp, testSnmpDevice, type SnmpReading, type SnmpSettingsRead,
} from '@/services/systemSettings'
import { saveButtonClass } from '@/lib/utils'
import { useFormDirty } from '@/hooks/useFormDirty'
import { dbm, formatUptime, mbps, pct, VENDOR_LABELS } from '@/pages/clients/snmpFormat'

type StatusSetter = (msg: { type: 'success' | 'error'; text: string } | null) => void

const errorDetail = (err: unknown) =>
  (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail

function SettingsForm({
  data, onSaved, setStatusMessage,
}: { data: SnmpSettingsRead; onSaved: () => void; setStatusMessage: StatusSetter }) {
  const { formRef, isDirty, snapshot, checkDirty } = useFormDirty()
  useEffect(() => { snapshot() }, [snapshot])

  const mutation = useMutation({
    mutationFn: updateSnmp,
    onSuccess: () => {
      onSaved()
      snapshot()
      setStatusMessage({ type: 'success', text: 'Ajustes de SNMP guardados.' })
    },
    onError: (err: unknown) => {
      setStatusMessage({ type: 'error', text: errorDetail(err) || 'Error al guardar los ajustes de SNMP.' })
    },
  })

  return (
    <form
      ref={formRef}
      onSubmit={(e) => {
        e.preventDefault()
        const f = e.currentTarget.elements as unknown as Record<string, HTMLInputElement>
        const community = f.snmpCommunity.value.trim()
        mutation.mutate({
          snmp_enabled: f.snmpEnabled.checked,
          ...(community ? { snmp_community: community } : {}),
          snmp_port: Number(f.snmpPort.value) || 161,
          snmp_timeout_seconds: Number(f.snmpTimeout.value) || 2,
          snmp_interval_minutes: Number(f.snmpInterval.value) || 5,
        })
      }}
      onChange={checkDirty}
      className="space-y-5"
    >
      <label className="flex items-center gap-2 text-sm text-foreground cursor-pointer select-none">
        <input name="snmpEnabled" type="checkbox" defaultChecked={data.snmp_enabled} />
        Activar el monitoreo SNMP de los equipos de clientes
      </label>

      <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
        <div className="space-y-1.5 sm:col-span-1">
          <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider block">Community</label>
          <input
            name="snmpCommunity" type="password" maxLength={64} autoComplete="off"
            className="input-field font-mono"
            placeholder={data.snmp_community_set ? '•••••••• (guardada)' : 'solo lectura'}
          />
        </div>
        <div className="space-y-1.5">
          <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider block">Puerto</label>
          <input name="snmpPort" type="number" min={1} max={65535} defaultValue={data.snmp_port} className="input-field font-mono" />
        </div>
        <div className="space-y-1.5">
          <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider block">Tiempo de espera (s)</label>
          <input name="snmpTimeout" type="number" min={1} max={10} defaultValue={data.snmp_timeout_seconds} className="input-field font-mono" />
        </div>
        <div className="space-y-1.5">
          <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider block">Intervalo (min)</label>
          <input
            name="snmpInterval" type="number" min={1} max={60} defaultValue={data.snmp_interval_minutes}
            className="input-field font-mono"
            title="Cada cuántos minutos se leen los equipos (1 a 60). Menos minutos: gráficas más detalladas y más consultas."
          />
        </div>
      </div>
      <p className="text-[11px] text-muted-foreground">
        En cada antena/CPE: activar SNMP (v2c o v1, se detecta solo) con esta community de <strong>solo lectura</strong> y permitir el acceso
        desde la IP de este servidor. Luego, en el equipo del cliente, marcar "Monitorear por SNMP".
        Se leen cada {data.snmp_interval_minutes} min señal, ruido, CCQ, tasas y uptime (Ubiquiti airOS y MikroTik; otros solo uptime).
      </p>

      <div className="flex justify-end pt-4 border-t border-border/50">
        <button type="submit" disabled={mutation.isPending} className={saveButtonClass(isDirty, mutation.isPending)}>
          {mutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
          {mutation.isPending ? 'Guardando...' : 'Guardar'}
        </button>
      </div>
    </form>
  )
}

function ReadingSummary({ r }: { r: SnmpReading }) {
  if (!r.reachable) {
    return (
      <p className="flex items-center gap-2 text-xs text-rose-400">
        <XCircle className="w-4 h-4 shrink-0" /> {r.error ?? 'Sin respuesta'}
      </p>
    )
  }
  const rows: [string, string][] = [
    ['Equipo', [r.sys_name, r.vendor ? VENDOR_LABELS[r.vendor] : null].filter(Boolean).join(' · ') || '—'],
    ['Señal / ruido', `${dbm(r.signal_dbm)} / ${dbm(r.noise_dbm)}`],
    ['CCQ', pct(r.ccq)],
    ['Tasas TX / RX', `${mbps(r.tx_rate_mbps)} / ${mbps(r.rx_rate_mbps)}`],
    ['SSID / AP', [r.ssid, r.ap_mac].filter(Boolean).join(' · ') || '—'],
    ['Uptime', formatUptime(r.uptime_seconds)],
  ]
  return (
    <div className="space-y-2">
      <p className="flex items-center gap-2 text-xs text-emerald-400">
        <CheckCircle2 className="w-4 h-4 shrink-0" /> El equipo responde por SNMP{r.snmp_version ? ` ${r.snmp_version}` : ''}
      </p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted-foreground">{k}</dt>
            <dd className="font-mono text-foreground">{v}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

function TestDevice({ communitySet }: { communitySet: boolean }) {
  const [ip, setIp] = useState('')
  const mutation = useMutation({ mutationFn: testSnmpDevice })

  return (
    <div className="space-y-3 pt-4 border-t border-border/50">
      <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Probar un equipo</p>
      <div className="flex gap-2">
        <input
          value={ip} onChange={(e) => setIp(e.target.value)}
          className="input-field font-mono flex-1" placeholder="192.168.20.18"
        />
        <button
          type="button"
          disabled={!ip.trim() || !communitySet || mutation.isPending}
          onClick={() => mutation.mutate({ ip: ip.trim() })}
          className="btn-secondary inline-flex items-center gap-2 disabled:opacity-50"
          title={communitySet ? undefined : 'Guarda primero una community'}
        >
          {mutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
          Probar
        </button>
      </div>
      {mutation.isError && <p className="text-xs text-rose-400">{errorDetail(mutation.error) || 'No se pudo probar el equipo.'}</p>}
      {mutation.data && <ReadingSummary r={mutation.data} />}
    </div>
  )
}

export function SnmpSettingsSection({ setStatusMessage }: { setStatusMessage: StatusSetter }) {
  const queryClient = useQueryClient()
  const { data, isLoading } = useQuery({ queryKey: ['system-settings'], queryFn: getSystemSettings })
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['system-settings'] })

  return (
    <div className="glass-card p-6 space-y-6">
      <div>
        <h3 className="text-lg font-semibold text-foreground flex items-center gap-2">
          <Antenna className="w-5 h-5 text-brand-400" />
          Monitoreo SNMP de equipos
        </h3>
        <p className="text-muted-foreground text-xs mt-1">
          Señal, CCQ y tasas de las antenas/CPE de los clientes, leídas directamente del equipo.
        </p>
      </div>

      {isLoading || !data?.snmp ? (
        <div className="flex items-center justify-center py-8">
          <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
        </div>
      ) : (
        <>
          <SettingsForm data={data.snmp} onSaved={invalidate} setStatusMessage={setStatusMessage} />
          <TestDevice communitySet={data.snmp.snmp_community_set} />
        </>
      )}
    </div>
  )
}
