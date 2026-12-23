import type { ReactNode } from 'react';
import { cn, formatDateTime } from '@/lib/utils';
import { useDateFormat, useTimeFormat } from '@/hooks/useDateFormat';
import { formatClock } from '@/pages/notifications/notificationFormat';

/** Intervalo elegido con un clic en una línea de tiempo (ISO). */
export type TimeRange = { from: string; to: string };

/** Una barra de la línea de tiempo: un intervalo con su conteo y su color. */
export interface TimelineBar {
	start: string;
	end: string;
	total: number;
	/** Clase de color de la barra (p. ej. `bg-red-500`). Sin eventos no se pinta. */
	color: string | null;
	/** Contenido extra del tooltip, debajo del rango y el conteo. */
	details?: ReactNode;
}

interface TimelineBarsProps {
	bars: TimelineBar[];
	/** Número de etiquetas del eje, incluida la final ("Ahora"). */
	ticks: number;
	selected: TimeRange | null;
	onSelect: (range: TimeRange | null) => void;
}

/** Fracción de cada extremo donde el tooltip se alinea hacia adentro. */
const EDGE_RATIO = 0.15

/**
 * Barras de una línea de tiempo con eje, tooltip y selección de intervalo.
 * Un clic en una barra con eventos la selecciona; otro clic en la misma la quita.
 */
export function TimelineBars({ bars, ticks, selected, onSelect }: TimelineBarsProps) {
	const dateFormat = useDateFormat();
	const timeFormat = useTimeFormat();
	const hour12 = timeFormat === '12H';
	const peak = Math.max(1, ...bars.map((b) => b.total));
	const tickStep = bars.length / ticks;

	const toggle = (b: TimelineBar) => {
		if (b.total === 0) return;
		onSelect(selected?.from === b.start ? null : { from: b.start, to: b.end });
	};

	return (
		<div className='flex flex-col gap-1'>
			<div className='relative flex items-end gap-px h-16'>
				{bars.map((b, index) => {
					// Tooltip centrado, salvo en los extremos: ahí se alinea hacia adentro para no salirse del contenedor.
					const position = index < bars.length * EDGE_RATIO ? 'left' : index >= bars.length * (1 - EDGE_RATIO) ? 'right' : 'center';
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
							{b.color ? (
								<div
									className={cn('w-full rounded-sm', b.color)}
									style={{ height: `${Math.max(12, (b.total / peak) * 100)}%` }}
								/>
							) : (
								<div className='w-full h-px bg-border' />
							)}
							<div className={cn('pointer-events-none absolute bottom-full z-50 mb-2 hidden whitespace-nowrap glass-card px-2.5 py-1.5 text-[11px] shadow-xl group-hover:block', position === 'center' && 'left-1/2 -translate-x-1/2', position === 'left' && 'left-0', position === 'right' && 'right-0')}>
								<p className='font-mono text-muted-foreground'>
									{formatDateTime(b.start, dateFormat, timeFormat)} –{' '}
									{formatClock(b.end, hour12)}
								</p>
								<p className='font-semibold text-foreground'>
									{b.total} {b.total === 1 ? 'evento' : 'eventos'}
								</p>
								{b.total > 0 && b.details}
							</div>
						</div>
					);
				})}
			</div>
			<div className='relative mt-1 h-4 text-[10px] font-mono text-muted-foreground'>
				{bars.length > 0 &&
					Array.from({ length: ticks + 1 }, (_, k) => {
						const isEnd = k === ticks;
						const index = Math.min(Math.round(k * tickStep), bars.length - 1);
						const label = isEnd ? 'Ahora' : formatClock(bars[index].start, hour12);
						const align = k === 0 ? '' : isEnd ? '-translate-x-full' : '-translate-x-1/2';
						return (
							<span
								key={k}
								className={cn('absolute top-0 whitespace-nowrap', align)}
								style={{ left: `${(k / ticks) * 100}%` }}
							>
								{label}
							</span>
						);
					})}
			</div>
		</div>
	);
}
