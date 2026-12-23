/**
 * Pestaña Ficha y topología: identidad de red del balanceador guardado.
 */
import { DEFAULT_API_OPTIONS } from '@/pages/devices/shared/apiOptions'
import { DraftNetworkIdentityPanel, NetworkIdentityPanel } from '@/pages/devices/shared/NetworkIdentityPanel'
import { TopologyTab } from '@/pages/devices/load-balancers/profile/tabs/TopologyTab'
import type { LbInterface } from '@/pages/devices/load-balancers/profile/types'
import type { LoadBalancerFormData } from './loadBalancerSchema'
import type { LbFormApi, LoadBalancerFormDialogProps, TestResult } from './types'
import 'leaflet/dist/leaflet.css'
interface LbTopologyTabProps {
  form: LbFormApi
  loadBalancer: LoadBalancerFormDialogProps['loadBalancer']
  interfaces: LbInterface[]
  isEdit: boolean
  handleTest: () => void
  isTesting: boolean
  testResult: TestResult | null
}

export function LbTopologyTab({ form, loadBalancer, interfaces, isEdit, handleTest, isTesting, testResult }: LbTopologyTabProps) {
  const { setValue, watch } = form
  return (
      isEdit ? (
        <div className="space-y-5 animate-fade-in">
          <NetworkIdentityPanel
            kind="load_balancer"
            device={loadBalancer!}
            isAdmin
            onIdentitySaved={({ lan_ip, access_type }) => {
              setValue('lan_ip', lan_ip ?? '')
              setValue('access_type', (access_type as LoadBalancerFormData['access_type']) ?? null)
            }}
          />
          <TopologyTab
            lb={{
              ...DEFAULT_API_OPTIONS,
              latitude: null,
              longitude: null,
              algorithm: 'pcc',
              wan_links: [],
              lan_links: [],
              network_config: null,
              last_applied_config: null,
              last_script_source: null,
              last_script_applied_at: null,
              last_script_status: null,
              alert_notifications: true,
              alert_config: null,
              ...loadBalancer!,
            }}
            interfaces={interfaces}
          />
        </div>
      ) : (
        <DraftNetworkIdentityPanel
          kind="load_balancer"
          ip={watch('ip') ?? ''}
          apiPort={Number(watch('api_port')) || 8728}
          lanIp={watch('lan_ip')}
          accessType={watch('access_type')}
          onLanIpChange={(val) => setValue('lan_ip', val)}
          onAccessTypeChange={(val) => setValue('access_type', val)}
          isTesting={isTesting}
          onRunTest={handleTest}
          testResult={testResult}
        />
      )
  )
}
