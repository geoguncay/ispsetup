import { useState } from 'react';
import { ChevronDown, MessageSquare } from 'lucide-react';
import type { AlertEvent } from '@/services/alerts';
import { cn } from '@/lib/utils';
import { useTimeFormat } from '@/hooks/useDateFormat';
import { AlertEventDetailPanel } from '@/pages/alerts/AlertEventDetail';
import {
	EntityName,
	REVIEW_TONE,
	alertTypeLabel,
	currentState,
	formatClock,
	formatDuration,
	reviewText,
	stepDotClass,
} from './notificationFormat';

const MAX_STEPS = 3;

/** Tarjetas para móvil (menor a md). */
export function EventsMobileList({
	items,
	isFetching,
	visitUnread,
}: {
	items: AlertEvent[];
	isFetching: boolean;
	visitUnread: Set<string>;
}) {
	const [expanded, setExpanded] = useState<string | null>(null);
	return (
		<div
			className={cn(
				'md:hidden divide-y divide-border/40',
				isFetching && 'opacity-70',
			)}
		>
			{items.map((e) => (
				<EventCard
					key={e.id}
					event={e}
					unread={visitUnread.has(e.id)}
					open={expanded === e.id}
					onToggle={() => setExpanded(expanded === e.id ? null : e.id)}
				/>
			))}
		</div>
	);
}

function EventCard({
	event: e,
	unread,
	open,
	onToggle,
}: {
	event: AlertEvent;
	unread: boolean;
	open: boolean;
	onToggle: () => void;
}) {
	const timeFormat = useTimeFormat();
	const hour12 = timeFormat === '12H';
	const status = currentState(e);
	const steps = (e.timeline ?? []).slice(0, MAX_STEPS);
	const totalSteps = e.timeline?.length ?? 0;

	return (
		<article className={cn('p-4', unread && 'bg-brand-500/5')}>
			<div
				role='button'
				tabIndex={0}
				className='w-full text-left cursor-pointer'
				aria-expanded={open}
				onClick={onToggle}
				onKeyDown={(ev) => {
					if (ev.key === 'Enter' || ev.key === ' ') {
						ev.preventDefault();
						onToggle();
					}
				}}
			>
				<div className='flex items-start justify-between gap-3'>
					<div className='min-w-0'>
						<span
							className={cn(
								'inline-flex items-center gap-1.5 px-2 py-1 rounded-md text-[11px] font-semibold',
								status.className,
							)}
						>
							{!e.resolved_at && (
								<span className='w-1.5 h-1.5 rounded-full bg-current' />
							)}
							{status.label}
						</span>
						<h3 className='mt-2 text-sm font-semibold text-foreground'>
							{e.title}
						</h3>
						<EntityName event={e} />
					</div>
					<ChevronDown
						className={cn(
							'mt-1 w-4 h-4 shrink-0 text-muted-foreground transition-transform',
							open && 'rotate-180',
						)}
					/>
				</div>
				<div className='mt-3 flex items-center justify-between gap-2 text-xs'>
					<span
						className={cn(
							'font-medium',
							e.resolved_at ? 'text-emerald-400' : 'text-red-300',
						)}
					>
						{e.resolved_at
							? `Recuperada · ${formatDuration(e.started_at, e.resolved_at)}`
							: `${formatDuration(e.started_at, null)} en curso`}
					</span>
					<span className='text-muted-foreground'>{alertTypeLabel(e)}</span>
				</div>
				{steps.length > 0 && (
					<ol className='mt-3 space-y-1 border-l border-border/60 pl-3'>
						{steps.map((step, index) => (
							<li
								key={`${step.at}-${index}`}
								className='text-[11px] text-muted-foreground'
							>
								<span className='font-mono'>
									{formatClock(step.at, hour12)}
								</span>
								<span className='mx-1.5'>·</span>
								<span className='text-foreground/80'>{step.label}</span>
							</li>
						))}
						{totalSteps > MAX_STEPS && (
							<li className='text-[10px] text-muted-foreground'>
								+{totalSteps - MAX_STEPS} cambios más
							</li>
						)}
					</ol>
				)}
				<div className='mt-3 flex items-center justify-between gap-2 text-[11px]'>
					<span className={REVIEW_TONE[e.review_status]}>{reviewText(e)}</span>
					{e.notes_count > 0 && (
						<span className='inline-flex items-center gap-1 text-muted-foreground'>
							<MessageSquare className='w-3 h-3' />
							{e.notes_count}
						</span>
					)}
				</div>
			</div>
			{open && (
				<div className='mt-3 rounded-lg border border-border/50 overflow-hidden'>
					<AlertEventDetailPanel eventId={e.id} />
				</div>
			)}
		</article>
	);
}
