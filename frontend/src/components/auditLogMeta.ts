export const ACTION_LABELS: Record<string, string> = {
  USER_LOGIN: 'Inicio de sesión', USER_LOGIN_FAILED: 'Acceso rechazado', USER_LOGOUT: 'Cierre de sesión',
  USER_CREATE: 'Usuario creado', USER_UPDATE: 'Usuario actualizado', USER_DELETE: 'Usuario eliminado', USER_AVATAR_UPDATE: 'Avatar actualizado',
  CREATE_GATEWAY: 'Router creado', UPDATE_GATEWAY: 'Router actualizado', DELETE_GATEWAY: 'Router eliminado',
  GATEWAY_ONLINE: 'Router en línea', GATEWAY_OFFLINE: 'Router fuera de línea', IMPORT_CLIENTS: 'Clientes importados del router',
  TEST_GATEWAY_CONNECTION: 'Conexión de router probada', RUN_ROUTER_DIAGNOSTIC: 'Diagnóstico remoto ejecutado', UPDATE_GATEWAY_QUEUE: 'Cola padre actualizada',
  SYNC_PPPOE_PROFILES: 'Perfiles PPPoE sincronizados', SYNC_GATEWAY: 'Router sincronizado', TERMINATE_PPPOE_SESSION: 'Sesión PPPoE terminada',
  LOAD_BALANCER_ONLINE: 'Balanceador en línea', LOAD_BALANCER_OFFLINE: 'Balanceador fuera de línea', LOAD_BALANCER_WAN_DOWN: 'WAN caída', LOAD_BALANCER_WAN_UP: 'WAN recuperada', GATEWAY_WAN_DOWN: 'WAN caída', GATEWAY_WAN_UP: 'WAN recuperada',
  CREATE_LOAD_BALANCER: 'Balanceador creado', UPDATE_LOAD_BALANCER: 'Balanceador actualizado', DELETE_LOAD_BALANCER: 'Balanceador eliminado',
  TEST_LOAD_BALANCER_CONNECTION: 'Conexión de balanceador probada', APPLY_LOAD_BALANCER_SCRIPT: 'Script de balanceo ejecutado',
  CREATE_ACCESS_POINT: 'AP creado', UPDATE_ACCESS_POINT: 'AP actualizado', DELETE_ACCESS_POINT: 'AP eliminado',
  AP_ONLINE: 'AP en línea', AP_OFFLINE: 'AP fuera de línea',
  UPDATE_DEVICES_SETTINGS: 'Módulos de dispositivos actualizados',
  CREATE_CLIENT: 'Cliente creado', UPDATE_CLIENT: 'Cliente actualizado', DELETE_CLIENT: 'Cliente eliminado',
  SUSPEND_CLIENT: 'Cliente suspendido', ACTIVATE_CLIENT: 'Cliente activado', SYNC_CLIENT: 'Cliente sincronizado',
  IMPORT_CLIENT_FILE: 'Archivo de clientes importado', EXPORT_CLIENTS: 'Clientes exportados', BULK_CHANGE_PLAN: 'Cambio de plan masivo', BULK_MIGRATE_ROUTER: 'Clientes migrados de router', ROUTER_CLIENT_SYNC: 'Clientes sincronizados con el router', IMPORT_FULL_CLIENTS: 'Importación completa de clientes', CREATE_TICKET: 'Ticket creado', UPLOAD_CLIENT_DOCUMENT: 'Documento de cliente subido', DELETE_CLIENT_DOCUMENT: 'Documento de cliente eliminado', ASSIGN_PLAN: 'Plan asignado', TOGGLE_QUEUE: 'Estado de cola modificado',
  CREATE_PLAN: 'Plan creado', UPDATE_PLAN: 'Plan actualizado', DELETE_PLAN: 'Plan eliminado',
  CREATE_PAYMENT: 'Pago registrado', VOID_PAYMENT: 'Pago anulado', APPLY_CLIENT_CREDIT: 'Saldo a favor aplicado', ADD_CLIENT_CREDIT: 'Abono a favor registrado', CREATE_CREDIT_NOTE: 'Nota de crédito emitida', VOID_CLIENT_CREDIT: 'Abono o nota de crédito anulado', APPLY_LATE_FEE: 'Recargo por mora aplicado', CREATE_PAYMENT_PROMISE: 'Promesa de pago registrada', CANCEL_PAYMENT_PROMISE: 'Promesa de pago cancelada', RESOLVE_PAYMENT_PROMISE: 'Promesa de pago resuelta', CREATE_INVOICE: 'Factura creada', GENERATE_MONTHLY_INVOICES: 'Facturación mensual ejecutada',
  MARK_INVOICES_OVERDUE: 'Vencimientos actualizados', UPDATE_COMPANY: 'Empresa actualizada', UPDATE_COMPANY_LOGO: 'Logo actualizado',
  UPDATE_LOGIN_BACKGROUND: 'Fondo de acceso actualizado', CREATE_ALERT_RULE: 'Regla de alerta creada', UPDATE_ALERT_RULE: 'Regla de alerta actualizada', DELETE_ALERT_RULE: 'Regla de alerta eliminada', ACKNOWLEDGE_ALERT: 'Alerta tomada', REVIEW_ALERT: 'Revisión de alerta', RUN_ROUTER_BACKUP: 'Respaldo de router', UPDATE_BACKUP_SETTINGS: 'Ajustes de respaldos actualizados', UPDATE_ALERT_CHANNELS: 'Canales de alerta actualizados', CREATE_SITE: 'Sitio creado', UPDATE_SITE: 'Sitio actualizado', DELETE_SITE: 'Sitio eliminado',
  CREATE_CUSTOM_SERVICE: 'Servicio creado', UPDATE_CUSTOM_SERVICE: 'Servicio actualizado', DELETE_CUSTOM_SERVICE: 'Servicio eliminado',
  CREATE_INSTALLATION_TYPE: 'Instalación creada', UPDATE_INSTALLATION_TYPE: 'Instalación actualizada', DELETE_INSTALLATION_TYPE: 'Instalación eliminada',
  CREATE_PROMOTION: 'Promoción creada', UPDATE_PROMOTION: 'Promoción actualizada', DELETE_PROMOTION: 'Promoción eliminada',
  CANCEL_PLAN_CHANGE: 'Cambio programado cancelado',
  ADD_CLIENT_DISCOUNT: 'Descuento aplicado',
  CANCEL_CLIENT_DISCOUNT: 'Descuento cancelado',
  WAIVE_CLIENT_CHARGE: 'Cargo exonerado',
  ADD_CLIENT_INSTALLATION: 'Instalación agregada',
  UPDATE_CLIENT_INSTALLATION: 'Instalación modificada',
  WAIVE_CLIENT_INSTALLATION: 'Instalación anulada',
  SET_AGREED_PRICE: 'Precio especial fijado',
  CLEAR_AGREED_PRICE: 'Precio especial quitado',
  TERMINATE_CLIENT: 'Baja del servicio',
  CONVERT_LEGACY_INSTALLATIONS: 'Instalaciones convertidas',
  CREATE_SUPPLIER: 'Proveedor creado', UPDATE_SUPPLIER: 'Proveedor actualizado', DELETE_SUPPLIER: 'Proveedor eliminado',
  CREATE_PRODUCT_CATEGORY: 'Categoría creada', UPDATE_PRODUCT_CATEGORY: 'Categoría actualizada',
  CREATE_INVENTORY_ITEM: 'Artículo creado', UPDATE_INVENTORY_ITEM: 'Artículo actualizado', DELETE_INVENTORY_ITEM: 'Artículo eliminado',
  IMPORT_INVENTORY: 'Inventario importado', UPDATE_LOCALIZATION_SETTINGS: 'Localización actualizada', UPDATE_FISCAL_SETTINGS: 'Ajustes fiscales actualizados',
  UPDATE_SMTP_SETTINGS: 'Notificaciones actualizadas', UPDATE_SECURITY_SETTINGS: 'Seguridad actualizada',
  UPDATE_MAINTENANCE_SETTINGS: 'Mantenimiento actualizado', UPDATE_INTEGRATION_SETTINGS: 'Integraciones actualizadas',
  UPDATE_BILLING_SETTINGS: 'Facturación actualizada', UPDATE_SUSPENSION_SETTINGS: 'Suspensiones actualizadas',
  UPDATE_CATALOG_SETTINGS: 'Catálogos actualizados', UPDATE_MIKROTIK_API_SETTINGS: 'API MikroTik actualizada',
  UPDATE_ZEROTIER_SETTINGS: 'ZeroTier actualizado', AUTHORIZE_ZT_MEMBER: 'Miembro de ZeroTier autorizado',
  SYSTEM_BACKUP: 'Respaldo generado',
}

