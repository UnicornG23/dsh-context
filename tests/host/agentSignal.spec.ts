import assert from 'node:assert/strict'
import { test } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { applyAgentSignal, gaugeReadingOf, gaugeReadingText } from '../../src/host/agentSignal'
import { GAUGE_THRESHOLDS } from '../../src/shared/gauge'

type Listener = (...args: unknown[]) => unknown

interface FakeSession {
  seq?: number
  events: unknown[]
  header?: { origin?: string }
  snapshotEvents?: () => unknown
}

interface ToolLike {
  name: string
  description: string
  parameters: Record<string, unknown>
  output: { schema: Record<string, unknown>; render: (args: unknown, value: { text?: unknown }) => unknown }
  execute: (args: unknown, exec: unknown) => { ok: boolean; text: string } | Promise<{ ok: boolean; text: string }>
}

interface Projections {
  snapshot: (session: unknown, keys?: readonly string[]) => { values?: Record<string, unknown> } | undefined
}

type Decision = { kind: string; messages?: unknown[] }

type PreStepListener = (input: unknown, next: () => Promise<Decision>) => Promise<Decision>

function sessionOf(events: unknown[] = [], withSnapshot = true): FakeSession {
  const session: FakeSession = { seq: events.length, events }
  if (withSnapshot) session.snapshotEvents = function () { return this.events }
  return session
}

function assistant(usage: Record<string, unknown>, text = 'status'): Record<string, unknown> {
  return {
    type: 'assistant/message',
    data: {
      usage,
      message: { content: text === '' ? [{ type: 'tool-call' }] : [{ type: 'text', text }] },
    },
  }
}

function pressureOf(pressure: { pressureTokens?: number; contextWindow?: number } | undefined) {
  return { contextPressure: () => pressure }
}

function harness(options: {
  config?: {
    agentSignal?: unknown
    gaugeWatchTokens?: unknown
    gaugeHandoffTokens?: unknown
    gaugeSuggestionCooldownSeqs?: unknown
    gaugeEventCooldownSeqs?: unknown
  }
  session?: FakeSession
  pressure?: { pressureTokens?: number; contextWindow?: number } | null
  projections?: Projections
  failFirstRegister?: boolean
  failFirstHandoffRegister?: boolean
  failFirstMemoryRegister?: boolean
  failFirstDraftRegister?: boolean
  omitTools?: boolean
  omitSessions?: boolean
  omitTokenMeter?: boolean
  sessionsGet?: (id: string) => FakeSession | undefined
} = {}) {
  const registrations: ToolLike[] = []
  const listeners = new Map<string, Listener[]>()
  const cleanups: (() => void)[] = []
  const callbacks: ((scope: unknown) => void)[] = []
  const warnings: string[] = []
  const disposed = { count: 0 }
  let failRegister = options.failFirstRegister === true
  let failHandoffRegister = options.failFirstHandoffRegister === true
  let failMemoryRegister = options.failFirstMemoryRegister === true
  let failDraftRegister = options.failFirstDraftRegister === true
  const pressureValue = options.pressure === undefined
    ? { pressureTokens: 700_000, contextWindow: 1_000_000 }
    : options.pressure ?? undefined
  const inner: Record<string, unknown> = {
    effect(callback: () => unknown) {
      const cleanup = callback()
      if (typeof cleanup === 'function') cleanups.push(cleanup as () => void)
    },
  }
  if (options.omitTools !== true) {
    inner.tools = {
      register(tool: ToolLike) {
        if (failRegister) {
          failRegister = false
          throw new Error('register failed')
        }
        if (failHandoffRegister && tool.name === 'context_handoff') {
          failHandoffRegister = false
          throw new Error('handoff register failed')
        }
        if (failMemoryRegister && tool.name === 'context_memory') {
          failMemoryRegister = false
          throw new Error('memory register failed')
        }
        if (failDraftRegister && tool.name === 'context_handoff_draft') {
          failDraftRegister = false
          throw new Error('draft register failed')
        }
        registrations.push(tool)
        return () => { disposed.count += 1 }
      },
    }
  }
  if (options.omitSessions !== true) inner.sessions = { get: options.sessionsGet ?? (() => options.session) }
  if (options.omitTokenMeter !== true) inner.tokenMeter = { contextPressure: () => pressureValue }
  const onOuter = (name: string, listener: Listener) => {
    const list = listeners.get(name) ?? []
    list.push(listener)
    listeners.set(name, list)
    return () => {
      const current = listeners.get(name) ?? []
      const next = current.filter(item => item !== listener)
      if (next.length > 0) listeners.set(name, next)
      else listeners.delete(name)
    }
  }
  const ctx = {
    inject: (_deps: unknown, callback: (scope: unknown) => void) => {
      callbacks.push(callback)
      callback(inner)
    },
    on: onOuter,
    logger: { warn: (message: string) => { warnings.push(message) } },
    sessionProjections: options.projections,
  } as unknown as Context
  applyAgentSignal(ctx, options.config ?? { agentSignal: { get: () => 'tool-only' } })
  const emit = (name: string): void => {
    for (const listener of listeners.get(name) ?? []) listener()
  }
  const reload = (): void => {
    for (const cleanup of cleanups.splice(0)) cleanup()
    for (const callback of callbacks) callback(inner)
  }
  const preStep = (): PreStepListener | undefined => listeners.get('agent/pre-step')?.[0] as PreStepListener | undefined
  return { registrations, listeners, cleanups, disposed, emit, reload, preStep, warnings }
}

