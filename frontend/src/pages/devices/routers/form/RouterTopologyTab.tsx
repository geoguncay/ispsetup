/**
 * Pestaña Ficha y topología: identidad de red del router guardado.
 */
import { DraftNetworkIdentityPanel, NetworkIdentityPanel } from '@/pages/devices/shared/NetworkIdentityPanel'
import { TopologyTab } from '@/pages/devices/routers/profile/tabs/TopologyTab'
import type { InterfaceRates } from '@/pages/devices/routers/profile/topologyTypes'
import type { RouterFormApi, RouterFormDialogProps, TestResult } from './types'
import type { RouterFormData } from './routerSchema'

interface RouterTopologyTabProps {
  form: RouterFormApi
  router: RouterFormDialogProps['router']
  isEdit: boolean
  handleTest: () => void
  isTesting: boolean
  testResult: TestResult | null
  interfaceRates: InterfaceRates
}

export function RouterTopologyTab({ form, router, isEdit, handleTest, isTesting, testResult, interfaceRates }: RouterTopologyTabProps) {
  const { setValue, watch } = form
  return (
      isEdit ? (
        <div className="space-y-5 animate-fade-in">
          <NetworkIdentityPanel
            kind="router"
            device={router!}
            isAdmin
            onIdentitySaved={({ lan_ip, access_type }) => {
              setValue('lan_ip', lan_ip ?? '')
              setValue('access_type', (access_type as RouterFormData['access_type']) ?? null)
            }}
          />
          <TopologyTab
            routerId={router!.id}
            router={router!}
            interfaceRates={interfaceRates}
            pollingPaused={false}
            isAdmin
          />
        </div>
      ) : (
        <DraftNetworkIdentityPanel
          kind="router"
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
