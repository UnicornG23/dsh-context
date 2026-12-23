import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, test } from 'vitest'
import {
  NOW,
  armed,
  cleanupHandoffDirs,
  markdown,
  observationOf,
  tempDir,
  valueOf,
  type Armed,
} from './helpers/handoffRoute'
import type { HandoffRouteOptions } from '../../src/host/handoff'
import { createSuggestionMemoryStore } from '../../src/host/suggestionStore'
import type { HandoffSuggestionMemory } from '../../src/shared/handoffSuggestion'

afterEach(cleanupHandoffDirs)
function assistantEvent(outputTokens: number): Record<string, unknown> {
  return {
    type: 'assistant/message',
    data: {
      usage: { outputTokens },
      message: { content: [{ type: 'text', text: 'status' }] },
    },
  }
}

function unavailableSuggestion(): Record<string, unknown> {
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

describe('handoff route: suggestions', () => {
  const steady = [assistantEvent(200), assistantEvent(200)]

  function suggestionRoute(options: {
    session?: unknown
    sessions?: unknown
    meter?: unknown
    config?: HandoffRouteOptions['config']
    store?: HandoffRouteOptions['suggestionMemoryStore']
  } = {}): Armed {
    const session = 'session' in options ? options.session : {
      seq: 10,
      header: {},
      snapshotEvents: () => steady,
    }
    const serviceGetters: Record<string, () => unknown> = {
      sessions: () => options.sessions ?? { get: (id: string) => id === 'sess-1' ? session : undefined },
      tokenMeter: () => options.meter ?? { contextPressure: () => ({ pressureTokens: 650_000, contextWindow: 1_000_000 }) },
    }
    return armed(() => Promise.resolve(null), {
      config: options.config ?? { gaugeWatchTokens: 600_000, gaugeHandoffTokens: 800_000 },
      ...options.store === undefined ? {} : { suggestionMemoryStore: options.store },
    }, serviceGetters)
  }

  test('suggests a watch checkpoint and upgrades to shrink handoff while active', async () => {
    const events = [...steady]
    let seq = 10
    let pressureTokens = 650_000
    const session = {
      get seq() { return seq },
      header: {},
      snapshotEvents: () => events,
    }
    const h = suggestionRoute({
      session,
      meter: { contextPressure: () => ({ pressureTokens, contextWindow: 1_000_000 }) },
    })
    const watch = valueOf(await h.call({ action: 'suggestion', sessionId: 'sess-1' }))
    assert.deepEqual(watch, {
      active: true,
      level: 'watch',
      reason: 'pressure',
      seq: 10,
      pressurePct: 65,
      shrink: false,
      cooldownRemaining: 0,
    })
    events.push(assistantEvent(200), assistantEvent(200))
    seq = 11
    const stillWatch = valueOf(await h.call({ action: 'suggestion', sessionId: 'sess-1' }))
    assert.equal(stillWatch.active, true)
    assert.equal(stillWatch.level, 'watch')
    assert.equal(stillWatch.shrink, false)
    events.push(assistantEvent(40), assistantEvent(45))
    seq = 12
    pressureTokens = 700_000
    const upgraded = valueOf(await h.call({ action: 'suggestion', sessionId: 'sess-1' }))
    assert.equal(upgraded.active, true)
    assert.equal(upgraded.level, 'handoff')
    assert.equal(upgraded.reason, 'shrink')
    assert.equal(upgraded.seq, 12)
    assert.equal(upgraded.pressurePct, 70)
    assert.equal(upgraded.shrink, true)
    const repeat = valueOf(await h.call({ action: 'suggestion', sessionId: 'sess-1' }))
    assert.equal(repeat.active, true)
    assert.equal(repeat.level, 'handoff')
    assert.equal(repeat.reason, 'shrink')
  })

  test('dismisses with a seq cooldown, re-arms afterwards, and resets after recovery', async () => {
    const events = [assistantEvent(200), assistantEvent(200), assistantEvent(40), assistantEvent(45)]
    let seq = 20
    let pressureTokens = 700_000_000
    const session = {
      get seq() { return seq },
      header: {},
      snapshotEvents: () => events,
    }
    const h = suggestionRoute({
      session,
      meter: { contextPressure: () => ({ pressureTokens, contextWindow: 1_000_000 }) },
    })
    const first = valueOf(await h.call({ action: 'suggestion', sessionId: 'sess-1' }))
    assert.equal(first.active, true)
    const dismissed = valueOf(await h.call({ action: 'dismiss', sessionId: 'sess-1' }))
    assert.equal(dismissed.active, false)
    assert.equal(dismissed.level, 'handoff')
    assert.equal(dismissed.reason, 'dismissed')
    assert.equal(dismissed.seq, 20)
    assert.equal(dismissed.cooldownRemaining, 8)
    seq = 22
    const cooling = valueOf(await h.call({ action: 'suggestion', sessionId: 'sess-1' }))
    assert.equal(cooling.active, false)
    assert.equal(cooling.reason, 'dismissed')
    assert.equal(cooling.cooldownRemaining, 6)
    const dismissedAgain = valueOf(await h.call({ action: 'dismiss', sessionId: 'sess-1' }))
    assert.equal(dismissedAgain.active, false)
    assert.equal(dismissedAgain.reason, 'dismissed')
    assert.equal(dismissedAgain.cooldownRemaining, 6)
    seq = 27
    const held = valueOf(await h.call({ action: 'suggestion', sessionId: 'sess-1' }))
    assert.equal(held.active, false)
    assert.equal(held.reason, 'dismissed')
    assert.equal(held.cooldownRemaining, 1)
    seq = 28
    const ready = valueOf(await h.call({ action: 'suggestion', sessionId: 'sess-1' }))
    assert.equal(ready.active, true)
    assert.equal(ready.level, 'handoff')
    assert.equal(ready.reason, 'shrink')
    assert.equal(ready.cooldownRemaining, 0)
    pressureTokens = 500_000
    const healthy = valueOf(await h.call({ action: 'suggestion', sessionId: 'sess-1' }))
    assert.deepEqual(healthy, {
      active: false,
      level: 'none',
      reason: 'healthy',
      seq: 28,
      pressurePct: 50,
      shrink: false,
      cooldownRemaining: 0,
    })
    const dismissedHealthy = valueOf(await h.call({ action: 'dismiss', sessionId: 'sess-1' }))
    assert.equal(dismissedHealthy.reason, 'healthy')
    pressureTokens = 700_000
    const again = valueOf(await h.call({ action: 'suggestion', sessionId: 'sess-1' }))
    assert.equal(again.active, true)
    assert.equal(again.reason, 'shrink')
    const unknown = suggestionRoute({
      session: { seq: 3, header: {}, snapshotEvents: () => [] },
      meter: { contextPressure: () => null },
    })
    const unknownValue = valueOf(await unknown.call({ action: 'suggestion', sessionId: 'sess-1' }))
    assert.equal(unknownValue.active, false)
    assert.equal(unknownValue.level, 'none')
    assert.equal(unknownValue.reason, 'unknown')
    assert.equal(unknownValue.seq, 3)
  })

  test('honors configured thresholds and suggestion cooldown', async () => {
    const highThresholds = suggestionRoute({
      session: { seq: 30, header: {}, snapshotEvents: () => steady },
      meter: { contextPressure: () => ({ pressureTokens: 650_000, contextWindow: 1_000_000 }) },
      config: { gaugeWatchTokens: 700_000, gaugeHandoffTokens: 900_000 },
    })
    const below = valueOf(await highThresholds.call({ action: 'suggestion', sessionId: 'sess-1' }))
    assert.equal(below.active, false)
    assert.equal(below.level, 'none')
    assert.equal(below.reason, 'healthy')

    const session = { seq: 30, header: {}, snapshotEvents: () => steady }
    const longCooldown = suggestionRoute({
      session,
      meter: { contextPressure: () => ({ pressureTokens: 650_000, contextWindow: 1_000_000 }) },
      config: { gaugeWatchTokens: 600_000, gaugeHandoffTokens: 800_000, gaugeSuggestionCooldownSeqs: 20 },
    })
    const shown = valueOf(await longCooldown.call({ action: 'suggestion', sessionId: 'sess-1' }))
    assert.equal(shown.active, true)
    const dismissed = valueOf(await longCooldown.call({ action: 'dismiss', sessionId: 'sess-1' }))
    assert.equal(dismissed.cooldownRemaining, 20)
    session.seq = 49
    const cooling = valueOf(await longCooldown.call({ action: 'suggestion', sessionId: 'sess-1' }))
    assert.equal(cooling.active, false)
    assert.equal(cooling.reason, 'dismissed')
    assert.equal(cooling.cooldownRemaining, 1)
    session.seq = 50
    const ready = valueOf(await longCooldown.call({ action: 'suggestion', sessionId: 'sess-1' }))
    assert.equal(ready.active, true)
  })

  test('loads persisted suggestion memory and saves every memory change', async () => {
    const saved: [string, HandoffSuggestionMemory][][] = []
    const store = {
      load: (): [string, HandoffSuggestionMemory][] => [['sess-1', { active: false, level: 'watch', lastSeq: 10, dismissed: true }]],
      save: (entries: readonly [string, HandoffSuggestionMemory][]) => {
        saved.push(entries.map(([id, memory]) => [id, memory] as [string, HandoffSuggestionMemory]))
      },
    }
    let seq = 12
    let pressureTokens = 650_000
    const session = {
      get seq() { return seq },
      header: {},
      snapshotEvents: () => steady,
    }
    const h = suggestionRoute({
      session,
      meter: { contextPressure: () => ({ pressureTokens, contextWindow: 1_000_000 }) },
      store,
    })
    const cooling = valueOf(await h.call({ action: 'suggestion', sessionId: 'sess-1' }))
    assert.equal(cooling.active, false)
    assert.equal(cooling.reason, 'dismissed')
    assert.equal(cooling.cooldownRemaining, 6)
    seq = 18
    const ready = valueOf(await h.call({ action: 'suggestion', sessionId: 'sess-1' }))
    assert.equal(ready.active, true)
    assert.deepEqual(saved, [[['sess-1', { active: true, level: 'watch', lastSeq: 18, dismissed: false }]]])
    const dismissed = valueOf(await h.call({ action: 'dismiss', sessionId: 'sess-1' }))
    assert.equal(dismissed.active, false)
    assert.equal(dismissed.reason, 'dismissed')
    assert.deepEqual(saved[saved.length - 1], [['sess-1', { active: false, level: 'watch', lastSeq: 18, dismissed: true }]])
    seq = 19
    pressureTokens = 400_000
    const healthy = valueOf(await h.call({ action: 'suggestion', sessionId: 'sess-1' }))
    assert.equal(healthy.reason, 'healthy')
    assert.deepEqual(saved[saved.length - 1], [], 'recovery clears the persisted memory')
  })

  test('tolerates suggestion store load and save failures', async () => {
    const loadFails = suggestionRoute({
      session: { seq: 10, header: {}, snapshotEvents: () => steady },
      meter: { contextPressure: () => ({ pressureTokens: 650_000, contextWindow: 1_000_000 }) },
      store: { load: () => { throw new Error('load failed') }, save: () => {} },
    })
    assert.equal(valueOf(await loadFails.call({ action: 'suggestion', sessionId: 'sess-1' })).active, true)
    const saveFails = suggestionRoute({
      session: { seq: 10, header: {}, snapshotEvents: () => steady },
      meter: { contextPressure: () => ({ pressureTokens: 650_000, contextWindow: 1_000_000 }) },
      store: { load: () => [], save: () => { throw new Error('save failed') } },
    })
    assert.equal(valueOf(await saveFails.call({ action: 'suggestion', sessionId: 'sess-1' })).active, true)
  })

  test('persists suggestion memory across route instances through the disk store', async () => {
    const dir = await tempDir()
    const session = { seq: 12, header: {}, snapshotEvents: () => steady }
    const route = {
      session,
      meter: { contextPressure: () => ({ pressureTokens: 650_000, contextWindow: 1_000_000 }) },
    }
    const first = suggestionRoute({ ...route, store: createSuggestionMemoryStore(join(dir, 'handoff-suggestions.json')) })
    assert.equal(valueOf(await first.call({ action: 'suggestion', sessionId: 'sess-1' })).active, true)
    assert.equal(valueOf(await first.call({ action: 'dismiss', sessionId: 'sess-1' })).reason, 'dismissed')
    const reloaded = suggestionRoute({ ...route, store: createSuggestionMemoryStore(join(dir, 'handoff-suggestions.json')) })
    const restored = valueOf(await reloaded.call({ action: 'suggestion', sessionId: 'sess-1' }))
    assert.equal(restored.active, false)
    assert.equal(restored.reason, 'dismissed')
    assert.equal(restored.cooldownRemaining, 8)
  })

  test('reports unavailable readings for missing, unsafe, or broken session sources', async () => {
    const noSessions = armed(() => Promise.resolve(null), {}, {
      tokenMeter: () => ({ contextPressure: () => ({ pressureTokens: 650_000, contextWindow: 1_000_000 }) }),
    })
    assert.deepEqual(valueOf(await noSessions.call({ action: 'suggestion', sessionId: 'sess-1' })), unavailableSuggestion())
    assert.deepEqual(valueOf(await noSessions.call({ action: 'dismiss', sessionId: 'sess-1' })), unavailableSuggestion())
    const throwingGet = suggestionRoute({
      sessions: { get: () => { throw new Error('lookup failed') } },
    })
    assert.deepEqual(valueOf(await throwingGet.call({ action: 'suggestion', sessionId: 'sess-1' })), unavailableSuggestion())
    const nullSession = suggestionRoute({ session: null })
    assert.deepEqual(valueOf(await nullSession.call({ action: 'suggestion', sessionId: 'sess-1' })), unavailableSuggestion())
    const subagent = suggestionRoute({ session: { seq: 4, header: { origin: 'subagent' }, snapshotEvents: () => steady } })
    assert.deepEqual(valueOf(await subagent.call({ action: 'suggestion', sessionId: 'sess-1' })), unavailableSuggestion())
    const noMeter = armed(() => Promise.resolve(null), {}, {
      sessions: () => ({ get: () => ({ seq: 4, header: {}, snapshotEvents: () => steady }) }),
    })
    assert.deepEqual(valueOf(await noMeter.call({ action: 'suggestion', sessionId: 'sess-1' })), unavailableSuggestion())
    const meterWithoutPressure = suggestionRoute({ meter: {} })
    assert.deepEqual(valueOf(await meterWithoutPressure.call({ action: 'suggestion', sessionId: 'sess-1' })), unavailableSuggestion())
    const brokenSessionObject: Record<string, unknown> = { seq: 4, header: {} }
    Object.defineProperty(brokenSessionObject, 'snapshotEvents', {
      get() { throw new Error('broken session') },
    })
    const brokenSession = suggestionRoute({ session: brokenSessionObject })
    assert.deepEqual(valueOf(await brokenSession.call({ action: 'suggestion', sessionId: 'sess-1' })), unavailableSuggestion())
    const invalidSeq = suggestionRoute({
      session: { seq: Number.NaN, header: {}, snapshotEvents: () => steady },
    })
    assert.deepEqual(valueOf(await invalidSeq.call({ action: 'suggestion', sessionId: 'sess-1' })), unavailableSuggestion())
    const negativeSeq = suggestionRoute({
      session: { seq: -4, header: {}, snapshotEvents: () => steady },
    })
    assert.deepEqual(valueOf(await negativeSeq.call({ action: 'suggestion', sessionId: 'sess-1' })), unavailableSuggestion())
    const stringSeq = suggestionRoute({
      session: { seq: '5', header: {}, snapshotEvents: () => steady },
    })
    assert.deepEqual(valueOf(await stringSeq.call({ action: 'suggestion', sessionId: 'sess-1' })), unavailableSuggestion())
    const throwingMeter = armed(() => Promise.resolve(null), {}, {
      sessions: () => ({ get: () => ({ seq: 4, header: {}, snapshotEvents: () => steady }) }),
      tokenMeter: () => { throw new Error('meter unavailable') },
    })
    assert.deepEqual(valueOf(await throwingMeter.call({ action: 'suggestion', sessionId: 'sess-1' })), unavailableSuggestion())
  })

  test('reads live pressure through the shared projections when available', async () => {
    const session = { seq: 11, header: {}, snapshotEvents: () => steady }
    const h = armed(() => Promise.resolve(null), {}, {
      sessions: () => ({ get: () => session }),
      tokenMeter: () => ({ contextPressure: () => ({ pressureTokens: 100_000, contextWindow: 1_000_000 }) }),
    }, {
      snapshot: () => ({ values: { contextPressure: { projectedTokens: 500_000, pressureTokens: 450_000, contextWindow: 1_000_000 } } }),
    })
    const value = valueOf(await h.call({ action: 'suggestion', sessionId: 'sess-1' }))
    assert.equal(value.active, true)
    assert.equal(value.level, 'watch')
    assert.equal(value.pressurePct, 50)
    assert.equal(value.seq, 11)
  })

  test('starts a suggestion cooldown after confirming a handoff', async () => {
    const workspace = await tempDir()
    const events = [assistantEvent(200), assistantEvent(200)]
    let seq = 12
    const live = {
      get seq() { return seq },
      header: {},
      snapshotEvents: () => events,
    }
    const observe = () => Promise.resolve(observationOf({ workspace, cursor: 11 }).obs)
    const saved: [string, HandoffSuggestionMemory][][] = []
    const store = {
      load: () => [],
      save: (entries: readonly [string, HandoffSuggestionMemory][]) => {
        saved.push(entries.map(([id, memory]) => [id, memory] as [string, HandoffSuggestionMemory]))
      },
    }
    const h = armed(observe, { now: () => NOW, random: () => 'fixed', git: async () => ({}), suggestionMemoryStore: store }, {
      sessions: () => ({ get: () => live }),
      tokenMeter: () => ({ contextPressure: () => ({ pressureTokens: 500_000, contextWindow: 1_000_000 }) }),
    })
    const before = valueOf(await h.call({ action: 'suggestion', sessionId: 'sess-1' }))
    assert.equal(before.active, true)
    assert.equal(before.level, 'watch')
    const confirmed = valueOf(await h.call({ action: 'confirm', sessionId: 'sess-1', markdown: markdown(), baseHash: null }))
    assert.equal((confirmed.message as string).includes('Long-term memory:'), false)
    assert.deepEqual(saved[saved.length - 1], [['sess-1', { active: false, level: 'watch', lastSeq: 12, dismissed: true }]])
    const after = valueOf(await h.call({ action: 'suggestion', sessionId: 'sess-1' }))
    assert.equal(after.active, false)
    assert.equal(after.level, 'watch')
    assert.equal(after.reason, 'dismissed')
    assert.equal(after.cooldownRemaining, 8)
    seq = 20
    const ready = valueOf(await h.call({ action: 'suggestion', sessionId: 'sess-1' }))
    assert.equal(ready.active, true)
    assert.equal(ready.level, 'watch')
    assert.equal(ready.cooldownRemaining, 0)
  })

  test('ignores an unreadable MEMORY.md when building the new-session message', async () => {
    const workspace = await tempDir()
    await mkdir(join(workspace, 'MEMORY.md'))
    const observe = () => Promise.resolve(observationOf({ workspace, cursor: 3 }).obs)
    const h = armed(observe, { now: () => NOW, random: () => 'fixed', git: async () => ({}) })
    const response = valueOf(await h.call({ action: 'confirm', sessionId: 'sess-1', markdown: markdown(), baseHash: null }))
    assert.equal((response.message as string).includes('Long-term memory:'), false)
  })

  test('keeps the per-session suggestion memory bounded', async () => {
    const sessions = new Map<string, Record<string, unknown>>()
    for (let index = 0; index < 66; index += 1) sessions.set(`s-${index}`, { seq: 5, header: {}, snapshotEvents: () => steady })
    const h = armed(() => Promise.resolve(null), {}, {
      sessions: () => ({ get: (id: string) => sessions.get(id) }),
      tokenMeter: () => ({ contextPressure: () => ({ pressureTokens: 650_000, contextWindow: 1_000_000 }) }),
    })
    const dismissed = valueOf(await h.call({ action: 'dismiss', sessionId: 's-0' }))
    assert.equal(dismissed.reason, 'dismissed')
    assert.equal(dismissed.cooldownRemaining, 8)
    for (let index = 1; index < 65; index += 1) {
      const value = valueOf(await h.call({ action: 'suggestion', sessionId: `s-${index}` }))
      assert.equal(value.active, true)
    }
    const afterEviction = valueOf(await h.call({ action: 'suggestion', sessionId: 's-0' }))
    assert.equal(afterEviction.active, true)
    assert.equal(afterEviction.reason, 'pressure')
  })
})
