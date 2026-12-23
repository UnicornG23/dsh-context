import type { AgentSignalMode, ContextPressure, ContextTimeline } from './types'

export type GaugeHealthLevel = 'unknown' | 'healthy' | 'watch' | 'handoff'

export interface GaugeThresholds {
  watchTokens: number
  handoffTokens: number
  shrinkRatio: number
  minBaseline: number
  streak: number
  baselineWindow: number
}

export const GAUGE_THRESHOLDS: GaugeThresholds = {
  watchTokens: 400_000,
  handoffTokens: 650_000,
  shrinkRatio: 0.5,
  minBaseline: 60,
  streak: 2,
  baselineWindow: 8,
}

export interface GaugeHealth {
  level: GaugeHealthLevel
  tokens: number | null
  pressurePct: number | null
  shrink: boolean
  baseline: number | null
  recent: number[]
}

export interface OccupancyReading {
  tokens: number
  window?: number
  pct: number | null
  occupancyTokens: number | null
}

export function occupancyPercent(tokens: number, window: number): number {
  return Math.min(100, Math.round(tokens / window * 1000) / 10)
}

export function occupancyOf(
  data: Pick<ContextTimeline, 'current' | 'last' | 'requests' | 'contextWindow'>,
  pressure: ContextPressure | null = null,
): OccupancyReading {
  const projected = pressure !== null && typeof pressure.projectedTokens === 'number'
    ? pressure.projectedTokens
    : undefined
  const sampled = pressure !== null && typeof pressure.pressureTokens === 'number'
    ? pressure.pressureTokens
    : undefined
  const lastRequest = data.requests.length > 0 ? data.requests[data.requests.length - 1] : null
  const anchor = data.last ?? lastRequest
  const derived = anchor !== null && typeof anchor.prompt === 'number'
    ? anchor.prompt + (data.current.total - anchor.total)
    : undefined
  const occupancyTokens = projected ?? sampled ?? derived ?? null
  const window = pressure !== null && typeof pressure.contextWindow === 'number'
    ? pressure.contextWindow
    : data.contextWindow
  const tokens = occupancyTokens ?? data.current.total
  const pct = window !== undefined && window > 0 ? occupancyPercent(tokens, window) : null
  return { tokens, window, pct, occupancyTokens }
}

function medianOf(values: readonly number[]): number {
  const sorted = [...values].sort((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle]
}

export function computeGaugeHealth(
  input: { tokens?: number | null; pressurePct?: number | null; outputs?: readonly (number | null | undefined)[] },
  thresholds: GaugeThresholds = GAUGE_THRESHOLDS,
): GaugeHealth {
  const outputs = (input.outputs ?? []).filter(
    (value): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0,
  )
  const pressurePct = typeof input.pressurePct === 'number' && Number.isFinite(input.pressurePct)
    ? Math.max(0, input.pressurePct)
    : null
  const tokens = typeof input.tokens === 'number' && Number.isFinite(input.tokens)
    ? Math.max(0, input.tokens)
    : null
  const recent = outputs.slice(-thresholds.streak)
  const prior = outputs.slice(0, Math.max(0, outputs.length - thresholds.streak)).slice(-thresholds.baselineWindow)
  let baseline: number | null = null
  let shrink = false
  if (recent.length === thresholds.streak && prior.length > 0) {
    const base = medianOf(prior)
    baseline = base
    shrink = tokens !== null && tokens >= thresholds.watchTokens
      && base >= thresholds.minBaseline && recent.every(value => value <= base * thresholds.shrinkRatio)
  }
  let level: GaugeHealthLevel = 'healthy'
  if ((tokens === null || tokens === 0) && pressurePct === null && outputs.length === 0) level = 'unknown'
  else if (tokens !== null && tokens >= thresholds.handoffTokens || shrink) level = 'handoff'
  else if (tokens !== null && tokens >= thresholds.watchTokens) level = 'watch'
  return { level, tokens, pressurePct, shrink, baseline, recent }
}

export function shouldInjectGauge(health: GaugeHealth): boolean {
  return health.level === 'watch' || health.level === 'handoff'
}

export function gaugeHintText(health: GaugeHealth): string {
  const tokens = health.tokens === null ? '?' : String(Math.round(health.tokens))
  const pct = health.pressurePct === null ? '?' : `${String(Math.round(health.pressurePct))}%`
  if (health.level === 'handoff') return `[gauge] context ${tokens} tokens (${pct}) | record a handoff draft with context_handoff_draft, then suggest starting a new session`
  if (health.level === 'watch') return `[gauge] context ${tokens} tokens (${pct}) | record a handoff draft with context_handoff_draft before continuing`
  const recent = health.recent.length > 0 ? health.recent.map(value => Math.round(value)).join(', ') : '?'
  const baseline = health.baseline === null ? '?' : String(Math.round(health.baseline))
  return `[gauge] context ${tokens} tokens (${pct}) | outputs ${recent} tok vs baseline ${baseline} | consider summarizing progress or wrapping up soon`
}

export function readConfigValue(value: unknown): unknown {
  if (value !== null && typeof value === 'object' && typeof (value as { get?: unknown }).get === 'function') {
    try {
      return (value as { get: () => unknown }).get()
    } catch {
      return undefined
    }
  }
  return value
}

export function readAgentSignalMode(value: unknown): AgentSignalMode {
  const raw = readConfigValue(value)
  return raw === 'off' || raw === 'tool-only' || raw === 'event-opt-in' ? raw : 'tool-only'
}
