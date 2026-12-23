import { Fragment, useState } from 'react';
import { ChevronDown, Hand, MessageSquare, Send } from 'lucide-react';
import type { AlertEvent } from '@/services/alerts';
import { cn, formatDateTime } from '@/lib/utils';
import { useDateFormat, useTimeFormat } from '@/hooks/useDateFormat';
import { AlertEventDetailPanel } from '@/pages/alerts/AlertEventDetail';
import {
	EntityName,
	REVIEW_TONE,
	alertTypeLabel,
	currentState,
	detailText,
	formatDuration,
	reviewText,
} from './notificationFormat';
import { TimelineSteps } from './TimelineSteps';

const COLUMNS = [
	'Dispositivo',
	'Estado actual',
	'Detalle',
	'Inicio',
	'Duración',
	'Seguimiento',
];

/** Tabla de escritorio (md en adelante). */
export function EventsDesktopTable({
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
		<div className='md:block hidden'>
			<table className='w-full text-sm'>
				<thead>
					<tr className='text-left text-xs uppercase tracking-wider text-muted-foreground border-b border-border/50'>
						{COLUMNS.map((c) => (
							<th key={c} className='px-4 py-2.5 font-semibold'>
								{c}
							</th>
						))}
						<th className='px-2 py-2.5' />
					</tr>
				</thead>
				<tbody className={cn(isFetching && 'opacity-70 transition-opacity')}>
					{items.map((e) => (
						<EventRow
							key={e.id}
							event={e}
							open={expanded === e.id}
							unread={visitUnread.has(e.id)}
							onToggle={() => setExpanded(expanded === e.id ? null : e.id)}
						/>
					))}
				</tbody>
			</table>
		</div>
	);
}

function EventRow({
	event: e,
	open,
	unread,
	onToggle,
}: {
	event: AlertEvent;
	open: boolean;
	unread: boolean;
	onToggle: () => void;
}) {
	const dateFormat = useDateFormat();
	const timeFormat = useTimeFormat();
	const state = currentState(e);
	const detail = detailText(e);

	return (
		<Fragment>
			<tr
				className={cn(
					'border-b border-border/30 hover:bg-secondary/20 align-top cursor-pointer',
					open && 'bg-secondary/20',
					unread && 'bg-brand-500/5',
				)}
				onClick={onToggle}
			>
				<td className='px-4 py-3'>
					<div className='min-w-0'>
						<EntityName event={e} />
						<TimelineSteps
							event={e}
							className='mt-2 flex flex-wrap items-center gap-x-1.5 gap-y-1'
						/>
					</div>
				</td>
				<td className='px-4 py-3 text-xs whitespace-nowrap'>
					<div className='flex flex-col gap-1 items-start'>
						<span
							className={cn(
								'px-2 py-0.5 rounded-md font-medium',
								state.className,
							)}
						>
							{state.label}
						</span>
					</div>
				</td>
				<td className='px-4 py-3 text-xs text-muted-foreground whitespace-nowrap'>
					<span className='text-[10px] text-muted-foreground'>
						{alertTypeLabel(e)}
					</span>
					{detail && (
						<p className='text-xs text-muted-foreground mt-0.5 max-w-md'>
							{detail}
						</p>
					)}
				</td>
				<td className='px-4 py-3 text-xs text-muted-foreground whitespace-nowrap'>
					{formatDateTime(e.started_at, dateFormat, timeFormat)}
				</td>
				<td className='px-4 py-3 text-xs whitespace-nowrap'>
					{e.resolved_at ? (
						<span className='inline-flex flex-col'>
							<span className='text-muted-foreground'>
								{formatDateTime(e.resolved_at, dateFormat, timeFormat)}
							</span>
							<span className='inline-flex items-center gap-1 text-emerald-400 font-semibold'>
								{e.timeline?.[e.timeline.length - 1]?.label ?? 'Recuperado'}{' '}
								tras {formatDuration(e.started_at, e.resolved_at)}
							</span>
						</span>
					) : (
						<span className='inline-flex items-center gap-1.5 text-red-300 font-medium'>
							<span className='w-2 h-2 rounded-full bg-red-500 animate-pulse' />
							{formatDuration(e.started_at, null)} en curso
						</span>
					)}
				</td>
				<td className='px-4 py-3 text-xs whitespace-nowrap'>
					<div className='flex flex-col gap-1'>
						<span className={REVIEW_TONE[e.review_status]}>{reviewText(e)}</span>
						{e.acknowledged_by && e.review_status !== 'reviewed' && (
							<span className='inline-flex items-center gap-1 text-muted-foreground'>
								<Hand className='w-3 h-3' /> {e.acknowledged_by}
							</span>
						)}
						<span className='inline-flex items-center gap-2 text-muted-foreground'>
							{e.notified && (
								<span className='inline-flex items-center gap-1' title='Notificada'>
									<Send className='w-3 h-3' />
								</span>
							)}
							{e.notes_count > 0 && (
								<span className='inline-flex items-center gap-1'>
									<MessageSquare className='w-3 h-3' /> {e.notes_count}
								</span>
							)}
						</span>
					</div>
				</td>
				<td className='px-2 py-3 text-muted-foreground'>
					<ChevronDown
						className={cn('w-4 h-4 transition-transform', open && 'rotate-180')}
					/>
				</td>
			</tr>
			{open && (
				<tr className='border-b border-border/30'>
					<td colSpan={COLUMNS.length + 1} className='p-0'>
						<AlertEventDetailPanel eventId={e.id} />
					</td>
				</tr>
			)}
		</Fragment>
	);
}