const enter = (messages?: unknown[]): Promise<Decision> => Promise.resolve(messages === undefined ? { kind: 'enter' } : { kind: 'enter', messages })

test('gaugeReadingOf scans usage events, pressure, and cache hit', () => {
  const session = sessionOf([
    { type: 'user/message' },
    assistant({ outputTokens: 200, inputTokens: 100, cacheReadTokens: 900 }),
    assistant({ outputTokens: 200, inputTokens: 100, cacheReadTokens: 900 }),
    assistant({ outputTokens: 40 }),
    assistant({ outputTokens: 45 }),
  ])
  const reading = gaugeReadingOf(session, pressureOf({ pressureTokens: 700_000, contextWindow: 1_000_000 }))
  assert.equal(reading.health.level, 'handoff')
  assert.equal(reading.health.shrink, true)
  assert.equal(reading.health.pressurePct, 70)
  assert.equal(reading.cacheHitPct, 90)
  assert.equal(gaugeReadingText(reading), [
    'context gauge: handoff',
    'pressure: 700000 tokens (70.0%) | session cache hit: 90%',
    'outputs: 40, 45 tokens vs baseline 200',
    '[gauge] context 700000 tokens (70%) | record a handoff draft with context_handoff_draft, then suggest starting a new session',
  ].join('\n'))
})

