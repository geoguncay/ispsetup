
export const VALID_BADGE_STATUS = ['online', 'offline', 'tunnel_down', 'degraded', 'no_internet', 'unknown'] as const
export type BadgeStatus = (typeof VALID_BADGE_STATUS)[number]

export function toBadgeStatus(s?: string | null): BadgeStatus {
  return (VALID_BADGE_STATUS as readonly string[]).includes(s ?? '') ? (s as BadgeStatus) : 'unknown'
}
