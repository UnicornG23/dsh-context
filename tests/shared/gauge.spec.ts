import assert from 'node:assert/strict'
import { test } from 'vitest'
import { computeGaugeHealth, GAUGE_THRESHOLDS, gaugeHintText, occupancyOf, occupancyPercent, readAgentSignalMode, shouldInjectGauge } from '../../src/shared/gauge'
import type { ContextTimeline } from '../../src/shared/types'

function occupancyData(input: {
  total?: number
  last?: { prompt?: number; total: number }
  requests?: { prompt?: number; total: number }[]
  contextWindow?: number
} = {}): Pick<ContextTimeline, 'current' | 'last' | 'requests' | 'contextWindow'> {
  const data = {
    current: { total: input.total ?? 0 },
    ...input.last !== undefined ? { last: input.last } : {},
    requests: input.requests ?? [],
    ...input.contextWindow !== undefined ? { contextWindow: input.contextWindow } : {},
  }
  return data as unknown as Pick<ContextTimeline, 'current' | 'last' | 'requests' | 'contextWindow'>
}

test('reports unknown when there is neither occupancy nor output data', () => {
  assert.deepEqual(computeGaugeHealth({}), {
    level: 'unknown', tokens: null, pressurePct: null, shrink: false, baseline: null, recent: [],
  })
  assert.deepEqual(computeGaugeHealth({ tokens: Number.NaN, pressurePct: Number.NaN, outputs: [null, undefined, -1, Number.POSITIVE_INFINITY] }), {
    level: 'unknown', tokens: null, pressurePct: null, shrink: false, baseline: null, recent: [],
  })
})

test('uses token thresholds for watch and handoff', () => {
  assert.equal(computeGaugeHealth({ tokens: 399_999, outputs: [100] }).level, 'healthy')
  assert.equal(computeGaugeHealth({ tokens: 400_000 }).level, 'watch')
  assert.equal(computeGaugeHealth({ tokens: 649_999 }).level, 'watch')
  assert.equal(computeGaugeHealth({ tokens: 650_000 }).level, 'handoff')
  assert.equal(computeGaugeHealth({ tokens: -5, outputs: [10] }).tokens, 0)
})

test('detects two consecutive shrunken outputs against the median baseline', () => {
  const health = computeGaugeHealth({ tokens: 450_000, outputs: [180, 200, 220, 210, 40, 45] })
  assert.equal(health.baseline, 205)
  assert.equal(health.shrink, true)
  assert.equal(health.level, 'handoff')
  assert.deepEqual(health.recent, [40, 45])
})

test('does not flag a single small output, a tiny baseline, or one normal recent output', () => {
  assert.equal(computeGaugeHealth({ tokens: 450_000, outputs: [180, 200, 220, 40] }).shrink, false)
  assert.equal(computeGaugeHealth({ tokens: 450_000, outputs: [20, 40, 10, 10] }).shrink, false)
  assert.equal(computeGaugeHealth({ tokens: 450_000, outputs: [180, 200, 220, 40, 120] }).shrink, false)
  assert.equal(computeGaugeHealth({ tokens: 450_000, outputs: [40, 45] }).baseline, null)
  const belowFloor = computeGaugeHealth({ tokens: 390_000, outputs: [180, 200, 220, 40, 45] })
  assert.equal(belowFloor.shrink, false)
  assert.equal(belowFloor.level, 'healthy')
})

test('injects at watch and handoff pressure, not only on shrunk output', () => {
  const shrink = computeGaugeHealth({ tokens: 450_000, outputs: [180, 200, 220, 40, 45] })
  assert.equal(shrink.level, 'handoff')
  assert.equal(shouldInjectGauge(shrink), true)
  assert.equal(shouldInjectGauge(computeGaugeHealth({ tokens: 390_000, outputs: [180, 200, 220, 40, 45] })), false)
  assert.equal(shouldInjectGauge(computeGaugeHealth({ tokens: 420_000, outputs: [180, 200, 220, 210, 200] })), true)
  assert.equal(shouldInjectGauge(computeGaugeHealth({ tokens: 700_000, outputs: [180, 200, 220, 210, 200] })), true)
})

