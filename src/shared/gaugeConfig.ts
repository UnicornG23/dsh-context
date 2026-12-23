import { GAUGE_THRESHOLDS, readConfigValue, type GaugeThresholds } from './gauge'
import { HANDOFF_SUGGESTION_COOLDOWN_SEQS } from './handoffSuggestion'

export interface GaugeSettings {
  watchTokens: number
  handoffTokens: number
  suggestionCooldownSeqs: number
  eventCooldownSeqs: number
}

export const GAUGE_CONFIG_LIMITS = {
  gaugeWatchTokens: { min: 1, max: 9_999_999 },
  gaugeHandoffTokens: { min: 2, max: 10_000_000 },
  gaugeSuggestionCooldownSeqs: { min: 0, max: 10_000 },
  gaugeEventCooldownSeqs: { min: 0, max: 10_000 },
} as const

export type GaugeConfigKey = keyof typeof GAUGE_CONFIG_LIMITS

export const DEFAULT_GAUGE_SETTINGS: GaugeSettings = {
  watchTokens: GAUGE_THRESHOLDS.watchTokens,
  handoffTokens: GAUGE_THRESHOLDS.handoffTokens,
  suggestionCooldownSeqs: HANDOFF_SUGGESTION_COOLDOWN_SEQS,
  eventCooldownSeqs: 8,
}

export function clampInteger(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)))
}

export function gaugeIntegerOf(key: GaugeConfigKey, value: unknown): number | undefined {
  const raw = readConfigValue(value)
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined
  const limit = GAUGE_CONFIG_LIMITS[key]
  return clampInteger(raw, limit.min, limit.max)
}

function integerOr(key: GaugeConfigKey, value: unknown, fallback: number): number {
  return gaugeIntegerOf(key, value) ?? fallback
}

export function readGaugeSettings(value: unknown): GaugeSettings {
  const config = value !== null && typeof value === 'object' ? value as Record<string, unknown> : {}
  const watchTokens = integerOr('gaugeWatchTokens', config.gaugeWatchTokens, DEFAULT_GAUGE_SETTINGS.watchTokens)
  const handoffTokens = Math.max(
    integerOr('gaugeHandoffTokens', config.gaugeHandoffTokens, DEFAULT_GAUGE_SETTINGS.handoffTokens),
    watchTokens + 1,
  )
  return {
    watchTokens,
    handoffTokens,
    suggestionCooldownSeqs: integerOr(
      'gaugeSuggestionCooldownSeqs',
      config.gaugeSuggestionCooldownSeqs,
      DEFAULT_GAUGE_SETTINGS.suggestionCooldownSeqs,
    ),
    eventCooldownSeqs: integerOr(
      'gaugeEventCooldownSeqs',
      config.gaugeEventCooldownSeqs,
      DEFAULT_GAUGE_SETTINGS.eventCooldownSeqs,
    ),
  }
}

export function gaugeThresholdsOf(settings: GaugeSettings): GaugeThresholds {
  const watchLimit = GAUGE_CONFIG_LIMITS.gaugeWatchTokens
  const handoffLimit = GAUGE_CONFIG_LIMITS.gaugeHandoffTokens
  const watchTokens = clampInteger(settings.watchTokens, watchLimit.min, watchLimit.max)
  const handoffTokens = Math.max(
    clampInteger(settings.handoffTokens, handoffLimit.min, handoffLimit.max),
    watchTokens + 1,
  )
  return { ...GAUGE_THRESHOLDS, watchTokens, handoffTokens }
}