test('gaugeReadingOf tolerates missing pressure, empty events, and throws', () => {
  const healthy = gaugeReadingOf(sessionOf([assistant({ outputTokens: 120 })]), pressureOf(undefined))
  assert.equal(healthy.health.level, 'healthy')
  assert.equal(healthy.cacheHitPct, null)
  assert.equal(gaugeReadingText(healthy), 'context gauge: healthy\npressure: unknown (unknown) | session cache hit: unknown\noutputs: 120 tokens')
  const empty = gaugeReadingOf(sessionOf([]), pressureOf(undefined))
  assert.equal(gaugeReadingText(empty), 'context gauge: unknown\npressure: unknown (unknown) | session cache hit: unknown\noutputs: — tokens')
  const broken = gaugeReadingOf(sessionOf([assistant({ outputTokens: 120 })]), { contextPressure: () => { throw new Error('boom') } })
  assert.equal(broken.health.pressurePct, null)
  assert.equal(gaugeReadingOf(sessionOf([assistant({ outputTokens: 5 })]), pressureOf({})).health.pressurePct, null)
  assert.equal(gaugeReadingOf(sessionOf([assistant({ outputTokens: 5 })]), pressureOf({ pressureTokens: 10 })).health.pressurePct, null)
  assert.equal(gaugeReadingOf(sessionOf([]), pressureOf({ pressureTokens: 10, contextWindow: 0 })).health.level, 'healthy')
  const noSnapshot = sessionOf([assistant({ outputTokens: 99 })], false)
  assert.equal(gaugeReadingOf(noSnapshot, pressureOf({ pressureTokens: 420_000, contextWindow: 1_000_000 })).health.level, 'watch')
  const badSnapshot = sessionOf([assistant({ outputTokens: 99 })], false)
  badSnapshot.snapshotEvents = () => 'nope'
  assert.equal(gaugeReadingOf(badSnapshot, pressureOf({ pressureTokens: 420_000, contextWindow: 1_000_000 })).health.level, 'watch')
  const throwingSnapshot = sessionOf([assistant({ outputTokens: 99 })], false)
  throwingSnapshot.snapshotEvents = () => { throw new Error('snapshot failed') }
  assert.equal(gaugeReadingOf(throwingSnapshot, pressureOf({ pressureTokens: 420_000, contextWindow: 1_000_000 })).health.level, 'watch')
  const noSeq = sessionOf([assistant({ outputTokens: 99 }), assistant({ outputTokens: 99 })])
  delete (noSeq as { seq?: unknown }).seq
  assert.equal(gaugeReadingOf(noSeq, pressureOf({ pressureTokens: 420_000, contextWindow: 1_000_000 })).health.level, 'watch')
})

test('gaugeReadingOf ignores malformed events and keeps its scan incremental and resettable', () => {
  const session = sessionOf([
    null,
    undefined,
    7,
    { type: 'user/message' },
    { type: 'assistant/message' },
    assistant({ outputTokens: -1, inputTokens: 'x' }),
    assistant({}),
    assistant({ outputTokens: 200, inputTokens: 100, cacheReadTokens: 300, cacheWriteTokens: 100 }),
    assistant({ outputTokens: 30 }),
    assistant({ outputTokens: 40 }),
  ])
  const meter = pressureOf({ pressureTokens: 610_000, contextWindow: 1_000_000 })
  const first = gaugeReadingOf(session, meter)
  assert.equal(first.health.shrink, true)
  assert.equal(first.cacheHitPct, 60)
  assert.deepEqual(first.health.recent, [30, 40])
  session.events.push(assistant({ outputTokens: 50, inputTokens: 100, cacheReadTokens: 300 }))
  session.seq = session.events.length
  const second = gaugeReadingOf(session, meter)
  assert.deepEqual(second.health.recent, [40, 50])
  assert.equal(second.cacheHitPct, 600 / 900 * 100)
  session.seq = 1
  session.events = [assistant({ outputTokens: 80 })]
  const reset = gaugeReadingOf(session, meter)
  assert.deepEqual(reset.health.recent, [80])
  assert.equal(reset.cacheHitPct, null)
})

test('gaugeReadingOf ignores steps without text when tracking output shrink', () => {
  const toolOnly = gaugeReadingOf(sessionOf([
    assistant({ outputTokens: 200 }),
    assistant({ outputTokens: 200 }),
    assistant({ outputTokens: 40 }, ''),
    assistant({ outputTokens: 45 }, ''),
  ]), pressureOf({ pressureTokens: 420_000, contextWindow: 1_000_000 }))
  assert.equal(toolOnly.health.shrink, false)
  assert.equal(toolOnly.health.level, 'watch')
  assert.deepEqual(toolOnly.health.recent, [200, 200])
  const malformed = {
    type: 'assistant/message',
    data: {
      usage: { outputTokens: 300 },
      message: { content: [null, 42, { type: 'tool-call' }, { type: 'text', text: '   ' }, { type: 'text', text: 5 }] },
    },
  }
  const malformedReading = gaugeReadingOf(sessionOf([malformed]), pressureOf({ pressureTokens: 100, contextWindow: 1000 }))
  assert.deepEqual(malformedReading.health.recent, [])
  const texty = gaugeReadingOf(sessionOf([
    assistant({ outputTokens: 200 }),
    assistant({ outputTokens: 200 }),
    assistant({ outputTokens: 40 }),
    assistant({ outputTokens: 45 }),
  ]), pressureOf({ pressureTokens: 700_000, contextWindow: 1_000_000 }))
  assert.equal(texty.health.shrink, true)
  assert.equal(texty.health.level, 'handoff')
  const oneTextStep = gaugeReadingOf(sessionOf([
    assistant({ outputTokens: 200 }),
    assistant({ outputTokens: 200 }),
    assistant({ outputTokens: 40 }),
  ]), pressureOf({ pressureTokens: 420_000, contextWindow: 1_000_000 }))
  assert.equal(oneTextStep.health.shrink, false)
  assert.equal(oneTextStep.health.level, 'watch')
})

