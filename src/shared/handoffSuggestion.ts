import type { GaugeHealth } from './gauge'

export const HANDOFF_SUGGESTION_COOLDOWN_SEQS = 8

export const HANDOFF_SUGGESTION_MEMORY_LIMIT = 64

export type HandoffSuggestionLevel = 'none' | 'watch' | 'handoff'

export type HandoffSuggestionActiveLevel = Exclude<HandoffSuggestionLevel, 'none'>

export type HandoffSuggestionReason = 'healthy' | 'unknown' | 'pressure' | 'shrink' | 'cooldown' | 'dismissed' | 'unavailable'

export interface HandoffSuggestionMemory {
  active: boolean
  level: HandoffSuggestionActiveLevel
  lastSeq: number | null
  dismissed: boolean
}

export interface HandoffSuggestionDecision {
  active: boolean
  level: HandoffSuggestionLevel
  reason: HandoffSuggestionReason
  cooldownRemaining: number
  memory: HandoffSuggestionMemory | null
}

export interface HandoffSuggestionValue {
  active: boolean
  level: HandoffSuggestionLevel
  reason: HandoffSuggestionReason
  seq: number
  pressurePct: number | null
  shrink: boolean
  cooldownRemaining: number
}

export interface HandoffSuggestionState {
  value: HandoffSuggestionValue
  memory: HandoffSuggestionMemory | null
}

export function handoffSuggestionLevelOf(health: GaugeHealth): HandoffSuggestionLevel {
  return health.level === 'watch' || health.level === 'handoff' ? health.level : 'none'
}

export function handoffSuggestionUnavailable(): HandoffSuggestionValue {
  return {
    active: false,
    level: 'none',
    reason: 'unavailable',
    seq: 0,
    pressurePct: null,
    shrink: false,
    cooldownRemaining: 0,
  }
}

export function evaluateHandoffSuggestion(
  health: GaugeHealth,
  seq: number,
  memory: HandoffSuggestionMemory | null,
  cooldown: number = HANDOFF_SUGGESTION_COOLDOWN_SEQS,
): HandoffSuggestionDecision {
  const level = handoffSuggestionLevelOf(health)
  if (level === 'none') {
    return {
      active: false,
      level: 'none',
      reason: health.level === 'unknown' ? 'unknown' : 'healthy',
      cooldownRemaining: 0,
      memory: null,
    }
  }
  const previous = memory ?? { active: false, level, lastSeq: null, dismissed: false }
  if (previous.active) {
    return {
      active: true,
      level,
      reason: health.shrink ? 'shrink' : 'pressure',
      cooldownRemaining: 0,
      memory: previous.level === level ? previous : { ...previous, level },
    }
  }
  if (previous.lastSeq !== null) {
    const elapsed = Math.max(0, seq - previous.lastSeq)
    if (elapsed < cooldown) {
      return {
        active: false,
        level,
        reason: previous.dismissed ? 'dismissed' : 'cooldown',
        cooldownRemaining: cooldown - elapsed,
        memory: previous,
      }
    }
  }
  return {
    active: true,
    level,
    reason: health.shrink ? 'shrink' : 'pressure',
    cooldownRemaining: 0,
    memory: { active: true, level, lastSeq: seq, dismissed: false },
  }
}

export function dismissHandoffSuggestion(memory: HandoffSuggestionMemory, seq: number): HandoffSuggestionMemory {
  if (!memory.active) return memory
  return { active: false, level: memory.level, lastSeq: seq, dismissed: true }
}

export function handoffSuggestionStateOf(
  health: GaugeHealth,
  seq: number,
  memory: HandoffSuggestionMemory | null,
  cooldown: number = HANDOFF_SUGGESTION_COOLDOWN_SEQS,
): HandoffSuggestionState {
  const decision = evaluateHandoffSuggestion(health, seq, memory, cooldown)
  return {
    value: {
      active: decision.active,
      level: decision.level,
      reason: decision.reason,
      seq,
      pressurePct: health.pressurePct,
      shrink: health.shrink,
      cooldownRemaining: decision.cooldownRemaining,
    },
    memory: decision.memory,
  }
}
