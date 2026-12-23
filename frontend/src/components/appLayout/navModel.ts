/**
 * Modelo del menú lateral: entradas, grupos y permisos por rol.
 */
import React from 'react'
import { LayoutDashboard, Router, Users, UsersRound, Settings, Network, Zap, PlugZap, Receipt, DollarSign, Package, Boxes, Toolbox, Truck, TrendingUp, MapPin, Radio, Cable, Globe, BadgePercent, Wrench, Calculator, ChartNoAxesCombined, Cog } from 'lucide-react'
export interface NavLinkItem {
	to: string;
	icon: React.ComponentType<any>;
	label: string;
}

export interface NavGroupItem {
	label: string;
	icon: React.ComponentType<any>;
	roles?: string[];
	items: NavLinkItem[];
}

export type NavItem = (NavLinkItem & { roles?: string[] }) | NavGroupItem;

export const navItems: NavItem[] = [
	{ to: '/', icon: LayoutDashboard, label: 'Dashboard' },
	{
		label: 'Dispositivos',
		icon: Network,
		roles: ['admin', 'technician'],
		items: [{ to: '/routers', icon: Router, label: 'Routers' }],
	},
	{
		label: 'Suscriptores',
		icon: UsersRound,
		roles: ['admin', 'technician'],
		items: [{ to: '/clients', icon: Users, label: 'Clientes' }],
	},

	{
		label: 'Facturación',
		icon: Receipt,
		roles: ['admin', 'technician'],
		items: [
			{ to: '/payments', icon: DollarSign, label: 'Pagos' },
			{ to: '/invoices', icon: Receipt, label: 'Facturas' },
		],
	},
	{
		label: 'Reportes',
		icon: ChartNoAxesCombined,
		roles: ['admin', 'technician'],
		items: [{ to: '/reports', icon: TrendingUp, label: 'Reportes' }],
	},
	{
		label: 'Mapas',
		icon: MapPin,
		roles: ['admin', 'technician'],
		items: [
			{ to: '/maps/radio', icon: Radio, label: 'Radio' },
			{ to: '/maps/fiber', icon: Cable, label: 'Fibra' },
			{ to: '/maps/connections', icon: Globe, label: 'Conexiones' },
		],
	},
	{
		label: 'Servicios',
		icon: PlugZap,
		roles: ['admin', 'technician'],
		items: [
			{ to: '/plans', icon: Zap, label: 'Planes' },
			{ to: '/promotions', icon: BadgePercent, label: 'Promociones' },
			{ to: '/installation-types', icon: Wrench, label: 'Instalaciones' },
			{ to: '/custom-services', icon: Cog, label: 'Servicios' },
		],
	},
	{
		label: 'Inventario',
		icon: Boxes,
		roles: ['admin', 'technician'],
		items: [
			{ to: '/inventory', icon: Package, label: 'Stock' },
			{ to: '/providers', icon: Truck, label: 'Proveedores' },
		],
	},
	{
		label: 'Herramientas',
		icon: Toolbox,
		roles: ['admin', 'technician'],
		items: [{ to: '/tools', icon: Calculator, label: 'Tools' }],
	},
	{
		to: '/settings',
		icon: Settings,
		label: 'Ajustes',
		roles: ['admin'],
	},
];

export interface Company {
	name: string;
	logo_url?: string | null;
}
