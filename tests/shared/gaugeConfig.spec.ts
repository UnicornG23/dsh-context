import assert from 'node:assert/strict'
import { test } from 'vitest'
import { GAUGE_THRESHOLDS } from '../../src/shared/gauge'
import { DEFAULT_GAUGE_SETTINGS, gaugeThresholdsOf, readGaugeSettings } from '../../src/shared/gaugeConfig'

test('defaults hold when config values are absent or not objects', () => {
  assert.deepEqual(DEFAULT_GAUGE_SETTINGS, { watchTokens: 400_000, handoffTokens: 650_000, suggestionCooldownSeqs: 8, eventCooldownSeqs: 8 })
  assert.deepEqual(readGaugeSettings(undefined), DEFAULT_GAUGE_SETTINGS)
  assert.deepEqual(readGaugeSettings(null), DEFAULT_GAUGE_SETTINGS)
  assert.deepEqual(readGaugeSettings(42), DEFAULT_GAUGE_SETTINGS)
  assert.deepEqual(readGaugeSettings({}), DEFAULT_GAUGE_SETTINGS)
})

test('reads plain and volatile values, rounds, and clamps each range', () => {
  assert.deepEqual(readGaugeSettings({
    gaugeWatchTokens: 410_000.4,
    gaugeHandoffTokens: 660_000.6,
    gaugeSuggestionCooldownSeqs: 12.4,
    gaugeEventCooldownSeqs: 3.6,
  }), { watchTokens: 410_000, handoffTokens: 660_001, suggestionCooldownSeqs: 12, eventCooldownSeqs: 4 })
  assert.deepEqual(readGaugeSettings({
    gaugeWatchTokens: { get: () => 500_000 },
    gaugeHandoffTokens: { get: () => 850_000 },
    gaugeSuggestionCooldownSeqs: { get: () => 0 },
    gaugeEventCooldownSeqs: { get: () => 10_000 },
  }), { watchTokens: 500_000, handoffTokens: 850_000, suggestionCooldownSeqs: 0, eventCooldownSeqs: 10_000 })
  assert.deepEqual(readGaugeSettings({
    gaugeWatchTokens: 0,
    gaugeHandoffTokens: 1,
    gaugeSuggestionCooldownSeqs: -5,
    gaugeEventCooldownSeqs: 99_999,
  }), { watchTokens: 1, handoffTokens: 2, suggestionCooldownSeqs: 0, eventCooldownSeqs: 10_000 })
  assert.deepEqual(readGaugeSettings({ gaugeWatchTokens: 200_000_000, gaugeHandoffTokens: 200_000_000 }), {
    watchTokens: 9_999_999,
    handoffTokens: 10_000_000,
    suggestionCooldownSeqs: 8,
    eventCooldownSeqs: 8,
  })
})

test('handoff stays at least one token above watch', () => {
  assert.deepEqual(readGaugeSettings({ gaugeWatchTokens: 900_000, gaugeHandoffTokens: 800_000 }), {
    watchTokens: 900_000,
    handoffTokens: 900_001,
    suggestionCooldownSeqs: 8,
    eventCooldownSeqs: 8,
  })
  assert.deepEqual(readGaugeSettings({ gaugeWatchTokens: 9_999_999, gaugeHandoffTokens: 2 }), {
    watchTokens: 9_999_999,
    handoffTokens: 10_000_000,
    suggestionCooldownSeqs: 8,
    eventCooldownSeqs: 8,
  })
})

test('invalid or throwing values fall back to defaults', () => {
  assert.deepEqual(readGaugeSettings({
    gaugeWatchTokens: '70',
    gaugeHandoffTokens: Number.NaN,
    gaugeSuggestionCooldownSeqs: Number.POSITIVE_INFINITY,
    gaugeEventCooldownSeqs: null,
  }), DEFAULT_GAUGE_SETTINGS)
  assert.deepEqual(readGaugeSettings({
    gaugeWatchTokens: { get: () => { throw new Error('gone') } },
    gaugeHandoffTokens: { get: 42 },
  }), DEFAULT_GAUGE_SETTINGS)
  assert.deepEqual(readGaugeSettings({ gaugeSuggestionCooldownSeqs: { value: 5 } }), DEFAULT_GAUGE_SETTINGS)
})

test('thresholds copy the configurable token counts and keep the shrink thresholds', () => {
  const thresholds = gaugeThresholdsOf({ watchTokens: 500_000, handoffTokens: 700_000, suggestionCooldownSeqs: 12, eventCooldownSeqs: 16 })
  assert.deepEqual(thresholds, { ...GAUGE_THRESHOLDS, watchTokens: 500_000, handoffTokens: 700_000 })
  assert.deepEqual(
    gaugeThresholdsOf({ watchTokens: 20_000_000, handoffTokens: 2, suggestionCooldownSeqs: 0, eventCooldownSeqs: 0 }),
    { ...GAUGE_THRESHOLDS, watchTokens: 9_999_999, handoffTokens: 10_000_000 },
    'direct settings are clamped and keep handoff above watch',
  )
})
