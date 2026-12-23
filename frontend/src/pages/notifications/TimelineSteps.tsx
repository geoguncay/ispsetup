import { useTimeFormat } from '@/hooks/useDateFormat';
import { cn } from '@/lib/utils';
import type { AlertEvent } from '@/services/alerts';
import {
	formatClock,
	stepDotClass,
	timelinePath,
} from './notificationFormat';

/** Chips de la cronología de una alerta (hora · estado → hora · estado). Se usa en la tabla y en la campana. */
export function TimelineSteps({
	event,
	maxSteps = 4,
	className,
}: {
	event: AlertEvent;
	maxSteps?: number;
	className?: string;
}) {
	const timeFormat = useTimeFormat();
	const path = timelinePath(event);
	if (!path) return null;
	const steps = (event.timeline ?? []).slice(0, maxSteps);

	return (
		<div className={className} aria-label={`Cronología: ${path}`}>
			{steps.map((step, index) => (
				<span
					key={`${step.at}-${index}`}
					className='inline-flex items-center gap-1 text-[10px] rounded-md border border-border/50 bg-background/30 px-1.5 py-0.5'
				>
					<span
						className={cn('w-1.5 h-1.5 rounded-full', stepDotClass(step.severity))}
					/>
					<span className='font-mono text-muted-foreground'>
						{formatClock(step.at, timeFormat === '12H')}
					</span>
					<span className='text-foreground/80'>{step.label}</span>
					{index < steps.length - 1 && (
						<span className='text-muted-foreground'>→</span>
					)}
				</span>
			))}
		</div>
	);
}