test('gaugeReadingOf skips interrupted messages', () => {
  const interrupted = { type: 'assistant/message', data: { usage: { outputTokens: 10 }, message: { content: [{ type: 'text', text: 'cut' }] }, interrupted: true } }
  const session = sessionOf([
    assistant({ outputTokens: 200 }),
    assistant({ outputTokens: 200 }),
    interrupted,
    assistant({ outputTokens: 40 }),
  ])
  const reading = gaugeReadingOf(session, pressureOf({ pressureTokens: 100, contextWindow: 1000 }))
  assert.deepEqual(reading.health.recent, [200, 40])
})

test('gaugeReadingOf prefers the contextPressure projection and timeline like the UI', () => {
  const events = [assistant({ outputTokens: 200 }), assistant({ outputTokens: 200 })]
  const meter = pressureOf({ pressureTokens: 700_000, contextWindow: 1_000_000 })
  const withProjection = (values: Record<string, unknown> | undefined, fallback = meter, failure = false) => {
    const projections: Projections = {
      snapshot: () => {
        if (failure) throw new Error('projection failed')
        return values === undefined ? undefined : { values }
      },
    }
    return gaugeReadingOf(sessionOf(events), fallback, projections)
  }
  assert.equal(withProjection({
    contextPressure: { projectedTokens: 610000, pressureTokens: 500000, contextWindow: 1000000 },
    contextTimeline: { current: { total: 0 }, requests: [], contextWindow: 1000000 },
  }).health.pressurePct, 61)
  assert.equal(withProjection({ contextPressure: { pressureTokens: 630, contextWindow: 1000 } }).health.pressurePct, 63)
  assert.equal(withProjection({ contextPressure: { projectedTokens: 640, pressureTokens: 630, contextWindow: 1000 } }).health.pressurePct, 64)
  assert.equal(withProjection({
    contextTimeline: { current: { total: 560 }, last: { prompt: 500, total: 500 }, requests: [], contextWindow: 1000 },
  }, pressureOf(undefined)).health.pressurePct, 56)
  assert.equal(withProjection({
    contextTimeline: { current: { total: 400 }, requests: [{ prompt: 300, total: 300 }], contextWindow: 1000 },
  }, pressureOf(undefined)).health.pressurePct, 40)
  assert.equal(withProjection({
    contextTimeline: { current: { total: 250 }, requests: [], contextWindow: 1000 },
  }, pressureOf(undefined)).health.pressurePct, 25)
  assert.equal(withProjection(undefined).health.pressurePct, 70)
  assert.equal(withProjection({}).health.pressurePct, 70)
  assert.equal(withProjection({}, meter, true).health.pressurePct, 70)
  assert.equal(withProjection({ contextPressure: {} }).health.pressurePct, null)
  assert.equal(withProjection({ contextPressure: { pressureTokens: 10 } }).health.pressurePct, null)
})

test('gaugeReadingOf keeps only the latest 32 outputs', () => {
  const events = Array.from({ length: 40 }, (_, index) => assistant({ outputTokens: index + 1 }))
  const reading = gaugeReadingOf(sessionOf(events), pressureOf({ pressureTokens: 10, contextWindow: 100 }))
  assert.deepEqual(reading.health.recent, [39, 40])
  assert.equal(reading.health.shrink, false)
})

