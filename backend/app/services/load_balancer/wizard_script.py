"""
Script completo del asistente: capa de red (network_builder) + balanceo (script_builder).
Lo comparten la vista previa y la aplicación, para que muestren lo mismo.
"""
from app.schemas.load_balancer import LoadBalancerConfig
from app.services.load_balancer.network_builder import NetworkPlan
from app.services.load_balancer.script_builder import (
    BuiltScript,
    FailoverCheck,
    WanLink,
    build_script,
)


def build_wizard_script(config: LoadBalancerConfig, wan_links: list[WanLink], plan: NetworkPlan) -> BuiltScript:
    """`wan_links` ya trae el gateway de los enlaces DHCP resuelto."""
    return build_script(
        config.algorithm,
        wan_links,
        [lan.effective_interface for lan in config.lans],
        classifier=config.classifier,
        direct_routes=[(r.destination, r.gateway) for r in config.routes],
        failover_check=FailoverCheck(config.failover_interval, tuple(config.dns_servers)),
        network_commands=plan.commands,
    )
