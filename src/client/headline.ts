import type { ContextBreakdown, ContextPressure, ContextTimeline } from '../shared/types'
import { occupancyOf, occupancyPercent } from '../shared/gauge'
import { anchoredParts, officialParts, type PartsPart } from './categories'
import { reserveGeometry, type ContextReserve } from './reserve'

export { occupancyPercent }

export interface Headline {
  tokens: number
  window?: number
  pct: number | null
  parts: PartsPart[]
  reserve?: ContextReserve
}

export function headlineOf(
  data: ContextTimeline,
  pressure: ContextPressure | null = null,
  breakdown: ContextBreakdown | null = null,
): Headline {
  const occupancy = occupancyOf(data, pressure)
  const parts = anchoredParts(
    officialParts(data.current, breakdown),
    occupancy.occupancyTokens !== null && occupancy.tokens > 0 ? occupancy.tokens : null,
  )
  const reserve = reserveGeometry(occupancy.window, data.maxOutputTokens)
  return { tokens: occupancy.tokens, window: occupancy.window, pct: occupancy.pct, parts, ...reserve !== undefined ? { reserve } : {} }
}
