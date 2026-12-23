/**
 * Menú de perfil del encabezado con cierre de sesión.
 */
import { Dispatch, RefObject, SetStateAction } from 'react'
import { NavLink } from 'react-router-dom'
import { LogOut, ChevronDown, Settings } from 'lucide-react'
import type { AuthUser } from '@/stores/authStore'
import { getLogoUrl } from '@/lib/utils'
interface AppProfileSectionProps {
  handleLogout: () => Promise<void>
  profileOpen: boolean
  setProfileOpen: Dispatch<SetStateAction<boolean>>
  profileRef: RefObject<HTMLDivElement | null>
  user: AuthUser | null
}

export function AppProfileSection({ handleLogout, profileOpen, setProfileOpen, profileRef, user }: AppProfileSectionProps) {
  return (
    <>
						{/* Separator */}
						<div className='w-px h-6 bg-border bg-gray-600' />

						{/* Profile dropdown */}
						<div
							ref={profileRef}
							className='relative'
						>
							<button
								type='button'
								id='profile-btn'
								onClick={() => setProfileOpen((prev) => !prev)}
								className='flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-secondary/40 transition-colors'
							>
								<div className='w-7 h-7 rounded-full flex-shrink-0 overflow-hidden'>
									{user?.avatar_url ? (
										<img
											src={getLogoUrl(user.avatar_url)}
											className='w-full h-full object-cover'
											alt='Avatar'
										/>
									) : (
										<div
											className={`w-full h-full flex items-center justify-center ${user?.role === 'admin' ? 'bg-brand-700' : user?.role === 'technician' ? 'bg-emerald-600' : 'bg-slate-600'}`}
										>
											<span className='text-xs font-bold text-white uppercase'>
												{user?.name?.[0] ?? '?'}
											</span>
										</div>
									)}
								</div>
								<ChevronDown
									className={`w-3.5 h-3.5 text-muted-foreground transition-transform duration-200 ${profileOpen ? 'rotate-180' : ''}`}
								/>
							</button>
							{profileOpen && (
								<div className='absolute right-0 top-full mt-1 w-52 bg-surface-50 border border-border rounded-xl shadow-lg z-50'>
									<div className='p-1.5 space-y-0.5'>
										<NavLink
											to='/profile'
											onClick={() => setProfileOpen(false)}
											className={({ isActive }) =>
												`flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm text-muted-foreground hover:text-foreground hover:bg-secondary/40 transition-colors ${isActive ? 'text-primary bg-primary/10' : ''}`
											}
										>
											<Settings className='w-3.5 h-3.5' />
											<span>Perfil</span>
										</NavLink>
										<button
											type='button'
											id='logout-btn'
											onClick={() => {
												setProfileOpen(false);
												handleLogout();
											}}
											className='w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm text-muted-foreground hover:text-destructive hover:bg-destructive/5 transition-colors'
										>
											<LogOut className='w-3.5 h-3.5' />
											<span>Cerrar sesión</span>
										</button>
									</div>
								</div>
							)}
						</div>
    </>
  )
}
