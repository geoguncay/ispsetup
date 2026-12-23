import { Link } from 'react-router-dom';
import {
	ALERT_TYPE_LABELS,
	REVIEW_LABELS,
	type AlertEvent,
	type ReviewStatus,
} from '@/services/alerts';

/** Pestaña de la lista: activas, resueltas o todas juntas. */
export type FeedState = 'active' | 'resolved' | 'all';

export function entityLink(e: AlertEvent): string | null {
	if (e.entity_type === 'Router') return `/routers/${e.entity_id}`;
	if (e.entity_type === 'LoadBalancer') return `/load-balancers/${e.entity_id}`;
	if (e.entity_type === 'AccessPoint') return `/access-points/${e.entity_id}`;
	if (e.entity_type === 'Client') return `/clients/${e.entity_id}`;
	if (e.entity_type === 'System') return '/settings';
	return null;
}

export function formatDuration(fromIso: string, toIso: string | null): string {
	const ms =
		(toIso ? new Date(toIso).getTime() : Date.now()) -
		new Date(fromIso).getTime();
	const total = Math.max(0, Math.floor(ms / 1000));
	const d = Math.floor(total / 86400);
	const h = Math.floor((total % 86400) / 3600);
	const m = Math.floor((total % 3600) / 60);
	if (d) return `${d}d ${h}h`;
	if (h) return `${h}h ${m}m`;
	if (m) return `${m}m ${total % 60}s`;
	return `${total}s`;
}

export function detailText(e: AlertEvent): string | null {
	const d = e.details ?? {};
	const failover = d.failover as
		| { primary?: string; active_backup?: string }
		| undefined;
	if (failover?.primary) {
		return `WAN principal caída: ${failover.primary}${failover.active_backup ? ` · en uso: ${failover.active_backup}` : ''}`;
	}
	if (typeof d.suppressed_by === 'string')
		return `Sin notificar: depende de ${d.suppressed_by}, que también estaba caído`;
	if (typeof d.detail === 'string') return d.detail;
	if (Array.isArray(d.wans_down) && d.wans_down.length)
		return `WAN afectada: ${d.wans_down.join(', ')}`;
	if (typeof d.error === 'string' && d.error) return d.error;
	return null;
}

/** Ruta completa de estados (p. ej. "Fuera de línea → Sin salida a Internet → En línea"). */
export function timelinePath(e: AlertEvent): string | null {
	const labels = (e.timeline ?? []).map((t) => t.label);
	if (labels.length === 0) return null;
	return labels.join(' → ');
}

export type StateStyle = { label: string; className: string };

const STATE_STYLES: Record<string, StateStyle> = {
	offline: { label: 'Fuera de línea', className: 'bg-red-500/15 text-red-400' },
	tunnel_down: {
		label: 'Túnel caído',
		className: 'bg-red-500/15 text-red-400',
	},
	no_internet: {
		label: 'Sin Internet',
		className: 'bg-orange-500/15 text-orange-400',
	},
	degraded: { label: 'WAN caída', className: 'bg-amber-500/15 text-amber-400' },
	failover: {
		label: 'Por WAN de respaldo',
		className: 'bg-sky-500/15 text-sky-400',
	},
};

const RECOVERED_STYLE: StateStyle = {
	label: 'Recuperado',
	className: 'bg-emerald-500/15 text-emerald-400',
};

/** Estado actual: "Recuperado" si ya se cerró; si no, el último estado del equipo (details.status). */
export function currentState(e: AlertEvent): StateStyle {
	if (e.resolved_at) return RECOVERED_STYLE;
	const status =
		typeof e.details?.status === 'string' ? e.details.status : null;
	if (status && STATE_STYLES[status]) return STATE_STYLES[status];
	return {
		label: ALERT_TYPE_LABELS[e.alert_type] ?? e.alert_type,
		className: 'bg-secondary text-muted-foreground',
	};
}

export function alertTypeLabel(e: AlertEvent): string {
	return ALERT_TYPE_LABELS[e.alert_type] ?? e.alert_type;
}

export function reviewText(e: AlertEvent): string {
	return e.review_status === 'reviewed'
		? `Revisada por ${e.reviewed_by}`
		: REVIEW_LABELS[e.review_status];
}

export const REVIEW_TONE: Record<ReviewStatus, string> = {
	reviewed: 'text-emerald-400',
	in_progress: 'text-sky-400',
	pending: 'text-amber-400',
};

/** Color del punto de cada paso de la cronología, según su severidad. */
const STEP_DOT: Record<string, string> = {
	ok: 'bg-emerald-400',
	critical: 'bg-red-400',
	warning: 'bg-amber-400',
};

export function stepDotClass(severity: string): string {
	return STEP_DOT[severity] ?? 'bg-sky-400';
}

/** Hora corta (HH:MM) respetando el formato 12 h / 24 h de la configuración. */
export function formatClock(iso: string, hour12: boolean): string {
	return new Date(iso).toLocaleTimeString([], {
		hour: '2-digit',
		minute: '2-digit',
		hour12,
	});
}

/** Nombre del equipo, enlazado a su ficha cuando existe. */
export function EntityName({ event }: { event: AlertEvent }) {
	const link = entityLink(event);
	if (!link) {
		return (
			<span className='text-xs text-muted-foreground'>{event.entity_name}</span>
		);
	}
	return (
		<Link
			to={link}
			onClick={(ev) => ev.stopPropagation()}
			className='text-xs text-brand-400 hover:underline'
		>
			{event.entity_name}
		</Link>
	);
}
