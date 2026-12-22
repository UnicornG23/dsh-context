import assert from 'node:assert/strict'
import { test } from 'vitest'
import { contextHealthOf } from '../../src/client/contextHealth'
import { GAUGE_THRESHOLDS } from '../../src/shared/gauge'

test('context health uses the default thresholds and only the recent output window', () => {
  assert.equal(contextHealthOf(60, []).level, 'watch')
  assert.equal(contextHealthOf(80, []).level, 'handoff')
  assert.equal(contextHealthOf(null, []).level, 'unknown')
  const outputs = [
    ...Array.from({ length: 30 }, () => ({ output: 200 })),
    { output: 40 },
    { output: 45 },
    ...Array.from({ length: 21 }, () => ({ output: 200 })),
  ]
  assert.equal(contextHealthOf(70, outputs).shrink, false, 'shrunken outputs outside the window are ignored')
  const recentShrink = [...Array.from({ length: 20 }, () => ({ output: 200 })), { output: 40 }, { output: 45 }]
  const health = contextHealthOf(70, recentShrink)
  assert.equal(health.shrink, true)
  assert.equal(health.level, 'handoff')
  assert.deepEqual(health.recent, [40, 45])
})

test('context health honors configured watch and handoff thresholds', () => {
  const thresholds = { ...GAUGE_THRESHOLDS, watchPressure: 75, handoffPressure: 90 }
  assert.equal(contextHealthOf(70, [], thresholds).level, 'healthy')
  assert.equal(contextHealthOf(75, [], thresholds).level, 'watch')
  assert.equal(contextHealthOf(90, [], thresholds).level, 'handoff')
})
