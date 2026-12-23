import assert from 'node:assert/strict'
import { test } from 'vitest'
import type { GaugeHealth } from '../../src/shared/gauge'
import {
  HANDOFF_SUGGESTION_COOLDOWN_SEQS,
  dismissHandoffSuggestion,
  evaluateHandoffSuggestion,
  handoffSuggestionLevelOf,
  handoffSuggestionStateOf,
  handoffSuggestionUnavailable,
  type HandoffSuggestionMemory,
} from '../../src/shared/handoffSuggestion'

function health(level: GaugeHealth['level'], shrink = false): GaugeHealth {
  const pressurePct = level === 'watch' ? 65 : level === 'handoff' ? 70 : null
  const tokens = level === 'watch' ? 420_000 : level === 'handoff' ? 700_000 : null
  return { level, tokens, pressurePct, shrink, baseline: shrink ? 200 : null, recent: shrink ? [40, 45] : [] }
}

function memory(over: Partial<HandoffSuggestionMemory> = {}): HandoffSuggestionMemory {
  return { active: false, level: 'watch', lastSeq: 10, dismissed: false, ...over }
}

test('maps gauge levels to suggestion levels and keeps the cooldown constant', () => {
  assert.equal(HANDOFF_SUGGESTION_COOLDOWN_SEQS, 8)
  assert.equal(handoffSuggestionLevelOf(health('watch')), 'watch')
  assert.equal(handoffSuggestionLevelOf(health('handoff')), 'handoff')
  assert.equal(handoffSuggestionLevelOf(health('healthy')), 'none')
  assert.equal(handoffSuggestionLevelOf(health('unknown')), 'none')
})

test('reports healthy and unknown readings and clears the memory', () => {
  const active = memory({ active: true })
  const healthy = evaluateHandoffSuggestion(health('healthy'), 20, active)
  assert.deepEqual(healthy, { active: false, level: 'none', reason: 'healthy', cooldownRemaining: 0, memory: null })
  const unknown = evaluateHandoffSuggestion(health('unknown'), 20, active)
  assert.deepEqual(unknown, { active: false, level: 'none', reason: 'unknown', cooldownRemaining: 0, memory: null })
})

test('activates a suggestion for watch and handoff readings with their reason', () => {
  const watch = evaluateHandoffSuggestion(health('watch'), 12, null)
  assert.deepEqual(watch, {
    active: true,
    level: 'watch',
    reason: 'pressure',
    cooldownRemaining: 0,
    memory: { active: true, level: 'watch', lastSeq: 12, dismissed: false },
  })
  const pressure = evaluateHandoffSuggestion(health('handoff'), 12, null)
  assert.equal(pressure.active, true)
  assert.equal(pressure.level, 'handoff')
  assert.equal(pressure.reason, 'pressure')
  assert.deepEqual(pressure.memory, { active: true, level: 'handoff', lastSeq: 12, dismissed: false })
  const shrink = evaluateHandoffSuggestion(health('handoff', true), 12, null)
  assert.equal(shrink.reason, 'shrink')
  assert.equal(shrink.active, true)
})

test('keeps an active suggestion and follows level changes without refreshing its seq', () => {
  const watch = memory({ active: true, level: 'watch', lastSeq: 5 })
  const stay = evaluateHandoffSuggestion(health('watch'), 20, watch)
  assert.equal(stay.active, true)
  assert.equal(stay.reason, 'pressure')
  assert.equal(stay.memory, watch)
  const upgrade = evaluateHandoffSuggestion(health('handoff', true), 20, watch)
  assert.equal(upgrade.active, true)
  assert.equal(upgrade.level, 'handoff')
  assert.equal(upgrade.reason, 'shrink')
  assert.deepEqual(upgrade.memory, { ...watch, level: 'handoff' })
  const downgrade = evaluateHandoffSuggestion(health('watch'), 21, memory({ active: true, level: 'handoff', lastSeq: 5 }))
  assert.equal(downgrade.active, true)
  assert.equal(downgrade.level, 'watch')
  assert.deepEqual(downgrade.memory, { active: true, level: 'watch', lastSeq: 5, dismissed: false })
})

