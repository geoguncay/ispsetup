/**
 * Campana de notificaciones del encabezado: feed, filtros por categoría y marcado de leídos.
 */
import { Dispatch, RefObject, SetStateAction } from 'react'
import { NavigateFunction } from 'react-router-dom'
import { Bell, SlidersHorizontal } from 'lucide-react'
import type { AuthUser } from '@/stores/authStore'
import { EVENT_CATEGORY_META, getAlertFeed, getMyBellPreferences, EventCategory } from '@/services/alerts'
import { cn } from '@/lib/utils'
import { TimelineSteps } from '@/pages/notifications/TimelineSteps'
interface AppBellSectionProps {
  bellFilterOpen: boolean
  setBellFilterOpen: Dispatch<SetStateAction<boolean>>
  bellPrefs: Awaited<ReturnType<typeof getMyBellPreferences>> | undefined
  bellUnread: Set<string>
  feedItems: Awaited<ReturnType<typeof getAlertFeed>>['items']
  navigate: NavigateFunction
  notificationsOpen: boolean
  notificationsRef: RefObject<HTMLDivElement | null>
  setNotificationsOpen: Dispatch<SetStateAction<boolean>>
  toggleBell: () => void
  toggleBellCategory: (cat: EventCategory) => void
  unreadCount: number
  user: AuthUser | null
}

export function AppBellSection({ bellFilterOpen, setBellFilterOpen, bellPrefs, bellUnread, feedItems, navigate, notificationsOpen, notificationsRef, setNotificationsOpen, toggleBell, toggleBellCategory, unreadCount, user }: AppBellSectionProps) {
  return (
    <>
						{/* Notifications bell */}
						<div
							ref={notificationsRef}
							className='relative'
						>
							<button
								type='button'
								onClick={toggleBell}
								className='p-2 rounded-lg text-muted-foreground hover:text-foreground hover:bg-secondary/40 transition-colors'
								title='Notificaciones'
							>
								<Bell className='w-4 h-4' />
								{unreadCount > 0 && (
									<span className='absolute -top-0.5 -right-0.5 min-w-4 h-4 px-1 rounded-full bg-red-500 text-white text-[10px] font-bold flex items-center justify-center'>
										{unreadCount > 9 ? '9+' : unreadCount}
									</span>
								)}
							</button>
							{notificationsOpen && (
								<div className='absolute right-0 top-full mt-1 w-96 max-w-[calc(100vw-2rem)] bg-surface-50 border border-border rounded-xl shadow-lg z-50'>
									<div className='p-3 border-b border-border flex items-center justify-between gap-2'>
										<h3 className='text-sm font-semibold text-foreground'>
											{bellFilterOpen
												? 'Qué mostrar en mi campana'
												: 'Notificaciones'}
										</h3>
										<button
											type='button'
											onClick={() => setBellFilterOpen((v) => !v)}
											className={cn(
												'p-1.5 rounded-lg text-xs transition-colors',
												bellFilterOpen
													? 'bg-brand-500/15 text-brand-400'
													: 'text-muted-foreground hover:text-foreground hover:bg-secondary/50',
											)}
											title='Filtrar categorías en mi campana'
										>
											<SlidersHorizontal className='w-3.5 h-3.5' />
										</button>
									</div>

									{bellFilterOpen ? (
										<div className='p-3 space-y-2'>
											<p className='text-[11px] text-muted-foreground'>
												Activa o silencia las categorías visibles en tu campana
												personal de ISPSETUP:
											</p>
											{(
												Object.keys(EVENT_CATEGORY_META) as EventCategory[]
											).map((cat) => {
												const active = !(
													bellPrefs?.muted_categories ?? []
												).includes(cat);
												return (
													<button
														key={cat}
														type='button'
														onClick={() => toggleBellCategory(cat)}
														className='w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg border border-border/50 bg-secondary/20 hover:bg-secondary/40 text-left transition-colors'
													>
														<span className='text-xs font-medium text-foreground'>
															{EVENT_CATEGORY_META[cat].label}
														</span>
														<span
															className={cn(
																'text-[10px] font-semibold px-2 py-0.5 rounded-full',
																active
																	? 'bg-emerald-500/15 text-emerald-400'
																	: 'bg-secondary text-muted-foreground',
															)}
														>
															{active ? 'Activa' : 'Silenciada'}
														</span>
													</button>
												);
											})}
										</div>
									) : feedItems.length === 0 ? (
										<div className='py-8 text-sm text-muted-foreground text-center'>
											No hay notificaciones
										</div>
									) : (
										<ul className='max-h-80 overflow-y-auto py-1'>
											{feedItems.map((a) => {
												const fresh = bellUnread.has(a.id);
												return (
													<li key={a.id}>
														<button
															type='button'
															onClick={() => {
																setNotificationsOpen(false);
																navigate('/notificaciones');
															}}
															className={cn(
																'w-full flex items-center justify-between px-3 py-2.5 text-left hover:bg-secondary border-b-2 border-foreground/10 rounded-t-lg transition-colors',
																fresh && 'bg-brand-500/5',
															)}
														>
															<span
																className={cn(
																	'block text-sm text-foreground',
																	fresh && 'font-semibold',
																)}
															>
																· {a.entity_name}
															</span>

															<span className='block text-xs text-muted-foreground truncate'>
																			<TimelineSteps event={a} className='mt-2 flex flex-col items-end gap-x-1.5 gap-y-1' />
															</span>
														</button>
													</li>
												);
											})}
										</ul>
									)}

									<div className='border-t border-border flex divide-x divide-border'>
										{(user?.role === 'admin' ||
											user?.role === 'technician') && (
											<button
												type='button'
												onClick={() => {
													setNotificationsOpen(false);
													setBellFilterOpen(false);
													navigate('/notificaciones');
												}}
												className='flex-1 px-3 py-2.5 text-xs font-medium text-brand-400 hover:bg-secondary/40 transition-colors rounded-bl-xl last:rounded-br-xl'
											>
												Centro de notificaciones
											</button>
										)}
										{user?.role === 'admin' && (
											<button
												type='button'
												onClick={() => {
													setNotificationsOpen(false);
													setBellFilterOpen(false);
													navigate('/settings?tab=notifications_alerts');
												}}
												className='flex-1 px-3 py-2.5 text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-secondary/40 transition-colors rounded-br-xl'
											>
												Eventos y canales
											</button>
										)}
									</div>
								</div>
							)}
						</div>
    </>
  )
}
