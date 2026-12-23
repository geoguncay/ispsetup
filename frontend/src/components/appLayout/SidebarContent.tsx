/**
 * Barra lateral del layout principal (escritorio y móvil).
 */
import { NavLink } from 'react-router-dom'
import { X, Settings, Network, Building } from 'lucide-react'
import { getLogoUrl } from '@/lib/utils'
import { type Company, type NavItem } from './navModel'
export interface SidebarProps {
	mobile?: boolean;
	setSidebarOpen: (open: boolean) => void;
	company: Company | undefined;
	visibleNavItems: NavItem[];
}

export function SidebarContent({
	mobile = false,
	setSidebarOpen,
	company,
	visibleNavItems,
}: SidebarProps) {
	return (
		<aside
			className={`
        ${mobile ? 'fixed left-0 top-0 z-50 flex h-dvh w-64 shadow-2xl' : 'hidden lg:flex w-60'}
        flex-col bg-surface-50 border-r border-border
      `}
		>
			{/* Logo */}
			<div className='flex items-center gap-3 px-5 py-5 border-b border-border'>
				{company && company.name !== 'Mi ISP' ? (
					<>
						<div className='w-8 h-8 rounded-lg flex items-center justify-center overflow-hidden bg-brand-600 shadow-lg shadow-brand-600/30 flex-shrink-0'>
							{company.logo_url ? (
								<img
									src={getLogoUrl(company.logo_url)}
									className='w-full h-full object-cover'
									alt='Logo'
								/>
							) : (
								<Building
									className='w-4 h-4 text-white'
									strokeWidth={2.5}
								/>
							)}
						</div>
						<div className='flex-1 min-w-0'>
							<p className='font-bold text-foreground text-sm truncate'>
								{company.name}
							</p>
						</div>
					</>
				) : (
					<>
						<div className='w-8 h-8 bg-brand-600 rounded-lg flex items-center justify-center shadow-lg shadow-brand-600/30 flex-shrink-0'>
							<Network
								className='w-4 h-4 text-white'
								strokeWidth={2.5}
							/>
						</div>
						<div className='flex-1 min-w-0'>
							<p className='font-bold text-foreground text-sm truncate'>
								ISP SETUP
							</p>
						</div>
					</>
				)}
				{mobile && (
					<button
						onClick={() => setSidebarOpen(false)}
						className='text-muted-foreground hover:text-foreground'
					>
						<X className='w-4 h-4' />
					</button>
				)}
			</div>

			{/* Navigation — lista plana con encabezados de sección (sin desplegables) */}
			<nav className='min-h-0 flex-1 p-3 space-y-0.5 overflow-y-auto overscroll-contain'>
				{visibleNavItems
					.filter((item) => 'items' in item || item.label !== 'Ajustes')
					.map((item) => {
						if ('items' in item) {
							const Icon = item.icon;
							return (
								<div
									key={item.label}
									className='pt-3 first:pt-0'
								>
									<p className='flex items-center gap-2 px-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground/70 select-none'>
										<Icon className='w-3.5 h-3.5 flex-shrink-0' />
										<span>{item.label}</span>
									</p>
									<div className='space-y-0.5'>
										{item.items.map((sub) => (
											<NavLink
												key={sub.to}
												to={sub.to}
												end={sub.to === '/maps'}
												id={`nav-${sub.label.toLowerCase()}`}
												onClick={() => setSidebarOpen(false)}
												className={({ isActive }) =>
													`nav-item ${isActive ? 'active' : ''}`
												}
											>
												<sub.icon className='w-4 h-4 flex-shrink-0' />
												<span>{sub.label}</span>
											</NavLink>
										))}
									</div>
								</div>
							);
						}

						const Icon = item.icon;
						return (
							<NavLink
								key={item.to}
								to={item.to}
								id={`nav-${item.label.toLowerCase()}`}
								onClick={() => setSidebarOpen(false)}
								className={({ isActive }) =>
									`nav-item ${isActive ? 'active' : ''}`
								}
							>
								<Icon className='w-4 h-4 flex-shrink-0' />
								<span>{item.label}</span>
							</NavLink>
						);
					})}
			</nav>

			{/* Ajustes pinned at bottom */}
			{visibleNavItems.some(
				(item) => !('items' in item) && item.label === 'Ajustes',
			) && (
				<div className='p-3 border-t border-border'>
					<NavLink
						to='/settings'
						id='nav-ajustes'
						onClick={() => setSidebarOpen(false)}
						className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}
					>
						<Settings className='w-4 h-4 flex-shrink-0' />
						<span>Ajustes</span>
					</NavLink>
				</div>
			)}
		</aside>
	);
}
