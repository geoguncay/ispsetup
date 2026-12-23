import { useQuery } from '@tanstack/react-query';
import { getAlertTimeline } from '@/services/alerts';
import {
	TimelineBars,
	type TimeRange,
	type TimelineBar,
} from '@/components/TimelineBars';

export type { TimeRange } from '@/components/TimelineBars';

const TIMELINE_HOURS = 24;
const TIMELINE_BUCKETS = 288; // intervalos de 5 min en 24 h
const TICKS = 6; // una etiqueta cada 4 h

const BUCKET_COLOR = {
	critical: 'bg-red-500',
	warning: 'bg-amber-400',
	info: 'bg-sky-400',
} as const;

type Severity = keyof typeof BUCKET_COLOR;

function dominantSeverity(b: {
	critical: number;
	warning: number;
	info: number;
}): Severity | null {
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
	const { data } = useQuery({
		queryKey: ['alert-timeline', TIMELINE_HOURS, TIMELINE_BUCKETS],
		queryFn: () => getAlertTimeline(TIMELINE_HOURS, TIMELINE_BUCKETS),
		refetchInterval: 30_000,
	});
	const buckets = data?.buckets ?? [];
	const periodTotal = buckets.reduce((sum, b) => sum + b.total, 0);

	const bars: TimelineBar[] = buckets.map((b) => {
		const severity = dominantSeverity(b);
		return {
			start: b.start,
			end: b.end,
			total: b.total,
			color: severity ? BUCKET_COLOR[severity] : null,
			details:
				b.total > 0 ? (
					<p className='text-muted-foreground'>
						{b.critical} críticos · {b.warning} avisos · {b.info} info
					</p>
				) : null,
		};
	});

	return (
		<div className='flex gap-4 px-4 pt-4 pb-3 border-b border-border/50'>
			<div className='flex-1 flex flex-col gap-1'>
				<div className='flex items-center justify-between mb-2 text-xs text-muted-foreground'>
					<span>Eventos de las últimas {TIMELINE_HOURS} h</span>
					<span className='font-mono'>{periodTotal} en el periodo</span>
				</div>
				<TimelineBars
					bars={bars}
					ticks={TICKS}
					selected={selected}
					onSelect={onSelect}
				/>
			</div>
		</div>
	);
}
