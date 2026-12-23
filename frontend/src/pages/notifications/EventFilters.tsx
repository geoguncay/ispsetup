import { Search } from 'lucide-react';
import {
	ALERT_TYPE_LABELS,
	REVIEW_LABELS,
	type OperationalAlertState,
	type ReviewStatus,
} from '@/services/alerts';
import { cn } from '@/lib/utils';
import type { FeedState } from './notificationFormat';

type ChipTone = 'brand' | 'red' | 'amber' | 'emerald';

const CHIP_TONE: Record<ChipTone, string> = {
	brand: 'border-brand-500/50 bg-brand-500/10 text-brand-300',
	red: 'border-red-500/40 bg-red-500/10 text-red-300',
	amber: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
	emerald: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
};

const STATE_CHIPS: {
	label: string;
	state: FeedState;
	operational: OperationalAlertState;
	tone: ChipTone;
}[] = [
	{ label: 'Todas', state: 'all', operational: '', tone: 'brand' },
	{ label: 'Activas', state: 'active', operational: '', tone: 'brand' },
	{ label: 'Fuera de línea', state: 'active', operational: 'offline', tone: 'red' },
	{ label: 'Degradadas', state: 'active', operational: 'degraded', tone: 'amber' },
	{ label: 'Recuperadas', state: 'resolved', operational: 'recovered', tone: 'emerald' },
];

/** Buscador, tipo de alerta y estado de revisión. */
export function EventFilters({
	search,
	onSearchChange,
	alertType,
	onAlertTypeChange,
	review,
	onReviewChange,
}: {
	search: string;
	onSearchChange: (value: string) => void;
	alertType: string;
	onAlertTypeChange: (value: string) => void;
	review: ReviewStatus | '';
	onReviewChange: (value: ReviewStatus | '') => void;
}) {
	return (
		<div className='flex flex-col lg:flex-row gap-3 p-4 border-b border-border/50'>
			<div className='relative flex-1'>
				<Search className='w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground' />
				<input
					value={search}
					onChange={(e) => onSearchChange(e.target.value)}
					placeholder='Buscar por equipo, AP, cliente o título...'
					className='input-field pl-9'
				/>
			</div>
			<select
				value={alertType}
				onChange={(e) => onAlertTypeChange(e.target.value)}
				className='input-field lg:w-56'
			>
				<option value=''>Todos los tipos</option>
				{Object.entries(ALERT_TYPE_LABELS).map(([k, v]) => (
					<option key={k} value={k}>
						{v}
					</option>
				))}
			</select>
			<select
				value={review}
				onChange={(e) => onReviewChange(e.target.value as ReviewStatus | '')}
				className='input-field lg:w-44'
			>
				<option value=''>Toda revisión</option>
				{Object.entries(REVIEW_LABELS).map(([k, v]) => (
					<option key={k} value={k}>
						{v}
					</option>
				))}
			</select>
		</div>
	);
}

/** Chips de estado (Todas, Activas, Fuera de línea…). */
export function StateFilterChips({
	state,
	operationalState,
	isFetching,
	onChoose,
}: {
	state: FeedState;
	operationalState: OperationalAlertState;
	isFetching: boolean;
	onChoose: (next: FeedState, operational?: OperationalAlertState) => void;
}) {
	return (
		<div
			className='flex flex-wrap items-center gap-2 px-4 py-3 border-b border-border/50 bg-background/20'
			aria-label='Filtrar alertas por estado'
		>
			{STATE_CHIPS.map((chip) => {
				const active = chip.operational
					? operationalState === chip.operational
					: state === chip.state && !operationalState;
				return (
					<button
						key={chip.label}
						type='button'
						onClick={() => onChoose(chip.state, chip.operational)}
						className={cn(
							'rounded-full px-3 py-1.5 text-xs border transition-colors',
							active
								? CHIP_TONE[chip.tone]
								: 'border-border/60 text-muted-foreground hover:text-foreground',
						)}
					>
						{chip.label}
					</button>
				);
			})}
			{isFetching && (
				<span className='ml-auto text-[11px] text-muted-foreground'>
					Actualizando…
				</span>
			)}
		</div>
	);
}
