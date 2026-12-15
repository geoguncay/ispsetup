/**
 * Registro de tipos de nodos y aristas personalizados para React Flow.
 * Separado de los archivos de componentes para mantener compatibilidad con React Fast Refresh.
 */
import { TopologyEdge } from './TopologyEdge'
import {
  AccessPointNode,
  ClientGroupNode,
  ClientNode,
  LoadBalancerNode,
  RouterNode,
} from './TopologyNodes'

export const TOPOLOGY_NODE_TYPES = {
  loadBalancer: LoadBalancerNode,
  router: RouterNode,
  accessPoint: AccessPointNode,
  clientGroup: ClientGroupNode,
  client: ClientNode,
}

export const TOPOLOGY_EDGE_TYPES = {
  topology: TopologyEdge,
}
