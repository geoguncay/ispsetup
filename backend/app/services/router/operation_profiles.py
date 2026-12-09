"""Perfiles de operación de un router y matriz de compatibilidad entre sus tres modos.

Seguridad, registro de tráfico y control de velocidad se guardan por separado, pero no
cualquier combinación funciona. Este módulo es la única fuente de verdad: lo usa la API
para rechazar combinaciones inválidas y la interfaz para mostrar perfiles y avisos.
"""
from dataclasses import dataclass


@dataclass(frozen=True)
class OperationProfile:
    key: str
    name: str
    description: str
    security_mode: str
    traffic_accounting: str
    speed_control_type: str
    suspend_firewall_rule: bool


PROFILES: tuple[OperationProfile, ...] = (
    OperationProfile(
        key='static_small',
        name='IP estática · pocos clientes',
        description='Una cola simple por cliente y medición por cola. Recomendado hasta unos cientos de clientes.',
        security_mode='none_api',
        traffic_accounting='queue_accounting',
        speed_control_type='simple_queues',
        suspend_firewall_rule=False,
    ),
    OperationProfile(
        key='static_large',
        name='IP estática · muchos clientes',
        description='PCQ con address-list y medición por Traffic Flow. La suspensión corta el tráfico con una regla de firewall.',
        security_mode='none_api',
        traffic_accounting='traffic_flow',
        speed_control_type='pcq_addresslist',
        suspend_firewall_rule=True,
    ),
    OperationProfile(
        key='own_speed_control',
        name='Control de velocidad propio',
        description=(
            'El router ya limita la velocidad con sus propias colas (por ejemplo una cola PCQ global). '
            'ISPSETUP no crea colas: gestiona la lista de suspendidos y mide el tráfico por Traffic Flow.'
        ),
        security_mode='none_api',
        traffic_accounting='traffic_flow',
        speed_control_type='none',
        suspend_firewall_rule=True,
    ),
    OperationProfile(
        key='pppoe',
        name='Solo PPPoE',
        description='La velocidad sale del perfil PPP de cada plan; la suspensión deshabilita el secret.',
        security_mode='ppp_api',
        traffic_accounting='traffic_flow',
        speed_control_type='none',
        suspend_firewall_rule=False,
    ),
    OperationProfile(
        key='mixed',
        name='PPPoE + IP estática',
        description='PPPoE por perfil PPP y clientes estáticos con colas simples; ambos tipos conviven en el router.',
        security_mode='ppp_static_api',
        traffic_accounting='traffic_flow',
        speed_control_type='simple_queues',
        suspend_firewall_rule=True,
    ),
)

PPP_MODES = {'ppp_api', 'ppp_static_api'}


def profile_for(security_mode: str, traffic_accounting: str, speed_control_type: str) -> str | None:
    """Clave del perfil cuyos tres modos coinciden exactamente, o None si es una combinación a medida."""
    for profile in PROFILES:
        if (profile.security_mode, profile.traffic_accounting, profile.speed_control_type) == (
            security_mode, traffic_accounting, speed_control_type,
        ):
            return profile.key
    return None


def check_compatibility(security_mode: str, traffic_accounting: str, speed_control_type: str) -> dict:
    """Evalúa una combinación. `errors` la bloquean; `warnings` solo informan una limitación."""
    errors: list[str] = []
    warnings: list[str] = []
    uses_ppp = security_mode in PPP_MODES

    if traffic_accounting == 'queue_accounting':
        if speed_control_type == 'pcq_addresslist':
            errors.append(
                'PCQ no crea una cola por cliente, así que "Colas / Queue accounting" no tiene qué medir. '
                'Use Traffic Flow o cambie el control de velocidad a Colas simples.'
            )
        elif speed_control_type == 'none':
            errors.append(
                'Sin control de velocidad no existen colas que medir. '
                'Use Traffic Flow o active Colas simples.'
            )
        elif speed_control_type == 'dhcp_lease_dynamic':
            warnings.append('Las colas dinámicas de DHCP solo se miden mientras el lease está activo.')

    if traffic_accounting == 'none':
        warnings.append('Sin registro de tráfico no se guardarán mediciones por cliente ni por interfaz.')

    if security_mode == 'ppp_api' and speed_control_type != 'none':
        warnings.append(
            'En modo PPP la velocidad de los clientes PPPoE sale del perfil PPP del plan. '
            'El control de velocidad elegido solo alcanza a clientes con IP estática; '
            'use "PPP + IP estática" si el router los atiende.'
        )

    if uses_ppp and speed_control_type == 'none' and security_mode == 'ppp_static_api':
        warnings.append('Los clientes con IP estática quedarán sin límite de velocidad.')

    return {
        'profile': profile_for(security_mode, traffic_accounting, speed_control_type),
        'valid': not errors,
        'errors': errors,
        'warnings': warnings,
    }
