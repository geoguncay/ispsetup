/**
 * Alerta de consulta SNMP y pestañas del perfil.
 */
import { AlertTriangle } from 'lucide-react'
import type { ApTab, ApTabItem } from '../apProfileTypes'
interface ApProfileTabsSectionProps {
  pollError: string | null
  effectiveTab: ApTab
  setActiveTab: (tab: ApTab) => void
  tabs: ApTabItem[]
}

export function ApProfileTabsSection({ pollError, effectiveTab, setActiveTab, tabs }: ApProfileTabsSectionProps) {
  return (
    <>
      {pollError && (
        <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-xs text-destructive flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          {pollError}
        </div>
      )}

      {/* ── Tabs ── */}
      <div className="grid grid-cols-2 md:grid-cols-4 border-b border-border" role="tablist" aria-label="Secciones del AP">
        {tabs.map((tab) => {
          const Icon = tab.icon
          const isActive = effectiveTab === tab.id
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => setActiveTab(tab.id)}
              className={`flex shrink-0 items-center justify-center sm:justify-start gap-2 border-b-2 px-3 py-3 text-sm font-semibold transition-all cursor-pointer ${isActive
                ? 'border-brand-500 text-brand-400'
                : 'border-transparent text-muted-foreground hover:text-foreground'
                }`}
            >
              <Icon className="w-4 h-4" />
              <span>{tab.label}</span>
              {tab.badge != null && (
                <span className="ml-1 rounded-full bg-brand-500/20 text-brand-300 px-1.5 py-0.5 text-[10px] font-bold">
                  {tab.badge}
                </span>
              )}
            </button>
          )
        })}
      </div>
    </>
  )
}
