import assert from 'node:assert/strict'
import { test } from 'vitest'
import { GAUGE_THRESHOLDS } from '../../src/shared/gauge'
import { DEFAULT_GAUGE_SETTINGS, gaugeThresholdsOf, readGaugeSettings } from '../../src/shared/gaugeConfig'

test('defaults hold when config values are absent or not objects', () => {
  assert.deepEqual(DEFAULT_GAUGE_SETTINGS, { watchPressure: 60, handoffPressure: 80, suggestionCooldownSeqs: 8, eventCooldownSeqs: 8 })
  assert.deepEqual(readGaugeSettings(undefined), DEFAULT_GAUGE_SETTINGS)
  assert.deepEqual(readGaugeSettings(null), DEFAULT_GAUGE_SETTINGS)
  assert.deepEqual(readGaugeSettings(42), DEFAULT_GAUGE_SETTINGS)
  assert.deepEqual(readGaugeSettings({}), DEFAULT_GAUGE_SETTINGS)
})

test('reads plain and volatile values, rounds, and clamps each range', () => {
  assert.deepEqual(readGaugeSettings({
    gaugeWatchPressure: 70.4,
    gaugeHandoffPressure: 90.6,
    gaugeSuggestionCooldownSeqs: 12.4,
    gaugeEventCooldownSeqs: 3.6,
  }), { watchPressure: 70, handoffPressure: 91, suggestionCooldownSeqs: 12, eventCooldownSeqs: 4 })
  assert.deepEqual(readGaugeSettings({
    gaugeWatchPressure: { get: () => 50 },
    gaugeHandoffPressure: { get: () => 85 },
    gaugeSuggestionCooldownSeqs: { get: () => 0 },
    gaugeEventCooldownSeqs: { get: () => 10_000 },
  }), { watchPressure: 50, handoffPressure: 85, suggestionCooldownSeqs: 0, eventCooldownSeqs: 10_000 })
  assert.deepEqual(readGaugeSettings({
    gaugeWatchPressure: 0,
    gaugeHandoffPressure: 1,
    gaugeSuggestionCooldownSeqs: -5,
    gaugeEventCooldownSeqs: 99_999,
  }), { watchPressure: 1, handoffPressure: 2, suggestionCooldownSeqs: 0, eventCooldownSeqs: 10_000 })
  assert.deepEqual(readGaugeSettings({ gaugeWatchPressure: 200, gaugeHandoffPressure: 200 }), {
    watchPressure: 99,
    handoffPressure: 100,
    suggestionCooldownSeqs: 8,
    eventCooldownSeqs: 8,
  })
})

test('handoff stays at least one point above watch', () => {
  assert.deepEqual(readGaugeSettings({ gaugeWatchPressure: 90, gaugeHandoffPressure: 80 }), {
    watchPressure: 90,
    handoffPressure: 91,
    suggestionCooldownSeqs: 8,
    eventCooldownSeqs: 8,
  })
  assert.deepEqual(readGaugeSettings({ gaugeWatchPressure: 99, gaugeHandoffPressure: 2 }), {
    watchPressure: 99,
    handoffPressure: 100,
    suggestionCooldownSeqs: 8,
    eventCooldownSeqs: 8,
  })
})

test('invalid or throwing values fall back to defaults', () => {
  assert.deepEqual(readGaugeSettings({
    gaugeWatchPressure: '70',
    gaugeHandoffPressure: Number.NaN,
    gaugeSuggestionCooldownSeqs: Number.POSITIVE_INFINITY,
    gaugeEventCooldownSeqs: null,
  }), DEFAULT_GAUGE_SETTINGS)
  assert.deepEqual(readGaugeSettings({
    gaugeWatchPressure: { get: () => { throw new Error('gone') } },
    gaugeHandoffPressure: { get: 42 },
  }), DEFAULT_GAUGE_SETTINGS)
  assert.deepEqual(readGaugeSettings({ gaugeSuggestionCooldownSeqs: { value: 5 } }), DEFAULT_GAUGE_SETTINGS)
})

test('thresholds copy the configurable percentages and keep the shrink thresholds', () => {
  const thresholds = gaugeThresholdsOf({ watchPressure: 70, handoffPressure: 85, suggestionCooldownSeqs: 12, eventCooldownSeqs: 16 })
  assert.deepEqual(thresholds, { ...GAUGE_THRESHOLDS, watchPressure: 70, handoffPressure: 85 })
  assert.deepEqual(
    gaugeThresholdsOf({ watchPressure: 200, handoffPressure: 2, suggestionCooldownSeqs: 0, eventCooldownSeqs: 0 }),
    { ...GAUGE_THRESHOLDS, watchPressure: 99, handoffPressure: 100 },
    'direct settings are clamped and keep handoff above watch',
  )
})
