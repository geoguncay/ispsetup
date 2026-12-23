/**
 * Tipos públicos de la exportación KMZ.
 */
import { type SnapshotSite } from '../../types'
import type { FilteredTopology } from '../filterSnapshot'
import { type ElevationFetcher, type LinkRfAnalysis } from '../kmzRfProfile'

export type TerrainLosScope = 'ptp' | 'all_rf'

export interface KmzExportOptions {
  includeSectors: boolean
  includeLinks: boolean
  includeClients: boolean
  includeSites: boolean
  include3dTowers: boolean
  includeTerrainLos: boolean
  includeFresnel3d: boolean
  terrainLosScope: TerrainLosScope
  defaultApHeightM: number
  defaultClientHeightM: number
}

export interface KmzExportInput {
  title: string
  subtitle?: string
  companyName: string
  statsSummary?: string
  filtered: FilteredTopology
  sites: SnapshotSite[]
  options: KmzExportOptions
  /** Resultados RF ya calculados (usado internamente por `generateKmzBlob` o tests). */
  rfAnalyses?: Map<string, LinkRfAnalysis>
  /** Nombres de PNGs de perfil realmente embebidos en el ZIP. */
  embeddedProfiles?: Set<string>
  /** Permite inyectar un proveedor de elevación distinto en pruebas. */
  elevationFetcher?: ElevationFetcher
  /** Callback de progreso mientras se analizan elevaciones y gráficas de enlaces. */
  onProgress?: (stage: string) => void
}

export interface KmzExportCounts {
  sites: number
  loadBalancers: number
  routers: number
  aps: number
  ptpAps: number
  sectors: number
  clients: number
  links: number
  rfAnalyzedLinks: number
  totalPlacemarks: number
  skippedWithoutCoords: number
}