export const ACTION_OPTIONS = Object.entries(ACTION_LABELS)
  .map(([value, label]) => ({ value, label }))
  .sort((a, b) => a.label.localeCompare(b.label, 'es'))

export const ENTITY_OPTIONS = [
  ['Router', 'Router'], ['LoadBalancer', 'Balanceador de carga'], ['AccessPoint', 'Punto de acceso'], ['Client', 'Cliente'], ['User', 'Usuario'], ['Plan', 'Plan'],
  ['Invoice', 'Factura'], ['InvoiceBatch', 'Facturación'], ['Payment', 'Pago'], ['Company', 'Empresa'],
  ['Site', 'Sitio'], ['Ticket', 'Ticket'], ['CustomService', 'Servicio'], ['InstallationType', 'Instalación'], ['Promotion', 'Promoción'], ['Supplier', 'Proveedor'],
  ['ProductCategory', 'Categoría'], ['InventoryItem', 'Inventario'], ['InventoryImport', 'Importación de inventario'],
  ['ClientImport', 'Importación de clientes'], ['SystemSettings', 'Ajustes del sistema'], ['System', 'Sistema'],
  ['ZeroTierMember', 'Miembro de ZeroTier'],
] as const

export interface AuditLogRecord {
  id: string
  user_id: string | null
  user_name: string | null
  action: string
  entity_type: string
  entity_id: string
  entity_name: string
  detail: Record<string, unknown>
  ip_address: string | null
  created_at: string
}

export interface AuditLogGroup {
  id: string
  action: string
  count: number
  latest_at: string
  earliest_at: string
  items: AuditLogRecord[]
}

export interface AuditLogGroupedResponse {
  items: AuditLogGroup[]
  total: number
  event_total: number
}
