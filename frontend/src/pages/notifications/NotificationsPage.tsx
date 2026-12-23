/**
 * NotificationsPage (ruta /notificaciones) — centro de notificaciones, al que se entra desde la campana.
 *
 * - Resumen y línea de tiempo de las últimas 24 h, y la lista de eventos de `/alerts/events`
 *   (conectividad de routers y balanceadores, APs, salud de equipos, respaldos y reglas de tráfico).
 *   Cada fila se expande para ver la línea de tiempo de estados y el seguimiento técnico.
 *   Las alertas se cierran solas al normalizarse; la revisión es aparte.
 * - Canales, reglas y preferencias se configuran en Ajustes ▸ Notificaciones.
 */
import { Link } from 'react-router-dom';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Bell, BellRing, SlidersHorizontal } from 'lucide-react';
import { getAlertSummary } from '@/services/alerts';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/stores/authStore';
import { AlertTimelineStrip, type TimeRange } from './AlertTimelineStrip';
import { AlertEventsPanel } from './AlertEventsPanel';

const SUMMARY_CHIPS = [
	{ label: 'Activas', key: 'active', tone: 'text-foreground' },
	{ label: 'Fuera de línea', key: 'offline', tone: 'text-red-400' },
	{ label: 'Degradadas', key: 'degraded', tone: 'text-amber-400' },
	{ label: 'Críticas', key: 'critical', tone: 'text-red-400' },
	{ label: 'Advertencias', key: 'warning', tone: 'text-amber-400' },
	{ label: 'Por revisar', key: 'pending_review', tone: 'text-sky-400' },
] as const;

export function NotificationsPage() {
	// Intervalo elegido en la línea de tiempo: filtra la lista de eventos.
	const [range, setRange] = useState<TimeRange | null>(null);
	const isAdmin = useAuthStore((s) => s.user?.role === 'admin');
	const { data: summary } = useQuery({
		queryKey: ['alert-summary'],
		queryFn: getAlertSummary,
		refetchInterval: 30_000,
	});

	return (
		<div className='space-y-6'>
			<div className='flex flex-col lg:flex-row lg:items-end lg:justify-between gap-4'>
				<h1 className='sm:text-2xl font-bold text-foreground flex items-center gap-2'>
					{summary?.active ? (
						<BellRing className='w-6 h-6 text-amber-400' />
					) : (
						<Bell className='w-6 h-6 text-brand-400' />
					)}
					Notificaciones
				</h1>
				{isAdmin && (
					<div className='flex flex-wrap items-center gap-3'>
						<Link
							to='/settings?tab=notifications_alerts'
							className='btn-secondary text-xs py-2 px-3 shrink-0'
						>
							<SlidersHorizontal className='w-3.5 h-3.5' />
							Configurar notificaciones
						</Link>
					</div>
				)}
			</div>

			<div className='grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-2'>
				{SUMMARY_CHIPS.map((chip) => (
					<SummaryChip
						key={chip.key}
						label={chip.label}
						value={summary?.[chip.key] ?? 0}
						tone={chip.tone}
					/>
				))}
			</div>

			<AlertTimelineStrip selected={range} onSelect={setRange} />
			<AlertEventsPanel range={range} onClearRange={() => setRange(null)} />
		</div>
	);
}

function SummaryChip({
	label,
	value,
	tone,
}: {
	label: string;
	value: number;
	tone: string;
}) {
	return (
		<div className='glass-card px-4 py-3 min-w-[120px]'>
			<p className='text-[11px] uppercase tracking-wider text-muted-foreground'>
				{label}
			</p>
			<p className={cn('text-2xl font-bold', tone)}>{value}</p>
		</div>
	);
}