test('applyAgentSignal registers gauge and handoff tools when enabled and their execute paths work', async () => {
  const session = sessionOf([
    assistant({ outputTokens: 200, inputTokens: 100, cacheReadTokens: 900 }),
    assistant({ outputTokens: 200, inputTokens: 100, cacheReadTokens: 900 }),
    assistant({ outputTokens: 40 }),
    assistant({ outputTokens: 45 }),
  ])
  const h = harness({ config: { agentSignal: 'tool-only' }, session })
  assert.equal(h.registrations.length, 4)
  assert.deepEqual(h.registrations.map(tool => tool.name), ['context_gauge', 'context_handoff', 'context_memory', 'context_handoff_draft'])
  const tool = h.registrations[0]
  assert.equal(tool.name, 'context_gauge')
  assert.match(tool.description, /Read-only context gauge/)
  assert.deepEqual(tool.parameters, { type: 'object', properties: {}, additionalProperties: false })
  assert.deepEqual(tool.output.render({}, { text: 'hello' }), [{ type: 'text', text: 'hello' }])
  assert.deepEqual(tool.output.render({}, {}), [{ type: 'text', text: '' }])
  assert.deepEqual(tool.output.render({}, { text: 42 }), [{ type: 'text', text: '' }])
  assert.deepEqual(await tool.execute({}, {}), { ok: false, text: 'No session context.' })
  assert.deepEqual(await tool.execute({}, { agent: { id: '' } }), { ok: false, text: 'No session context.' })
  const result = await tool.execute({}, { agent: { id: 's1' } })
  assert.equal(result.ok, true)
  assert.match(result.text, /^context gauge: handoff\npressure: 700000 tokens \(70\.0%\) \| session cache hit: 90%\n/)
  const missing = harness({ config: { agentSignal: 'tool-only' }, session: undefined })
  assert.deepEqual(await missing.registrations[0].execute({}, { agent: { id: 's1' } }), { ok: false, text: 'Current session is unavailable.' })
  const errorSession = sessionOf([])
  Object.defineProperty(errorSession, 'snapshotEvents', { get() { throw new Error('boom') } })
  const errorHarness = harness({ config: { agentSignal: 'tool-only' }, session: errorSession })
  assert.deepEqual(await errorHarness.registrations[0].execute({}, { agent: { id: 's1' } }), { ok: false, text: 'Context gauge failed: boom' })
  const stringSession = sessionOf([])
  Object.defineProperty(stringSession, 'snapshotEvents', { get() { throw 'boom' } })
  const stringHarness = harness({ config: { agentSignal: 'tool-only' }, session: stringSession })
  assert.deepEqual(await stringHarness.registrations[0].execute({}, { agent: { id: 's1' } }), { ok: false, text: 'Context gauge failed: boom' })
  const readOnlySession = harness({ config: { agentSignal: 'tool-only' }, session: sessionOf([], false) })
  assert.equal((await readOnlySession.registrations[0].execute({}, { agent: { id: 's1' } })).ok, true)
})

test('the gauge tool reads pressure from the shared projection', async () => {
  const session = sessionOf([assistant({ outputTokens: 200 }), assistant({ outputTokens: 200 })])
  const h = harness({
    config: { agentSignal: 'tool-only' },
    session,
    projections: {
      snapshot: () => ({
        values: {
          contextPressure: { projectedTokens: 600000, pressureTokens: 500000, contextWindow: 1000000 },
          contextTimeline: { current: { total: 0 }, requests: [], contextWindow: 1000000 },
        },
      }),
    },
  })
  const result = await h.registrations[0].execute({}, { agent: { id: 's1' } })
  assert.equal(result.ok, true)
  assert.match(result.text, /pressure: 600000 tokens \(60\.0%\) \| session cache hit: unknown/)
})