test('holds back suggestions during cooldown and distinguishes dismissed from plain cooldown', () => {
  const dismissed = memory({ lastSeq: 10, dismissed: true })
  const held = evaluateHandoffSuggestion(health('watch'), 13, dismissed)
  assert.deepEqual(held, {
    active: false,
    level: 'watch',
    reason: 'dismissed',
    cooldownRemaining: 5,
    memory: dismissed,
  })
  const cooling = evaluateHandoffSuggestion(health('handoff', true), 13, memory({ lastSeq: 10 }))
  assert.deepEqual(cooling, {
    active: false,
    level: 'handoff',
    reason: 'cooldown',
    cooldownRemaining: 5,
    memory: memory({ lastSeq: 10 }),
  })
  const backwards = evaluateHandoffSuggestion(health('watch'), 2, dismissed)
  assert.equal(backwards.active, false)
  assert.equal(backwards.cooldownRemaining, 8)
  const custom = evaluateHandoffSuggestion(health('watch'), 11, dismissed, 4)
  assert.equal(custom.cooldownRemaining, 3)
})

test('re-arms after the cooldown elapses and after an inactive memory without a seq', () => {
  const dismissed = memory({ lastSeq: 10, dismissed: true })
  const ready = evaluateHandoffSuggestion(health('handoff', true), 18, dismissed)
  assert.equal(ready.active, true)
  assert.equal(ready.level, 'handoff')
  assert.equal(ready.reason, 'shrink')
  assert.deepEqual(ready.memory, { active: true, level: 'handoff', lastSeq: 18, dismissed: false })
  const fresh = evaluateHandoffSuggestion(health('watch'), 3, memory({ lastSeq: null }))
  assert.equal(fresh.active, true)
  assert.deepEqual(fresh.memory, { active: true, level: 'watch', lastSeq: 3, dismissed: false })
  const smaller = evaluateHandoffSuggestion(health('watch'), 5, dismissed, 2)
  assert.equal(smaller.active, false)
  assert.equal(smaller.cooldownRemaining, 2)
})

test('dismisses an active memory and restarts its cooldown at the dismissal seq', () => {
  const active = memory({ active: true, level: 'handoff', lastSeq: 3 })
  assert.deepEqual(dismissHandoffSuggestion(active, 9), { active: false, level: 'handoff', lastSeq: 9, dismissed: true })
  const dismissed = dismissHandoffSuggestion(active, 9)
  const held = evaluateHandoffSuggestion(health('handoff'), 12, dismissed)
  assert.equal(held.active, false)
  assert.equal(held.reason, 'dismissed')
  assert.equal(held.cooldownRemaining, 5)
  assert.equal(dismissHandoffSuggestion(dismissed, 12), dismissed)
})

test('builds wire values from the evaluated health and memory', () => {
  const active = handoffSuggestionStateOf(health('handoff', true), 7, null)
  assert.deepEqual(active.value, {
    active: true,
    level: 'handoff',
    reason: 'shrink',
    seq: 7,
    pressurePct: 70,
    shrink: true,
    cooldownRemaining: 0,
  })
  assert.deepEqual(active.memory, { active: true, level: 'handoff', lastSeq: 7, dismissed: false })
  const cooled = handoffSuggestionStateOf(health('watch'), 5, memory({ lastSeq: 0 }), 10)
  assert.deepEqual(cooled.value, {
    active: false,
    level: 'watch',
    reason: 'cooldown',
    seq: 5,
    pressurePct: 65,
    shrink: false,
    cooldownRemaining: 5,
  })
  assert.deepEqual(cooled.memory, memory({ lastSeq: 0 }))
})

test('builds an unavailable value', () => {
  assert.deepEqual(handoffSuggestionUnavailable(), {
    active: false,
    level: 'none',
    reason: 'unavailable',
    seq: 0,
    pressurePct: null,
    shrink: false,
    cooldownRemaining: 0,
  })
})
