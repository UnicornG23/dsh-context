import { GAUGE_THRESHOLDS, readConfigValue, type GaugeThresholds } from './gauge'
import { HANDOFF_SUGGESTION_COOLDOWN_SEQS } from './handoffSuggestion'

export interface GaugeSettings {
  watchPressure: number
  handoffPressure: number
  suggestionCooldownSeqs: number
  eventCooldownSeqs: number
}

export const GAUGE_CONFIG_LIMITS = {
  gaugeWatchPressure: { min: 1, max: 99 },
  gaugeHandoffPressure: { min: 2, max: 100 },
  gaugeSuggestionCooldownSeqs: { min: 0, max: 10_000 },
  gaugeEventCooldownSeqs: { min: 0, max: 10_000 },
} as const

export type GaugeConfigKey = keyof typeof GAUGE_CONFIG_LIMITS

export const DEFAULT_GAUGE_SETTINGS: GaugeSettings = {
  watchPressure: GAUGE_THRESHOLDS.watchPressure,
  handoffPressure: GAUGE_THRESHOLDS.handoffPressure,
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
  const watchPressure = integerOr('gaugeWatchPressure', config.gaugeWatchPressure, DEFAULT_GAUGE_SETTINGS.watchPressure)
  const handoffPressure = Math.max(
    integerOr('gaugeHandoffPressure', config.gaugeHandoffPressure, DEFAULT_GAUGE_SETTINGS.handoffPressure),
    watchPressure + 1,
  )
  return {
    watchPressure,
    handoffPressure,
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
  const watchLimit = GAUGE_CONFIG_LIMITS.gaugeWatchPressure
  const handoffLimit = GAUGE_CONFIG_LIMITS.gaugeHandoffPressure
  const watchPressure = clampInteger(settings.watchPressure, watchLimit.min, watchLimit.max)
  const handoffPressure = Math.max(
    clampInteger(settings.handoffPressure, handoffLimit.min, handoffLimit.max),
    watchPressure + 1,
  )
  return { ...GAUGE_THRESHOLDS, watchPressure, handoffPressure }
}