test('gauge readings and texts honor explicit thresholds', () => {
  const session = sessionOf([
    assistant({ outputTokens: 200 }),
    assistant({ outputTokens: 200 }),
    assistant({ outputTokens: 40 }),
    assistant({ outputTokens: 45 }),
  ])
  const pressure = pressureOf({ pressureTokens: 700_000, contextWindow: 1_000_000 })
  const highWatch = { ...GAUGE_THRESHOLDS, watchTokens: 800_000, handoffTokens: 950_000 }
  const healthy = gaugeReadingOf(session, pressure, undefined, highWatch)
  assert.equal(healthy.health.level, 'healthy')
  assert.equal(healthy.health.shrink, false)
  assert.ok(!gaugeReadingText(healthy).includes('[gauge]'))
  const shrinkAt70 = gaugeReadingOf(session, pressure)
  assert.equal(shrinkAt70.health.level, 'handoff')
  assert.equal(shrinkAt70.health.shrink, true)
  assert.ok(gaugeReadingText(shrinkAt70).includes('[gauge]'))
})

test('the gauge tool reads configured thresholds live', async () => {
  let watch = 800_000
  const session = sessionOf([
    assistant({ outputTokens: 200 }),
    assistant({ outputTokens: 200 }),
    assistant({ outputTokens: 40 }),
    assistant({ outputTokens: 45 }),
  ])
  const h = harness({
    config: { agentSignal: 'tool-only', gaugeWatchTokens: { get: () => watch }, gaugeHandoffTokens: 950_000 },
    session,
    pressure: { pressureTokens: 700_000, contextWindow: 1_000_000 },
  })
  const first = await h.registrations[0].execute({}, { agent: { id: 's1' } })
  assert.equal(first.ok, true)
  assert.match(first.text, /^context gauge: healthy\n/)
  watch = 650_000
  const second = await h.registrations[0].execute({}, { agent: { id: 's1' } })
  assert.match(second.text, /^context gauge: handoff\n/)
})

test('applyAgentSignal toggles the tool with volatile updates, logs failures, and cleans up', () => {
  let mode = 'tool-only'
  const h = harness({ config: { agentSignal: { get: () => mode } } })
  assert.equal(h.registrations.length, 4)
  h.emit('loader/volatile-update')
  assert.equal(h.registrations.length, 4)
  assert.equal(h.disposed.count, 0)
  mode = 'off'
  h.emit('loader/volatile-update')
  assert.equal(h.disposed.count, 4)
  h.emit('loader/volatile-update')
  assert.equal(h.disposed.count, 4)
  mode = 'event-opt-in'
  h.emit('loader/volatile-update')
  assert.equal(h.registrations.length, 8)
  for (const cleanup of h.cleanups) cleanup()
  assert.equal(h.disposed.count, 8)
  const off = harness({ config: { agentSignal: 'off' } })
  assert.equal(off.registrations.length, 0)
  for (const cleanup of off.cleanups) cleanup()
  assert.equal(off.disposed.count, 0)
  const failing = harness({ config: { agentSignal: 'tool-only' }, failFirstRegister: true })
  assert.equal(failing.registrations.length, 3)
  assert.equal(failing.registrations[0].name, 'context_handoff')
  assert.equal(failing.registrations[1].name, 'context_memory')
  assert.equal(failing.registrations[2].name, 'context_handoff_draft')
  assert.match(failing.warnings[0] ?? '', /gauge tool registration failed/)
  failing.emit('loader/volatile-update')
  assert.equal(failing.registrations.length, 4)
  const handoffFailing = harness({ config: { agentSignal: 'tool-only' }, failFirstHandoffRegister: true })
  assert.equal(handoffFailing.registrations.length, 3)
  assert.equal(handoffFailing.registrations[0].name, 'context_gauge')
  assert.equal(handoffFailing.registrations[1].name, 'context_memory')
  assert.equal(handoffFailing.registrations[2].name, 'context_handoff_draft')
  assert.match(handoffFailing.warnings[0] ?? '', /handoff tool registration failed/)
  handoffFailing.emit('loader/volatile-update')
  assert.equal(handoffFailing.registrations.length, 4)
  const memoryFailing = harness({ config: { agentSignal: 'tool-only' }, failFirstMemoryRegister: true })
  assert.equal(memoryFailing.registrations.length, 3)
  assert.equal(memoryFailing.registrations[0].name, 'context_gauge')
  assert.equal(memoryFailing.registrations[1].name, 'context_handoff')
  assert.equal(memoryFailing.registrations[2].name, 'context_handoff_draft')
  assert.match(memoryFailing.warnings[0] ?? '', /memory tool registration failed/)
  memoryFailing.emit('loader/volatile-update')
  assert.equal(memoryFailing.registrations.length, 4)
  const draftFailing = harness({ config: { agentSignal: 'tool-only' }, failFirstDraftRegister: true })
  assert.equal(draftFailing.registrations.length, 3)
  assert.equal(draftFailing.registrations[2].name, 'context_memory')
  assert.match(draftFailing.warnings[0] ?? '', /handoff draft tool registration failed/)
  draftFailing.emit('loader/volatile-update')
  assert.equal(draftFailing.registrations.length, 4)
  assert.equal(harness({ config: { agentSignal: 'tool-only' }, omitTools: true }).registrations.length, 0)
  assert.equal(harness({ config: { agentSignal: 'tool-only' }, omitSessions: true }).registrations.length, 0)
  assert.equal(harness({ config: { agentSignal: 'tool-only' }, omitTokenMeter: true }).registrations.length, 0)
  assert.equal(harness({ config: { agentSignal: 'event-opt-in' }, omitSessions: true }).preStep(), undefined)
  assert.equal(harness({ config: { agentSignal: 'event-opt-in' }, omitTokenMeter: true }).preStep(), undefined)
})

