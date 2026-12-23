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
  assert.deepEqual(holder.thresholds, { watchTokens: 400_000, handoffTokens: 650_000, shrinkRatio: 0.5, minBaseline: 60, streak: 2, baselineWindow: 8 })
  await act(async () => { settings.set('gaugeWatchTokens', 500_000) })
  assert.equal(holder.thresholds?.watchTokens, 500_000)
  await act(async () => { settings.set('gaugeHandoffTokens', 450_000) })
  assert.equal(holder.thresholds?.handoffTokens, 500_001, 'thresholds read from the store keep handoff above watch')
  await act(async () => { settings.set('gaugeHandoffTokens', 700_000) })
  assert.equal(holder.thresholds?.handoffTokens, 700_000)
  await m.unmount()
})
