import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Loader2, ShieldCheck, X } from 'lucide-react';
import {
	listAlertEvents,
	markAlertFeedRead,
	type OperationalAlertState,
	type ReviewStatus,
} from '@/services/alerts';
import { EventFilters, StateFilterChips } from './EventFilters';
import { EventsDesktopTable } from './EventsDesktopTable';
import { EventsMobileList } from './EventsMobileList';
import { useTimeFormat } from '@/hooks/useDateFormat';
import { formatClock, type FeedState } from './notificationFormat';
import type { TimeRange } from './AlertTimelineStrip';

const PAGE_SIZE = 10;
const SEARCH_DEBOUNCE_MS = 300;
const REFRESH_MS = 30_000;

/** Lista de eventos con filtros, paginación y marcado de leídos. */
export function AlertEventsPanel({
	range,
	onClearRange,
}: {
	range: TimeRange | null;
	onClearRange: () => void;
}) {
	const queryClient = useQueryClient();
	const timeFormat = useTimeFormat();
	const hour12 = timeFormat === '12H';
	const [state, setState] = useState<FeedState>('all');
	const [operationalState, setOperationalState] =
		useState<OperationalAlertState>('');
	const [search, setSearch] = useState('');
	const [debounced, setDebounced] = useState('');
	const [alertType, setAlertType] = useState('');
	const [review, setReview] = useState<ReviewStatus | ''>('');
	const [page, setPage] = useState(1);

	// No leídos al entrar: se resaltan durante esta visita aunque ya estén marcados como leídos.
	const [visitUnread, setVisitUnread] = useState<Set<string>>(new Set());
	const markedRead = useRef(false);
	const markRead = useMutation({
		mutationFn: markAlertFeedRead,
		onSuccess: () =>
			queryClient.invalidateQueries({ queryKey: ['alert-feed'] }),
	});

	useEffect(() => {
		const t = setTimeout(() => {
			setDebounced(search);
			setPage(1);
		}, SEARCH_DEBOUNCE_MS);
		return () => clearTimeout(t);
	}, [search]);

	const { data, isLoading, isFetching } = useQuery({
		queryKey: [
			'alert-events',
			state,
			operationalState,
			debounced,
			alertType,
			review,
			page,
			range?.from,
			range?.to,
		],
		queryFn: () =>
			listAlertEvents({
				state,
				started_from: range?.from,
				started_to: range?.to,
				operational_state: operationalState || undefined,
				search: debounced.trim() || undefined,
				alert_type: alertType || undefined,
				review_status: review || undefined,
				page,
				page_size: PAGE_SIZE,
			}),
		refetchInterval: REFRESH_MS,
		refetchOnWindowFocus: false,
		placeholderData: (prev) => prev,
	});

	// Al abrir: guarda lo no leído de la primera carga y marca todo como leído.
	useEffect(() => {
		if (!data || markedRead.current) return;
		markedRead.current = true;
		setVisitUnread(
			new Set(data.items.filter((e) => e.unread).map((e) => e.id)),
		);
		markRead.mutate();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [data]);

	const items = data?.items ?? [];
	const total = data?.total ?? 0;
	const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

	const chooseState = (
		next: FeedState,
		operational: OperationalAlertState = '',
	) => {
		setState(next);
		setOperationalState(operational);
		setPage(1);
	};

	return (
		<div className='glass-card overflow-hidden'>
			<EventFilters
				search={search}
				onSearchChange={setSearch}
				alertType={alertType}
				onAlertTypeChange={(v) => {
					setAlertType(v);
					setPage(1);
				}}
				review={review}
				onReviewChange={(v) => {
					setReview(v);
					setPage(1);
				}}
			/>
			{range && (
				<div className='flex items-center gap-2 px-4 py-2 border-b border-border/50 text-xs text-muted-foreground'>
					<span>
						Intervalo{' '}
						<span className='font-mono text-foreground'>
							{formatClock(range.from, hour12)} – {formatClock(range.to, hour12)}
						</span>{' '}
						· {total} {total === 1 ? 'evento' : 'eventos'}
					</span>
					<button
						type='button'
						onClick={() => {
							onClearRange();
							setPage(1);
						}}
						className='ml-auto inline-flex items-center gap-1 rounded-md px-2 py-0.5 hover:text-foreground hover:bg-secondary/50'
					>
						<X className='w-3 h-3' /> Quitar
					</button>
				</div>
			)}
			<StateFilterChips
				state={state}
				operationalState={operationalState}
				isFetching={isFetching}
				onChoose={chooseState}
			/>

			{isLoading ? (
				<div className='p-10 flex items-center justify-center gap-2 text-muted-foreground text-sm'>
					<Loader2 className='w-4 h-4 animate-spin' /> Cargando alertas...
				</div>
			) : items.length === 0 ? (
				<div className='p-12 text-center'>
					<ShieldCheck className='w-10 h-10 text-emerald-400 mx-auto mb-3' />
					<p className='text-sm text-foreground font-medium'>
						No hay notificaciones
					</p>
					<p className='text-xs text-muted-foreground mt-1'>
						Aquí aparecerán los avisos de equipos, enlaces y respaldos cuando
						ocurran.
					</p>
				</div>
			) : (
				<>
					<EventsDesktopTable
						items={items}
						isFetching={isFetching}
						visitUnread={visitUnread}
					/>
					<EventsMobileList
						items={items}
						isFetching={isFetching}
						visitUnread={visitUnread}
					/>
				</>
			)}

			{total > PAGE_SIZE && (
				<div className='flex items-center justify-between px-4 py-3 border-t border-border/50 text-xs text-muted-foreground'>
					<span>
						{total} alertas · página {page} de {pages}
					</span>
					<div className='flex gap-1'>
						<button
							type='button'
							className='btn-secondary px-2 py-1'
							disabled={page <= 1}
							onClick={() => setPage(page - 1)}
						>
							<ChevronLeft className='w-4 h-4' />
						</button>
						<button
							type='button'
							className='btn-secondary px-2 py-1'
							disabled={page >= pages}
							onClick={() => setPage(page + 1)}
						>
							<ChevronRight className='w-4 h-4' />
						</button>
					</div>
				</div>
			)}
		</div>
	);
}
