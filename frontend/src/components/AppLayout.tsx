/**
 * AppLayout — Layout principal con sidebar y header.
 */
import React, {
	useState,
	useEffect,
	useCallback,
	useRef,
} from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Menu, Shuffle, Radio } from 'lucide-react'
import { useAuthStore } from '@/stores/authStore'
import api from '@/services/api'
import { getAlertFeed, getMyBellPreferences, markAlertFeedRead, updateMyBellPreferences, EventCategory } from '@/services/alerts'
import { getDeviceModulesSettings } from '@/services/systemSettings'
import { usePageBranding } from '@/hooks/usePageBranding'

import { navItems } from './appLayout/navModel'
import { SidebarContent, type SidebarProps } from './appLayout/SidebarContent'
import { AppBellSection } from './appLayout/AppBellSection'
import { AppProfileSection } from './appLayout/AppProfileSection'

export function AppLayout() {
	const { user, logout } = useAuthStore();
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const location = useLocation();
	const isFullBleed =
		location.pathname === '/maps' || location.pathname.startsWith('/maps/');
	const [sidebarOpen, setSidebarOpen] = useState(false);
	const [profileOpen, setProfileOpen] = useState(false);
	const [notificationsOpen, setNotificationsOpen] = useState(false);
	const [bellFilterOpen, setBellFilterOpen] = useState(false);
	const profileRef = useRef<HTMLDivElement>(null);
	const notificationsRef = useRef<HTMLDivElement>(null);

	const { data: bellPrefs } = useQuery({
		queryKey: ['my-bell-preferences'],
		queryFn: getMyBellPreferences,
		enabled: notificationsOpen,
	});

	const updateBellPrefsMutation = useMutation({
		mutationFn: updateMyBellPreferences,
		onSuccess: (updated) => {
			queryClient.setQueryData(['my-bell-preferences'], updated);
			queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] });
		},
	});

	const toggleBellCategory = (cat: EventCategory) => {
		const current = bellPrefs?.muted_categories ?? [];
		const muted = current.includes(cat)
			? current.filter((c) => c !== cat)
			: [...current, cat];
		updateBellPrefsMutation.mutate({
			muted_categories: muted,
			muted_events: bellPrefs?.muted_events ?? [],
		});
	};
	// Feed de la campana: eventos visibles para el usuario; el contador son los no leídos.
	const { data: feed } = useQuery({
		queryKey: ['alert-feed', 8],
		queryFn: () => getAlertFeed(8),
		refetchInterval: 30_000,
	});

	const feedItems = feed?.items ?? [];
	const unreadCount = feed?.unread_count ?? 0;
	// Qué estaba no leído al abrir la campana (para resaltarlo durante esa apertura).
	const [bellUnread, setBellUnread] = useState<Set<string>>(new Set());
	const markReadMutation = useMutation({
		mutationFn: markAlertFeedRead,
		onSuccess: () =>
			queryClient.invalidateQueries({ queryKey: ['alert-feed'] }),
	});
	const toggleBell = () => {
		if (notificationsOpen) {
			setNotificationsOpen(false);
			return;
		}
		setBellUnread(new Set(feedItems.filter((a) => a.unread).map((a) => a.id)));
		setNotificationsOpen(true);
		if (unreadCount > 0) markReadMutation.mutate();
	};

	// Bloquea el scroll del documento mientras el shell está montado (ver body.app-shell en index.css).
	useEffect(() => {
		document.body.classList.add('app-shell');
		return () => document.body.classList.remove('app-shell');
	}, []);

	useEffect(() => {
		const handleClickOutside = (e: MouseEvent) => {
			if (
				profileRef.current &&
				!profileRef.current.contains(e.target as Node)
			) {
				setProfileOpen(false);
			}
			if (
				notificationsRef.current &&
				!notificationsRef.current.contains(e.target as Node)
			) {
				setNotificationsOpen(false);
			}
		};
		document.addEventListener('mousedown', handleClickOutside);
		return () => document.removeEventListener('mousedown', handleClickOutside);
	}, []);

	const { data: company } = useQuery({
		queryKey: ['company'],
		queryFn: async () => {
			const { data } = await api.get('/company');
			return data;
		},
		staleTime: 5 * 60 * 1000,
	});

	const { data: deviceModules } = useQuery({
		queryKey: ['device-modules-settings'],
		queryFn: getDeviceModulesSettings,
		staleTime: 60 * 1000,
	});

	usePageBranding(company);

	const handleLogout = useCallback(async () => {
		await logout();
		navigate('/login');
	}, [logout, navigate]);

	useEffect(() => {
		if (!user || !user.inactivity_timeout || user.inactivity_timeout <= 0) {
			return;
		}

		const timeoutMs = user.inactivity_timeout * 60 * 1000;
		let timerId: ReturnType<typeof setTimeout> | undefined;

		const resetTimer = () => {
			if (timerId) clearTimeout(timerId);
			timerId = setTimeout(() => {
				handleLogout();
			}, timeoutMs);
		};

		resetTimer();

		const events = [
			'mousedown',
			'keydown',
			'scroll',
			'touchstart',
			'mousemove',
		];
		events.forEach((event) => {
			window.addEventListener(event, resetTimer);
		});

		return () => {
			if (timerId) clearTimeout(timerId);
			events.forEach((event) => {
				window.removeEventListener(event, resetTimer);
			});
		};
	}, [user, handleLogout]);

	const visibleNavItems = navItems
		.filter((item) => !item.roles || (user && item.roles.includes(user.role)))
		.map((item) => {
			if ('items' in item && item.label === 'Dispositivos') {
				const dynamicItems = [...item.items];
				if (deviceModules?.devices_load_balancers_enabled) {
					dynamicItems.push({
						to: '/load-balancers',
						icon: Shuffle,
						label: 'Balanceadores',
					});
				}
				if (deviceModules?.devices_aps_enabled) {
					dynamicItems.push({
						to: '/access-points',
						icon: Radio,
						label: 'APs',
					});
				}
				return { ...item, items: dynamicItems };
			}
			return item;
		});

	const sidebarProps: Omit<SidebarProps, 'mobile'> = {
		setSidebarOpen,
		company,
		visibleNavItems,
	};

	return (
		<div className='flex h-dvh w-full overflow-hidden overscroll-none'>
			{/* Sidebar desktop */}
			<SidebarContent {...sidebarProps} />

			{/* Sidebar mobile overlay */}
			{sidebarOpen && (
				<>
					<div
						className='fixed inset-0 z-40 bg-black/60 backdrop-blur-sm lg:hidden'
						onClick={() => setSidebarOpen(false)}
					/>
					<SidebarContent
						mobile
						{...sidebarProps}
					/>
				</>
			)}

			{/* Main content */}
			<div className='flex min-w-0 flex-1 flex-col overflow-hidden'>
				{/* Header */}
				<header
					className='flex w-full min-w-0 items-center gap-4 border-b border-border bg-surface-100 py-3'
					style={{
						paddingLeft: 'max(1rem, env(safe-area-inset-left))',
						paddingRight: 'max(1rem, env(safe-area-inset-right))',
					}}
				>
					<button
						id='sidebar-toggle'
						onClick={() => setSidebarOpen(true)}
						className='text-muted-foreground hover:text-foreground lg:hidden'
					>
						<Menu className='w-5 h-5' />
					</button>

					<div className='flex-1' />

					<div className='flex items-center gap-1'>
					<AppBellSection
						bellFilterOpen={bellFilterOpen}
						setBellFilterOpen={setBellFilterOpen}
						bellPrefs={bellPrefs}
						bellUnread={bellUnread}
						feedItems={feedItems}
						navigate={navigate}
						notificationsOpen={notificationsOpen}
						notificationsRef={notificationsRef}
						setNotificationsOpen={setNotificationsOpen}
						toggleBell={toggleBell}
						toggleBellCategory={toggleBellCategory}
						unreadCount={unreadCount}
						user={user}
					/>
					<AppProfileSection
						handleLogout={handleLogout}
						profileOpen={profileOpen}
						setProfileOpen={setProfileOpen}
						profileRef={profileRef}
						user={user}
					/>
					</div>
				</header>

				{/* Page content */}
				<main
					className={
						isFullBleed
							? 'flex-1 min-h-0 overflow-hidden p-0'
							: 'flex-1 overflow-x-hidden overflow-y-auto overscroll-contain p-6'
					}
				>
					{isFullBleed ? (
						<div className='h-full w-full min-h-0 min-w-0'>
							<Outlet />
						</div>
					) : (
						<div className='w-full max-w-screen-2xl min-w-0 mx-auto overflow-x-hidden'>
							<Outlet />
						</div>
					)}
				</main>
			</div>
		</div>
	);
}
