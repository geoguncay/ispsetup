from app.models.alert import AlertEvent, AlertNote, AlertRule, BackupRun
from app.models.ap_monitoring import AccessPointOutage, AccessPointSnmpSample, AccessPointSnmpStatus
from app.models.app_usage_sample import AppUsageSample
from app.models.audit_log import AuditLog
from app.models.billing_ledger import ClientCreditMovement, InvoiceItem, PaymentAllocation
from app.models.client import Client
from app.models.client_discount import ClientCharge, ClientDiscount, ClientDiscountUse
from app.models.client_document import ClientDocument
from app.models.client_import_job import ClientImportJob
from app.models.client_installation import ClientInstallation
from app.models.client_inventory import ClientInventoryItem
from app.models.client_plan import ClientPlan
from app.models.client_status import ClientStatus
from app.models.client_status_history import (
    ClientHealthDaily,
    ClientOutage,
    ClientStatusRollup,
    ClientStatusSample,
)
from app.models.client_termination import ClientTermination
from app.models.company import Company
from app.models.custom_service import CustomService
from app.models.equipment_snmp import EquipmentSnmpSample, EquipmentSnmpStatus
from app.models.installation_type import InstallationType
from app.models.inventory import InventoryItem
from app.models.invoice import Invoice
from app.models.load_balancer import LoadBalancer
from app.models.load_balancer_interface_hourly import LoadBalancerInterfaceHourly
from app.models.load_balancer_interface_sample import LoadBalancerInterfaceSample
from app.models.load_balancer_port_event import LoadBalancerPortEvent
from app.models.load_balancer_resource_sample import LoadBalancerResourceSample
from app.models.load_balancer_script_run import LoadBalancerScriptRun
from app.models.map_topology import MapAccessPoint, MapLink, MapView
from app.models.payment import ClientPayment
from app.models.payment_promise import PaymentPromise
from app.models.plan import Plan
from app.models.plan_change import PlanChange
from app.models.pppoe_profile import PPPoEProfile
from app.models.pppoe_secret import PPPoESecret
from app.models.promotion import Promotion
from app.models.router import Router
from app.models.router_resource_sample import RouterResourceSample
from app.models.router_sync_queue import RouterSyncQueue
from app.models.site import Site
from app.models.static_ip import StaticIP
from app.models.supplier import Supplier
from app.models.suspension_log import SuspensionLog
from app.models.system_settings import SystemSettings
from app.models.ticket import ClientTicket
from app.models.traffic_sample import TrafficSample
from app.models.user import User

# Re-exporta los modelos para que queden registrados en `Base.metadata`.
__all__ = [
    "AlertEvent",
    "AlertNote",
    "AlertRule",
    "BackupRun",
    "AccessPointOutage",
    "AccessPointSnmpSample",
    "AccessPointSnmpStatus",
    "AppUsageSample",
    "AuditLog",
    "ClientCreditMovement",
    "InvoiceItem",
    "PaymentAllocation",
    "Client",
    "ClientCharge",
    "ClientDiscount",
    "ClientDiscountUse",
    "ClientDocument",
    "ClientImportJob",
    "ClientInstallation",
    "ClientInventoryItem",
    "ClientPlan",
    "ClientStatus",
    "ClientHealthDaily",
    "ClientOutage",
    "ClientStatusRollup",
    "ClientStatusSample",
    "ClientTermination",
    "Company",
    "CustomService",
    "EquipmentSnmpSample",
    "EquipmentSnmpStatus",
    "InstallationType",
    "InventoryItem",
    "Invoice",
    "LoadBalancer",
    "LoadBalancerInterfaceHourly",
    "LoadBalancerInterfaceSample",
    "LoadBalancerPortEvent",
    "LoadBalancerResourceSample",
    "LoadBalancerScriptRun",
    "MapAccessPoint",
    "MapLink",
    "MapView",
    "ClientPayment",
    "PaymentPromise",
    "Plan",
    "PlanChange",
    "PPPoEProfile",
    "PPPoESecret",
    "Promotion",
    "Router",
    "RouterResourceSample",
    "RouterSyncQueue",
    "Site",
    "StaticIP",
    "Supplier",
    "SuspensionLog",
    "SystemSettings",
    "ClientTicket",
    "TrafficSample",
    "User",
]
