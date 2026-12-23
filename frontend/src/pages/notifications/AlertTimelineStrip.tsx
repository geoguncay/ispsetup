import { useQuery } from '@tanstack/react-query';
import { getAlertTimeline } from '@/services/alerts';
import { cn, formatDateTime } from '@/lib/utils';
import { useDateFormat, useTimeFormat } from '@/hooks/useDateFormat';
import { formatClock } from './notificationFormat';

const TIMELINE_HOURS = 24;
const TIMELINE_BUCKETS = 288; // intervalos de 5 min en 24 h
const TICK_EVERY_HOURS = 4;
const TICK_COUNT = TIMELINE_HOURS / TICK_EVERY_HOURS;

const BUCKET_COLOR = {
	critical: 'bg-red-500',
	warning: 'bg-amber-400',
	info: 'bg-sky-400',
} as const;

/** Intervalo elegido con un clic en la línea de tiempo (ISO). */
export type TimeRange = { from: string; to: string };

type Bucket = {
	start: string;
	end: string;
	total: number;
	critical: number;
	warning: number;
	info: number;
};

function dominantSeverity(b: Bucket): keyof typeof BUCKET_COLOR | null {
	if (b.critical) return 'critical';
	if (b.warning) return 'warning';
	if (b.info) return 'info';
	return null;
}

/**
 * Línea de tiempo de eventos de las últimas 24 h: cada barra es un intervalo, con su conteo al pasar el cursor.
 * Un clic en una barra con eventos filtra la lista a ese intervalo; otro clic en la misma lo quita.
 */
export function AlertTimelineStrip({
	selected,
	onSelect,
}: {
	selected: TimeRange | null;
	onSelect: (range: TimeRange | null) => void;
}) {
	const dateFormat = useDateFormat();
	const timeFormat = useTimeFormat();
	const hour12 = timeFormat === '12H';
	const { data } = useQuery({
		queryKey: ['alert-timeline', TIMELINE_HOURS, TIMELINE_BUCKETS],
		queryFn: () => getAlertTimeline(TIMELINE_HOURS, TIMELINE_BUCKETS),
		refetchInterval: 30_000,
	});
	const buckets = data?.buckets ?? [];
	const peak = Math.max(1, ...buckets.map((b) => b.total));
	const periodTotal = buckets.reduce((sum, b) => sum + b.total, 0);

	const toggle = (b: Bucket) => {
		if (b.total === 0) return;
		const same = selected?.from === b.start;
		onSelect(same ? null : { from: b.start, to: b.end });
	};

	return (
		<div className='flex gap-4 px-4 pt-4 pb-3 border-b border-border/50'>
			<div className='flex-1 flex flex-col gap-1'>
				<div className='flex items-center justify-between mb-2 text-xs text-muted-foreground'>
					<span>
						{' '}
						<span className='font-bold text-foreground'> {periodTotal} </span>
						Eventos de las últimas {TIMELINE_HOURS} h
					</span>
				</div>
				<div className='relative flex items-end gap-px h-16'>
					{buckets.map((b) => {
						const dominant = dominantSeverity(b);
						const isSelected = selected?.from === b.start;
						const clickable = b.total > 0;
						return (
							<div
								key={b.start}
								role={clickable ? 'button' : undefined}
								tabIndex={clickable ? 0 : undefined}
								aria-pressed={clickable ? isSelected : undefined}
								aria-label={
									clickable
										? `${formatClock(b.start, hour12)} – ${formatClock(b.end, hour12)}: ${b.total} eventos`
										: undefined
								}
								onClick={() => toggle(b)}
								onKeyDown={(ev) => {
									if (clickable && (ev.key === 'Enter' || ev.key === ' ')) {
										ev.preventDefault();
										toggle(b);
									}
								}}
								className={cn(
									'group relative flex-1 h-full flex items-end rounded-sm',
									clickable && 'cursor-pointer',
									isSelected && 'bg-rose-50 ring-1 ring-rose-400',
								)}
							>
								{dominant ? (
									<div
										className={cn('w-full rounded-sm', BUCKET_COLOR[dominant])}
										style={{
											height: `${Math.max(12, (b.total / peak) * 100)}%`,
										}}
									/>
								) : (
									<div className='w-full h-px bg-border' />
								)}
								<div className='pointer-events-none absolute bottom-full left-1/2 z-10 mb-2 hidden -translate-x-1/2 whitespace-nowrap glass-card px-2.5 py-1.5 text-[11px] shadow-xl group-hover:block'>
									<p className='font-mono text-muted-foreground'>
										{formatDateTime(b.start, dateFormat, timeFormat)} –{' '}
										{formatClock(b.end, hour12)}
									</p>
									<p className='font-semibold text-foreground'>
										{b.total} {b.total === 1 ? 'evento' : 'eventos'}
									</p>
									{b.total > 0 && (
										<p className='text-muted-foreground'>
											{b.critical} críticos · {b.warning} avisos · {b.info} info
										</p>
									)}
								</div>
							</div>
						);
					})}
				</div>
				<div className='relative mt-1 h-4 text-[10px] font-mono text-muted-foreground'>
					{buckets.length > 0 &&
						Array.from({ length: TICK_COUNT + 1 }, (_, k) => {
							const isEnd = k === TICK_COUNT;
							const index = k * (buckets.length / TICK_COUNT);
							const label = isEnd
								? 'Ahora'
								: formatClock(
										buckets[Math.min(index, buckets.length - 1)].start,
										hour12,
									);
							const align =
								k === 0 ? '' : isEnd ? '-translate-x-full' : '-translate-x-1/2';
							return (
								<span
									key={k}
									className={cn('absolute top-0 whitespace-nowrap', align)}
									style={{ left: `${(k / TICK_COUNT) * 100}%` }}
								>
									{label}
								</span>
							);
						})}
				</div>
			</div>

			{/* <div className='glass-card px-4 py-3 w-[120px]'>
			<p className='text-[11px] uppercase tracking-wider text-muted-foreground'>
				en el periodo
			</p>
			<p className={cn('text-2xl font-bold')}> {periodTotal}</p>
		</div> */}
		</div>
	);
}