test('event-opt-in appends the hint through decision.messages with a seq cooldown', async () => {
  let mode = 'event-opt-in'
  const session = sessionOf([
    assistant({ outputTokens: 200 }),
    assistant({ outputTokens: 200 }),
    assistant({ outputTokens: 40 }),
    assistant({ outputTokens: 45 }),
  ])
  const h = harness({ config: { agentSignal: { get: () => mode } }, session })
  const listener = h.preStep()!
  const first = { id: 'm0' }
  const result = await listener({ agent: { session }, step: 2 }, () => enter([first]))
  assert.equal(result.kind, 'enter')
  assert.equal(result.messages?.length, 2)
  assert.equal(result.messages?.[0], first)
  const added = result.messages?.[1] as {
    id?: string
    role?: string
    content?: { type?: string; text?: string }[]
    source?: { kind?: string; form?: string; summary?: string }
  }
  assert.match(added.id ?? '', /^[0-9a-f-]{36}$/)
  assert.equal(added.role, 'user')
  assert.equal(added.content?.[0]?.type, 'text')
  assert.match(added.content?.[0]?.text ?? '', /^\[gauge\] context 700000 tokens \(70%\) \| record a handoff draft with context_handoff_draft, then suggest starting a new session$/)
  assert.equal(added.source?.kind, 'context-gauge')
  assert.equal(added.source?.form, 'notice')
  const blocked = await listener({ agent: { session }, step: 3 }, () => enter([]))
  assert.equal(blocked.messages?.length, 0)
  session.seq = 12
  const later = await listener({ agent: { session }, step: 2 }, () => enter([]))
  assert.equal(later.messages?.length, 1)
  mode = 'tool-only'
  session.seq = 20
  const disabled = await listener({ agent: { session }, step: 2 }, () => enter([]))
  assert.equal(disabled.messages?.length, 0)
  mode = 'event-opt-in'
  assert.equal((await listener({ agent: { session }, step: 1 }, () => enter([]))).messages?.length, 0)
  assert.equal((await listener({ agent: { session } }, () => enter([]))).messages?.length, 0)
  assert.equal((await listener({ step: 2 }, () => enter([]))).messages?.length, 0)
  const reject = { kind: 'reject' }
  assert.equal(await listener({ agent: { session }, step: 2 }, () => Promise.resolve(reject)), reject)
  session.seq = 28
  assert.equal((await listener({ agent: { session }, step: 2 }, () => enter())).messages?.length, 1)
})

