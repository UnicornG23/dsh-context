import { act, createElement as h, type ReactElement } from 'react'
import assert from 'node:assert/strict'
import { test } from 'vitest'
import { useGaugeThresholds } from '../../src/client/useGaugeThresholds'
import { createContextSettings } from '../../src/client/settings'
import { mount } from './helpers/kit'

test('useGaugeThresholds follows the settings store', async () => {
  const settings = createContextSettings()
  const holder: { thresholds?: ReturnType<typeof useGaugeThresholds> } = {}
  function Probe(): ReactElement {
    holder.thresholds = useGaugeThresholds(settings)
    return h('span', null, 'probe')
  }
  const m = await mount(h(Probe))
  assert.deepEqual(holder.thresholds, { watchPressure: 60, handoffPressure: 80, shrinkRatio: 0.5, minBaseline: 60, streak: 2, baselineWindow: 8 })
  await act(async () => { settings.set('gaugeWatchPressure', 70) })
  assert.equal(holder.thresholds?.watchPressure, 70)
  await act(async () => { settings.set('gaugeHandoffPressure', 65) })
  assert.equal(holder.thresholds?.handoffPressure, 71, 'thresholds read from the store keep handoff above watch')
  await act(async () => { settings.set('gaugeHandoffPressure', 90) })
  assert.equal(holder.thresholds?.handoffPressure, 90)
  await m.unmount()
})
