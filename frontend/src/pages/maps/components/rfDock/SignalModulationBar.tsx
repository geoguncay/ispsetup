/**
 * Barra de intensidad de señal (dBm) del panel de perfil RF.
 */
export function SignalModulationBar({ dbm }: { dbm: number }) {
  const pct = Math.max(4, Math.min(100, ((dbm + 90) / 45) * 100))
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-[11px]">
        <span className="text-slate-400">Expected Signal</span>
        <span className="font-mono font-bold text-white">{Math.round(dbm)} dBm</span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
        <div
          className="h-full rounded-full transition-all duration-300"
          style={{
            width: `${pct}%`,
            background: 'linear-gradient(90deg, #1d4ed8 0%, #3b82f6 55%, #38bdf8 100%)',
          }}
        />
      </div>
      <div className="flex justify-between text-[9px] font-mono text-slate-500">
        <span>1X</span>
        <span>2X</span>
        <span>4X</span>
        <span>6X</span>
      </div>
    </div>
  )
}