test('event-opt-in reads configured thresholds and event cooldown live', async () => {
  const session = sessionOf([
    assistant({ outputTokens: 200 }),
    assistant({ outputTokens: 200 }),
    assistant({ outputTokens: 40 }),
    assistant({ outputTokens: 45 }),
  ])
  let watch = 750_000
  const h = harness({
    config: { agentSignal: 'event-opt-in', gaugeWatchTokens: { get: () => watch }, gaugeEventCooldownSeqs: 0 },
    session,
    pressure: { pressureTokens: 700_000, contextWindow: 1_000_000 },
  })
  const listener = h.preStep()!
  const blocked = await listener({ agent: { session }, step: 2 }, () => enter([]))
  assert.equal(blocked.messages?.length, 0, 'pressure below the configured watch threshold does not inject')
  watch = 600_000
  const first = await listener({ agent: { session }, step: 2 }, () => enter([]))
  assert.equal(first.messages?.length, 1)
  const second = await listener({ agent: { session }, step: 3 }, () => enter([]))
  assert.equal(second.messages?.length, 1, 'a zero cooldown allows the next eligible step')
})

test('event hints skip subagents, fall back to session ids, and fail open', async () => {
  const events = [
    assistant({ outputTokens: 200 }),
    assistant({ outputTokens: 200 }),
    assistant({ outputTokens: 40 }),
    assistant({ outputTokens: 45 }),
  ]
  const subagent = sessionOf(events)
  subagent.header = { origin: 'subagent' }
  const h = harness({ config: { agentSignal: 'event-opt-in' }, session: subagent })
  assert.equal((await h.preStep()!({ agent: { session: subagent }, step: 2 }, () => enter([]))).messages?.length, 0)
  const session = sessionOf(events)
  const byId = harness({ config: { agentSignal: 'event-opt-in' }, session, sessionsGet: () => session })
  assert.equal((await byId.preStep()!({ agent: { id: 's1' }, step: 2 }, () => enter([]))).messages?.length, 1)
  const steady = sessionOf([
    assistant({ outputTokens: 200 }),
    assistant({ outputTokens: 200 }),
    assistant({ outputTokens: 180 }),
    assistant({ outputTokens: 190 }),
  ])
  const lowPressure = harness({ config: { agentSignal: 'event-opt-in' }, session: steady, pressure: { pressureTokens: 100_000, contextWindow: 1_000_000 } })
  assert.equal((await lowPressure.preStep()!({ agent: { session: steady }, step: 2 }, () => enter([]))).messages?.length, 0)
  const noSeqSession = sessionOf(events)
  delete (noSeqSession as { seq?: unknown }).seq
  const noSeq = harness({ config: { agentSignal: 'event-opt-in' }, session: noSeqSession })
  assert.equal((await noSeq.preStep()!({ agent: { session: noSeqSession }, step: 2 }, () => enter([]))).messages?.length, 1)
  const throwing = harness({ config: { agentSignal: 'event-opt-in' }, sessionsGet: () => { throw new Error('get failed') } })
  assert.deepEqual(await throwing.preStep()!({ agent: { id: 's1' }, step: 2 }, () => enter([])), { kind: 'enter', messages: [] })
})

test('reloading injected services does not duplicate listeners or hints', async () => {
  const session = sessionOf([
    assistant({ outputTokens: 200 }),
    assistant({ outputTokens: 200 }),
    assistant({ outputTokens: 40 }),
    assistant({ outputTokens: 45 }),
  ])
  const h = harness({ config: { agentSignal: 'event-opt-in' }, session })
  assert.equal(h.listeners.get('agent/pre-step')?.length, 1)
  assert.equal(h.listeners.get('loader/volatile-update')?.length, 1)
  assert.equal(h.registrations.length, 4)
  h.reload()
  assert.equal(h.listeners.get('agent/pre-step')?.length, 1)
  assert.equal(h.listeners.get('loader/volatile-update')?.length, 1)
  assert.equal(h.registrations.length, 8)
  assert.equal(h.disposed.count, 4)
  const result = await h.preStep()!({ agent: { session }, step: 2 }, () => enter([]))
  assert.equal(result.messages?.length, 1)
})