test('averages even baselines and ignores older samples beyond the window', () => {
  const health = computeGaugeHealth({ tokens: 420_000, outputs: [100000, 100000, 100, 200, 300, 400, 500, 600, 700, 800, 20, 30] })
  assert.equal(health.baseline, 450)
  assert.equal(computeGaugeHealth({ tokens: 420_000, outputs: [100, 200, 10, 10] }).baseline, 150)
  assert.equal(GAUGE_THRESHOLDS.streak, 2)
})

test('builds compact model-facing hint lines', () => {
  const handoff = computeGaugeHealth({ tokens: 450_000, pressurePct: 70.4, outputs: [180, 200, 220, 40, 45] })
  assert.equal(gaugeHintText(handoff), '[gauge] context 450000 tokens (70%) | record a handoff draft with context_handoff_draft, then suggest starting a new session')
  assert.equal(gaugeHintText(computeGaugeHealth({ tokens: 420_000, pressurePct: 40 })), '[gauge] context 420000 tokens (40%) | record a handoff draft with context_handoff_draft before continuing')
  assert.equal(gaugeHintText(computeGaugeHealth({})), '[gauge] context ? tokens (?) | outputs ? tok vs baseline ? | consider summarizing progress or wrapping up soon')
  assert.equal(gaugeHintText(computeGaugeHealth({ tokens: 100_000, outputs: [180, 200, 220, 40, 45] })), '[gauge] context 100000 tokens (?) | outputs 40, 45 tok vs baseline 200 | consider summarizing progress or wrapping up soon')
})

test('derives occupancy from projected, sampled, derived, and current totals', () => {
  assert.equal(occupancyPercent(400, 300), 100)
  assert.equal(occupancyPercent(1, 3), 33.3)
  assert.deepEqual(occupancyOf(occupancyData({ total: 50, contextWindow: 1000 }), { projectedTokens: 300, pressureTokens: 100, contextWindow: 2000 }), {
    tokens: 300, window: 2000, pct: 15, occupancyTokens: 300,
  })
  assert.deepEqual(occupancyOf(occupancyData({ total: 50, contextWindow: 1000 }), { pressureTokens: 200 }), {
    tokens: 200, window: 1000, pct: 20, occupancyTokens: 200,
  })
  assert.deepEqual(occupancyOf(occupancyData({ total: 200, last: { prompt: 300, total: 100 }, contextWindow: 1000 })), {
    tokens: 400, window: 1000, pct: 40, occupancyTokens: 400,
  })
  assert.deepEqual(occupancyOf(occupancyData({ total: 500, requests: [{ prompt: 500, total: 400 }], contextWindow: 1000 })), {
    tokens: 600, window: 1000, pct: 60, occupancyTokens: 600,
  })
  assert.deepEqual(occupancyOf(occupancyData({ total: 200, contextWindow: 0 })), {
    tokens: 200, window: 0, pct: null, occupancyTokens: null,
  })
  assert.deepEqual(occupancyOf(occupancyData({ total: 100, last: { total: 50 } }), {}), {
    tokens: 100, window: undefined, pct: null, occupancyTokens: null,
  })
})

test('reads volatile or plain agent signal modes safely', () => {
  assert.equal(readAgentSignalMode('off'), 'off')
  assert.equal(readAgentSignalMode('tool-only'), 'tool-only')
  assert.equal(readAgentSignalMode('event-opt-in'), 'event-opt-in')
  assert.equal(readAgentSignalMode({ get: () => 'off' }), 'off')
  assert.equal(readAgentSignalMode({ get: () => { throw new Error('gone') } }), 'tool-only')
  assert.equal(readAgentSignalMode('bogus'), 'tool-only')
  assert.equal(readAgentSignalMode(undefined), 'tool-only')
  assert.equal(readAgentSignalMode(null), 'tool-only')
  assert.equal(readAgentSignalMode({ value: 'off' }), 'tool-only')
})
