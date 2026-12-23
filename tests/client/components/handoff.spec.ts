import { createElement as h, type ReactElement } from 'react'
import assert from 'node:assert/strict'
import { afterEach, describe, test, vi } from 'vitest'
import { failureOf, makeHandoffEntry } from '../../../src/client/components/handoffEntry'
import { HandoffApiError } from '../../../src/client/handoff'
import { makeCurrentComposition } from '../../../src/client/components/currentComposition'
import { makeContextSection } from '../../../src/client/components/contextPanel'
import { makeContextView } from '../../../src/client/components/contextView'
import { makeContextModal } from '../../../src/client/components/contextModal'
import { createContextSettings } from '../../../src/client/settings'
import { makeAgentHeads } from '../../../src/client/agentHeads'
import { DICT_EN } from '../../../src/client/i18nEn'
import { TestClientCtx, TestSessions, asClientCtx } from '../helpers/harness'
import {
  click, flush, keydown, makeKit, mount, query, queryAll, text, typeText, until, type Mounted,
} from '../helpers/kit'
import { stubFetch, valueReply, failureReply, jsonReply, type FetchCall } from '../helpers/fetch'
import type { Headline } from '../../../src/client/headline'
import type { GaugeHealth } from '../../../src/shared/gauge'
import type { HandoffSuggestionValue } from '../../../src/shared/handoffSuggestion'

const FRONT = {
  handoff_version: 1,
  handoff_id: 'ho-1',
  source_session: 's1',
  source_seq: 3,
  created_at: '2026-12-21T00:00:00.000Z',
  status: 'draft',
}

const DRAFT_TEXT = '# HANDOFF — T\n\n## Goal\nShip it.'

function statusOf(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    path: '/w/HANDOFF.md',
    exists: true,
    hash: 'file-hash',
    mtime: 1,
    stale: false,
    expectedHash: null,
    handoffId: 'ho-1',
    handoffStatus: 'draft',
    verifiedAt: null,
    ...over,
  }
}

function draftOf(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    text: DRAFT_TEXT,
    path: '/w/HANDOFF.md',
    hash: 'draft-hash',
    baseHash: 'base-hash',
    frontMatter: FRONT,
    status: statusOf(),
    session: { id: 's1', seq: 3, title: 'Work' },
    ...over,
  }
}

function confirmOf(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    path: '/w/HANDOFF.md',
    hash: 'final-hash',
    handoffId: 'ho-1',
    archived: null,
    bytes: 100,
    lines: 17,
    frontMatter: { ...FRONT, status: 'confirmed' },
    message: 'Please read the handoff file first: /w/HANDOFF.md',
    ...over,
  }
}

function invalidReply(): unknown {
  return failureReply(200, {
    ok: false,
    error: {
      code: 'dsh-context/handoff-invalid',
      message: 'HANDOFF validation failed.',
      issues: [{ code: 'placeholder', message: 'Replace TODO.' }, { code: 'secret', message: 'Remove secret.' }],
    },
  })
}

function server(...responses: unknown[]): FetchCall[] {
  let index = 0
  return stubFetch(call => {
    const next = responses[Math.min(index, responses.length - 1)]
    index += 1
    return typeof next === 'function' ? (next as (call: FetchCall) => unknown)(call) : next
  })
}

async function openEditor(m: Mounted): Promise<HTMLTextAreaElement> {
  await click(query(m.container, '[data-lc-handoff-record]'))
  await until(() => document.body.querySelector('.lc-handoff-editor') !== null, 'draft editor never mounted')
  return query<HTMLTextAreaElement>(document.body, '.lc-handoff-editor')
}

function clipboardOf(writeText: (value: string) => Promise<void>): void {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
}

const Entry = makeHandoffEntry(makeKit())

afterEach(() => {
  Reflect.deleteProperty(navigator, 'clipboard')
  vi.unstubAllGlobals()
})

describe('HandoffEntry', () => {
  test('normalizes API, Error, and raw failures', () => {
    assert.deepEqual(failureOf(new HandoffApiError('c', 'api message', [{ code: 'x', message: 'issue one' }])), {
      message: 'api message',
      issues: ['issue one'],
    })
    assert.deepEqual(failureOf(new Error('plain message')), { message: 'plain message', issues: [] })
    assert.deepEqual(failureOf('raw message'), { message: 'raw message', issues: [] })
  })

  test('renders only with a session id and opens an editable draft portal', async () => {
    const calls = server(valueReply(draftOf()))
    const m = await mount(h(Entry, {}))
    assert.equal(m.container.childElementCount, 0)
    await m.update(h(Entry, { sessionId: '' }))
    assert.equal(m.container.childElementCount, 0)
    await m.update(h(Entry, { sessionId: 's1' }))
    const editor = await openEditor(m)
    assert.equal(calls[0].url, 'api/dsh-context/handoff')
    assert.deepEqual(calls[0].body, { action: 'draft', sessionId: 's1' })
    assert.equal(editor.value, DRAFT_TEXT)
    const body = text(document.body)
    assert.ok(body.includes('/w/HANDOFF.md'))
    assert.ok(body.includes(DICT_EN['handoff.status.exists']))
    assert.ok(body.includes(DICT_EN['handoff.regenerate']))
    assert.ok(body.includes(DICT_EN['handoff.write']))
    assert.ok(body.includes(DICT_EN['handoff.cancel']))
    await m.unmount()
    assert.equal(document.body.querySelector('.lc-modal-backdrop'), null)
  })

  test('sends the edited markdown with the base hash and renders the new-session message', async () => {
    const calls = server(valueReply(draftOf()), valueReply(confirmOf()))
    const m = await mount(h(Entry, { sessionId: 's1' }))
    const editor = await openEditor(m)
    await typeText(editor, 'edited body')
    assert.equal(editor.value, 'edited body')
    await click(query(document.body, '[data-lc-handoff-confirm]'))
    await until(() => document.body.querySelector('[data-lc-handoff-message]') !== null, 'result never appeared')
    assert.deepEqual(calls[1].body, { action: 'confirm', sessionId: 's1', markdown: 'edited body', baseHash: 'base-hash' })
    assert.equal(query(document.body, '[data-lc-handoff-message]').textContent, confirmOf().message)
    const body = text(document.body)
    assert.ok(body.includes(DICT_EN['handoff.newSessionMessage']))
    assert.ok(body.includes(DICT_EN['handoff.copy']))
    assert.ok(document.body.querySelector('[data-lc-handoff-close]') !== null)
    assert.equal(document.body.querySelector('.lc-handoff-editor'), null)
    await click(query(document.body, '[data-lc-handoff-close]'))
    assert.equal(document.body.querySelector('[data-lc-handoff-message]'), null)
    await m.unmount()
  })

  test('shows the loading and writing states while requests are in flight', async () => {
    const draft = deferred<unknown>()
    const confirm = deferred<unknown>()
    server((call: FetchCall) => call.body.action === 'draft' ? draft.promise : confirm.promise)
    const m = await mount(h(Entry, { sessionId: 's1' }))
    await click(query(m.container, '[data-lc-handoff-record]'))
    await flush()
    assert.ok(text(document.body).includes(DICT_EN['handoff.loading']))
    assert.equal(document.body.querySelector('[data-lc-handoff-confirm]'), null)
    draft.resolve(valueReply(draftOf()))
    await until(() => document.body.querySelector('.lc-handoff-editor') !== null, 'editor never appeared')
    await click(query(document.body, '[data-lc-handoff-confirm]'))
    await flush()
    const button = query<HTMLButtonElement>(document.body, '[data-lc-handoff-confirm]')
    assert.equal(text(button), DICT_EN['handoff.writing'])
    assert.equal(button.disabled, true)
    assert.equal(query<HTMLButtonElement>(document.body, '[data-lc-handoff-regenerate]').disabled, true)
    confirm.resolve(valueReply(confirmOf()))
    await until(() => document.body.querySelector('[data-lc-handoff-message]') !== null, 'result never appeared')
    await m.unmount()
  })

  test('shows the archive note and archived results', async () => {
    server(valueReply(draftOf()), valueReply(confirmOf({ archived: '/w/.dsh/handoff/archive/old.md' })))
    const m = await mount(h(Entry, { sessionId: 's1' }))
    await openEditor(m)
    await click(query(document.body, '[data-lc-handoff-confirm]'))
    await until(() => document.body.querySelector('[data-lc-handoff-message]') !== null, 'result never appeared')
    assert.ok(text(document.body).includes('/w/.dsh/handoff/archive/old.md'))
    await m.unmount()
  })

  test('shows the stale file state from the draft response', async () => {
    server(valueReply(draftOf({ status: statusOf({ stale: true }) })))
    const m = await mount(h(Entry, { sessionId: 's1' }))
    await openEditor(m)
    assert.equal(query(document.body, '.lc-handoff-state').textContent, DICT_EN['handoff.status.stale'])
    await m.unmount()
  })

  test('copies the new-session message and reports clipboard failures', async () => {
    const respond = (call: FetchCall): unknown => call.body.action === 'draft' ? valueReply(draftOf()) : valueReply(confirmOf())
    server(respond)
    const m = await mount(h(Entry, { sessionId: 's1' }))
    await openEditor(m)
    await click(query(document.body, '[data-lc-handoff-confirm]'))
    await until(() => document.body.querySelector('[data-lc-handoff-copy]') !== null, 'copy button never appeared')
    const copied = vi.fn((_value: string) => Promise.resolve())
    clipboardOf(copied)
    await click(query(document.body, '[data-lc-handoff-copy]'))
    await until(() => text(query(document.body, '[data-lc-handoff-copy]')) === DICT_EN['handoff.copied'], 'copy label never updated')
    assert.equal(copied.mock.calls[0][0], confirmOf().message)
    await m.unmount()
    clipboardOf(() => Promise.reject(new Error('denied')))
    const m2 = await mount(h(Entry, { sessionId: 's2' }))
    await openEditor(m2)
    await click(query(document.body, '[data-lc-handoff-confirm]'))
    await until(() => document.body.querySelector('[data-lc-handoff-copy]') !== null, 'copy button never appeared')
    await click(query(document.body, '[data-lc-handoff-copy]'))
    await until(() => text(document.body).includes(DICT_EN['handoff.copyFailed']), 'copy failure never surfaced')
    await m2.unmount()
    Reflect.deleteProperty(navigator, 'clipboard')
    const m3 = await mount(h(Entry, { sessionId: 's3' }))
    await openEditor(m3)
    await click(query(document.body, '[data-lc-handoff-confirm]'))
    await until(() => document.body.querySelector('[data-lc-handoff-copy]') !== null, 'copy button never appeared')
    await click(query(document.body, '[data-lc-handoff-copy]'))
    await until(() => text(document.body).includes(DICT_EN['handoff.copyFailed']), 'missing clipboard never surfaced')
    await m3.unmount()
  })

  test('surfaces validation issues and regenerates the draft', async () => {
    const calls = server(invalidReply(), valueReply(draftOf({ text: 'second draft', status: statusOf({ exists: false }) })))
    const m = await mount(h(Entry, { sessionId: 's1' }))
    await click(query(m.container, '[data-lc-handoff-record]'))
    await until(() => document.body.querySelector('.lc-handoff-error') !== null, 'validation error never surfaced')
    const body = text(document.body)
    assert.ok(body.includes('HANDOFF validation failed.'))
    assert.ok(body.includes('Replace TODO.'))
    assert.ok(body.includes('Remove secret.'))
    assert.equal(queryAll(document.body, '.lc-handoff-issues li').length, 2)
    assert.equal(document.body.querySelector('.lc-handoff-editor'), null)
    assert.ok(document.body.querySelector('[data-lc-handoff-regenerate]') !== null)
    assert.equal(document.body.querySelector('[data-lc-handoff-confirm]'), null)
    await click(query(document.body, '[data-lc-handoff-regenerate]'))
    await until(() => document.body.querySelector('.lc-handoff-editor') !== null, 'regenerated draft never appeared')
    assert.equal(query<HTMLTextAreaElement>(document.body, '.lc-handoff-editor').value, 'second draft')
    assert.equal(calls.length, 2)
    assert.equal(document.body.querySelector('.lc-handoff-error'), null)
    assert.ok(text(document.body).includes(DICT_EN['handoff.status.missing']))
    await m.unmount()
  })

  test('surfaces plain errors and string rejections without issue lists', async () => {
    server(() => Promise.reject(new Error('network down')), () => Promise.reject('plain boom'))
    const m = await mount(h(Entry, { sessionId: 's1' }))
    await click(query(m.container, '[data-lc-handoff-record]'))
    await until(() => text(document.body).includes('network down'), 'plain error never surfaced')
    assert.equal(queryAll(document.body, '.lc-handoff-issues').length, 0)
    await click(query(document.body, '[data-lc-handoff-regenerate]'))
    await until(() => text(document.body).includes('plain boom'), 'string rejection never surfaced')
    await m.unmount()
  })

  test('keeps the draft after a conflict so the user can retry', async () => {
    const conflict = failureReply(200, {
      ok: false,
      error: {
        code: 'dsh-context/handoff-conflict',
        message: 'HANDOFF.md changed since the draft was created; regenerate the draft before writing.',
        currentHash: 'other-hash',
        baseHash: 'base-hash',
      },
    })
    const calls = server(valueReply(draftOf()), conflict, valueReply(confirmOf()))
    const m = await mount(h(Entry, { sessionId: 's1' }))
    await openEditor(m)
    await click(query(document.body, '[data-lc-handoff-confirm]'))
    await until(() => text(document.body).includes('HANDOFF.md changed since the draft was created'), 'conflict never surfaced')
    assert.ok(document.body.querySelector('.lc-handoff-editor') !== null)
    await click(query(document.body, '[data-lc-handoff-confirm]'))
    await until(() => document.body.querySelector('[data-lc-handoff-message]') !== null, 'retry never succeeded')
    assert.equal(calls.length, 3)
    assert.equal((calls[2].body as { baseHash: string }).baseHash, 'base-hash')
    await m.unmount()
  })

  test('regenerates while keeping controls disabled, then confirms with the new base hash', async () => {
    const second = deferred<unknown>()
    const calls = server(
      valueReply(draftOf()),
      (call: FetchCall) => call.body.action === 'draft' ? second.promise : valueReply(confirmOf()),
    )
    const m = await mount(h(Entry, { sessionId: 's1' }))
    await openEditor(m)
    await click(query(document.body, '[data-lc-handoff-regenerate]'))
    await flush()
    assert.ok(text(document.body).includes(DICT_EN['handoff.loading']))
    assert.equal(query<HTMLButtonElement>(document.body, '[data-lc-handoff-confirm]').disabled, true)
    second.resolve(valueReply(draftOf({ text: 'fresh draft', baseHash: 'new-base' })))
    await until(() => query<HTMLTextAreaElement>(document.body, '.lc-handoff-editor').value === 'fresh draft', 'second draft never replaced the editor')
    await click(query(document.body, '[data-lc-handoff-confirm]'))
    await until(() => document.body.querySelector('[data-lc-handoff-message]') !== null, 'result never appeared')
    assert.equal(calls.length, 3)
    assert.deepEqual(calls[2].body, { action: 'confirm', sessionId: 's1', markdown: 'fresh draft', baseHash: 'new-base' })
    await m.unmount()
  })

  test('closes on Escape, backdrop click, cancel, and session changes', async () => {
    server(valueReply(draftOf()))
    const m = await mount(h(Entry, { sessionId: 's1' }))
    await openEditor(m)
    await click(query(document.body, '.lc-handoff-card'))
    assert.ok(document.body.querySelector('.lc-handoff-editor') !== null)
    await keydown('Escape', window)
    assert.equal(document.body.querySelector('.lc-handoff-editor'), null)
    await openEditor(m)
    await click(query(document.body, '.lc-modal-backdrop'))
    assert.equal(document.body.querySelector('.lc-handoff-editor'), null)
    await openEditor(m)
    await click(query(document.body, '[data-lc-handoff-cancel]'))
    assert.equal(document.body.querySelector('.lc-handoff-editor'), null)
    await openEditor(m)
    await m.update(h(Entry, { sessionId: 's2' }))
    assert.equal(document.body.querySelector('.lc-handoff-editor'), null)
    await m.unmount()
  })

  test('drops in-flight draft and confirm responses after the modal closes', async () => {
    const lateDraft = deferred<unknown>()
    server(() => lateDraft.promise)
    const m = await mount(h(Entry, { sessionId: 's1' }))
    await click(query(m.container, '[data-lc-handoff-record]'))
    await flush()
    await click(query(document.body, '[data-lc-handoff-cancel]'))
    lateDraft.resolve(valueReply(draftOf()))
    await flush()
    assert.equal(document.body.querySelector('.lc-handoff-editor'), null)

    const rejectedDraft = deferred<unknown>()
    server(() => rejectedDraft.promise)
    await click(query(m.container, '[data-lc-handoff-record]'))
    await flush()
    await click(query(document.body, '[data-lc-handoff-cancel]'))
    rejectedDraft.reject(new Error('late failure'))
    await flush()
    assert.equal(document.body.querySelector('.lc-handoff-error'), null)

    const lateConfirm = deferred<unknown>()
    const lateReject = deferred<unknown>()
    server(
      valueReply(draftOf()),
      () => lateConfirm.promise,
      valueReply(draftOf()),
      () => lateReject.promise,
    )
    await openEditor(m)
    await click(query(document.body, '[data-lc-handoff-confirm]'))
    await flush()
    await click(query(document.body, '[data-lc-handoff-cancel]'))
    lateConfirm.resolve(valueReply(confirmOf()))
    await flush()
    assert.equal(document.body.querySelector('[data-lc-handoff-message]'), null)
    await openEditor(m)
    await click(query(document.body, '[data-lc-handoff-confirm]'))
    await flush()
    await click(query(document.body, '[data-lc-handoff-cancel]'))
    lateReject.reject(new Error('late confirm failure'))
    await flush()
    assert.equal(document.body.querySelector('.lc-handoff-error'), null)
    await m.unmount()
  })
})

function deferred<T>(): { promise: Promise<T>; resolve(value: T): void; reject(reason: unknown): void } {
  let resolve: (value: T) => void = () => {}
  let reject: (reason: unknown) => void = () => {}
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const HEAD: Headline = { tokens: 100, window: 1000, pct: 10, parts: [] }

const HEALTH: GaugeHealth = { level: 'watch', tokens: 420_000, pressurePct: 70, shrink: false, baseline: null, recent: [] }

function StubBar(): ReactElement {
  return h('div')
}

function StubLegend(): ReactElement {
  return h('div')
}

const Composition = makeCurrentComposition(makeKit(), StubBar, StubLegend)

describe('CurrentComposition handoff entry and navigation', () => {
  test('shows the entry with or without the health row and hides it without a session id', async () => {
    const m = await mount(h(Composition, { head: HEAD }))
    assert.equal(m.container.querySelector('[data-lc-handoff-bar]'), null)
    await m.update(h(Composition, { head: HEAD, health: HEALTH }))
    assert.ok(m.container.querySelector('[data-lc-handoff-bar] .lc-health') !== null)
    assert.equal(m.container.querySelector('[data-lc-handoff-record]'), null)
    await m.update(h(Composition, { head: HEAD, sessionId: 's1' }))
    assert.ok(m.container.querySelector('[data-lc-handoff-bar] [data-lc-handoff-record]') !== null)
    assert.equal(m.container.querySelector('.lc-health'), null)
    await m.update(h(Composition, { head: HEAD, health: HEALTH, sessionId: '' }))
    assert.equal(m.container.querySelector('[data-lc-handoff-record]'), null)
    assert.ok(m.container.querySelector('.lc-health') !== null)
    await m.unmount()
  })

  test('opens the handoff modal from the composition card', async () => {
    server(valueReply(draftOf()))
    const m = await mount(h(Composition, { head: HEAD, health: HEALTH, sessionId: 's1' }))
    await click(query(m.container, '[data-lc-handoff-record]'))
    await until(() => document.body.querySelector('.lc-handoff-editor') !== null, 'handoff modal never opened')
    assert.ok(text(document.body).includes(DICT_EN['handoff.record']))
    await m.unmount()
  })
})

function timelineData(): Record<string, unknown> {
  return {
    ok: true,
    contextWindow: 128000,
    current: { system: 100, tools: 200, user: 300, inject: 50, skill: 0, assistant: 400, tool: 150, total: 1200 },
    requests: [],
    events: [],
    nodes: [],
    droppedNodes: 0,
    archive: [],
  }
}

describe('handoff entry in the three context surfaces', () => {
  test('renders in the compact panel and opens the modal there', async () => {
    server(valueReply(draftOf()))
    const ctx = new TestClientCtx()
    const Section = makeContextSection(asClientCtx(ctx), makeKit(), createContextSettings())
    const m = await mount(h(Section, {
      sessionId: 's1',
      useProjection: (key: string) => key === 'contextTimeline' ? timelineData() : undefined,
    }))
    await flush()
    const button = query(m.container, '[data-lc-handoff-bar] [data-lc-handoff-record]')
    assert.ok(button !== null)
    await click(button)
    await until(() => document.body.querySelector('.lc-handoff-editor') !== null, 'handoff modal never opened from the panel')
    await m.unmount()
    const noId = await mount(h(Section, {
      sessionId: '',
      useProjection: (key: string) => key === 'contextTimeline' ? timelineData() : undefined,
    }))
    await flush()
    assert.equal(noId.container.querySelector('[data-lc-handoff-record]'), null)
    await noId.unmount()
  })

  test('renders in the full Context tab', async () => {
    const View = makeContextView(asClientCtx(new TestClientCtx()), makeKit(), createContextSettings(), makeAgentHeads())
    const m = await mount(h(View, {
      sessionId: 's1',
      useProjection: (key: string) => key === 'contextTimeline' ? timelineData() : undefined,
      useChat: <T>(sel: (snapshot: unknown) => T): T => sel({ legacy: { nodes: [] } }),
    }))
    assert.ok(m.container.querySelector('[data-lc-current] [data-lc-handoff-record]') !== null)
    await m.unmount()
  })

  test('renders in the /context modal', async () => {
    stubFetch(call => call.url.endsWith('api/dsh-context/handoff') ? valueReply(draftOf()) : jsonReply({ ok: false }, 404))
    const ctx = new TestClientCtx({ services: { sessions: new TestSessions() } })
    const Modal = makeContextModal(asClientCtx(ctx), makeKit(), createContextSettings())
    const m = await mount(h(Modal, {
      sessionId: 's1',
      useContextModal: () => true,
      useProjection: (key: string) => key === 'contextTimeline' ? timelineData() : undefined,
    }))
    assert.ok(document.body.querySelector('.lc-modal-card [data-lc-current] [data-lc-handoff-record]') !== null)
    await m.unmount()
  })
})

function suggestionOf(over: Partial<HandoffSuggestionValue> = {}): HandoffSuggestionValue {
  return {
    active: true,
    level: 'watch',
    reason: 'pressure',
    seq: 1,
    pressurePct: 65.2,
    shrink: false,
    cooldownRemaining: 0,
    ...over,
  }
}

describe('HandoffEntry suggestions', () => {
  test('queries the host suggestion for every health level and renders host wording', async () => {
    let current = suggestionOf()
    const calls = stubFetch(() => valueReply(current))
    const m = await mount(h(Entry, { sessionId: 's1', health: { ...HEALTH, level: 'healthy' }, seq: 1 }))
    await until(() => m.container.querySelector('[data-lc-handoff-suggestion="watch"]') !== null, 'watch suggestion never appeared')
    assert.deepEqual(calls[0].body, { action: 'suggestion', sessionId: 's1' })
    assert.ok(text(m.container).includes('Context is at 65%. Consider recording a checkpoint.'))
    current = suggestionOf({ level: 'handoff', reason: 'shrink', pressurePct: 72.6, shrink: true })
    await m.update(h(Entry, { sessionId: 's1', health: { ...HEALTH, level: 'watch' }, seq: 2 }))
    await until(() => m.container.querySelector('[data-lc-handoff-suggestion="handoff"]') !== null, 'handoff suggestion never appeared')
    assert.ok(text(m.container).includes('Output is shrinking at 73% context. Consider recording a checkpoint.'))
    current = suggestionOf({ level: 'handoff', reason: 'pressure', pressurePct: null })
    await m.update(h(Entry, { sessionId: 's1', health: { ...HEALTH, level: 'handoff' }, seq: 3 }))
    await until(() => text(m.container).includes('Context is at ?%. Consider recording a checkpoint soon.'), 'pressure wording never appeared')
    current = suggestionOf({ active: false, level: 'none', reason: 'healthy' })
    await m.update(h(Entry, { sessionId: 's1', health: { ...HEALTH, level: 'healthy' }, seq: 4 }))
    await until(() => m.container.querySelector('[data-lc-handoff-suggestion]') === null, 'suggestion never cleared')
    assert.equal(calls.length, 4)
    await m.update(h(Entry, { sessionId: 's1', health: undefined, seq: 5 }))
    await flush()
    assert.equal(calls.length, 4)
    assert.equal(m.container.querySelector('[data-lc-handoff-suggestion]'), null)
    await m.unmount()
  })

  test('hides inactive suggestions and stays quiet on failed suggestion requests', async () => {
    stubFetch(() => valueReply(suggestionOf({ active: false, level: 'none', reason: 'healthy', cooldownRemaining: 0 })))
    const inactive = await mount(h(Entry, { sessionId: 's1', health: HEALTH, seq: 1 }))
    await flush()
    await flush()
    assert.equal(inactive.container.querySelector('[data-lc-handoff-suggestion]'), null)
    await inactive.unmount()
    stubFetch(() => Promise.reject(new Error('offline')))
    const failed = await mount(h(Entry, { sessionId: 's2', health: HEALTH }))
    await flush()
    await flush()
    assert.equal(failed.container.querySelector('[data-lc-handoff-suggestion]'), null)
    await failed.unmount()
  })

  test('dismisses a suggestion and ignores a failed dismiss request', async () => {
    const calls = stubFetch(call => call.body.action === 'dismiss'
      ? valueReply(suggestionOf({ active: false, level: 'handoff', reason: 'dismissed', cooldownRemaining: 8 }))
      : valueReply(suggestionOf()))
    const m = await mount(h(Entry, { sessionId: 's1', health: HEALTH, seq: 1 }))
    await until(() => m.container.querySelector('[data-lc-handoff-suggestion]') !== null, 'suggestion never appeared')
    await click(query(m.container, '[data-lc-handoff-dismiss]'))
    await flush()
    assert.equal(m.container.querySelector('[data-lc-handoff-suggestion]'), null)
    assert.deepEqual(calls[1].body, { action: 'dismiss', sessionId: 's1' })
    await m.unmount()
    stubFetch(call => call.body.action === 'dismiss'
      ? Promise.reject(new Error('dismiss failed'))
      : valueReply(suggestionOf()))
    const failing = await mount(h(Entry, { sessionId: 's2', health: HEALTH, seq: 1 }))
    await until(() => failing.container.querySelector('[data-lc-handoff-suggestion]') !== null, 'suggestion never appeared')
    await click(query(failing.container, '[data-lc-handoff-dismiss]'))
    await flush()
    assert.equal(failing.container.querySelector('[data-lc-handoff-suggestion]'), null)
    await failing.unmount()
  })

  test('drops stale suggestion responses when the seq changes', async () => {
    const first = deferred<unknown>()
    const second = deferred<unknown>()
    const answers = [first, second]
    let index = 0
    stubFetch(() => answers[index++].promise)
    const m = await mount(h(Entry, { sessionId: 's1', health: HEALTH, seq: 1 }))
    await flush()
    await m.update(h(Entry, { sessionId: 's1', health: HEALTH, seq: 2 }))
    await flush()
    first.resolve(valueReply(suggestionOf()))
    await flush()
    assert.equal(m.container.querySelector('[data-lc-handoff-suggestion]'), null)
    second.resolve(valueReply(suggestionOf()))
    await until(() => m.container.querySelector('[data-lc-handoff-suggestion]') !== null, 'fresh suggestion never appeared')
    await m.unmount()
  })

  test('drops a stale failure when a newer suggestion request is already pending', async () => {
    const first = deferred<unknown>()
    const second = deferred<unknown>()
    const answers = [first, second]
    let index = 0
    stubFetch(() => answers[index++].promise)
    const m = await mount(h(Entry, { sessionId: 's1', health: HEALTH, seq: 1 }))
    await flush()
    await m.update(h(Entry, { sessionId: 's1', health: HEALTH, seq: 2 }))
    await flush()
    first.reject(new Error('old failure'))
    await flush()
    second.resolve(valueReply(suggestionOf()))
    await until(() => m.container.querySelector('[data-lc-handoff-suggestion]') !== null, 'fresh suggestion never appeared after stale failure')
    await m.unmount()
  })

  test('ignores a stale dismiss response once a newer suggestion request starts', async () => {
    const dismissReply = deferred<unknown>()
    const suggestionReply = deferred<unknown>()
    let suggestions = 0
    stubFetch(call => {
      if (call.body.action === 'dismiss') return dismissReply.promise
      suggestions += 1
      return suggestions === 1 ? valueReply(suggestionOf()) : suggestionReply.promise
    })
    const m = await mount(h(Entry, { sessionId: 's1', health: HEALTH, seq: 1 }))
    await until(() => m.container.querySelector('[data-lc-handoff-suggestion]') !== null, 'suggestion never appeared')
    await click(query(m.container, '[data-lc-handoff-dismiss]'))
    await flush()
    await m.update(h(Entry, { sessionId: 's1', health: HEALTH, seq: 2 }))
    await flush()
    dismissReply.resolve(valueReply(suggestionOf({ active: true, reason: 'pressure' })))
    await until(() => suggestions === 2, 'suggestion was never queried after the dismiss response')
    assert.equal(m.container.querySelector('[data-lc-handoff-suggestion]'), null)
    suggestionReply.resolve(valueReply(suggestionOf({ active: false, level: 'none', reason: 'healthy' })))
    await flush()
    assert.equal(m.container.querySelector('[data-lc-handoff-suggestion]'), null)
    await m.unmount()
  })

  test('waits for an in-flight dismiss before querying the suggestion again', async () => {
    const dismissReply = deferred<unknown>()
    const suggestionReply = deferred<unknown>()
    let suggestions = 0
    const calls = stubFetch(call => {
      if (call.body.action === 'dismiss') return dismissReply.promise
      suggestions += 1
      return suggestions === 1 ? valueReply(suggestionOf()) : suggestionReply.promise
    })
    const m = await mount(h(Entry, { sessionId: 's1', health: HEALTH, seq: 1 }))
    await until(() => m.container.querySelector('[data-lc-handoff-suggestion]') !== null, 'suggestion never appeared')
    await click(query(m.container, '[data-lc-handoff-dismiss]'))
    await flush()
    await m.update(h(Entry, { sessionId: 's1', health: HEALTH, seq: 2 }))
    await flush()
    assert.equal(calls.filter(call => call.body.action === 'suggestion').length, 1)
    dismissReply.resolve(valueReply(suggestionOf({ active: false, level: 'none', reason: 'dismissed', cooldownRemaining: 7 })))
    await until(() => calls.filter(call => call.body.action === 'suggestion').length === 2, 'suggestion was queried before the dismiss settled')
    suggestionReply.resolve(valueReply(suggestionOf()))
    await until(() => m.container.querySelector('[data-lc-handoff-suggestion]') !== null, 'fresh suggestion never appeared')
    await m.unmount()
  })

  test('drops a pending load when another seq change arrives while waiting for dismiss', async () => {
    const dismissReply = deferred<unknown>()
    const fresh = deferred<unknown>()
    let suggestions = 0
    stubFetch(call => {
      if (call.body.action === 'dismiss') return dismissReply.promise
      suggestions += 1
      return suggestions === 1 ? valueReply(suggestionOf()) : fresh.promise
    })
    const m = await mount(h(Entry, { sessionId: 's1', health: HEALTH, seq: 1 }))
    await until(() => m.container.querySelector('[data-lc-handoff-suggestion]') !== null, 'suggestion never appeared')
    await click(query(m.container, '[data-lc-handoff-dismiss]'))
    await flush()
    await m.update(h(Entry, { sessionId: 's1', health: HEALTH, seq: 2 }))
    await flush()
    await m.update(h(Entry, { sessionId: 's1', health: HEALTH, seq: 3 }))
    await flush()
    dismissReply.resolve(valueReply(suggestionOf({ active: false, level: 'none', reason: 'dismissed', cooldownRemaining: 7 })))
    await until(() => suggestions === 2, 'only the latest pending load should query the suggestion')
    fresh.resolve(valueReply(suggestionOf()))
    await until(() => m.container.querySelector('[data-lc-handoff-suggestion]') !== null, 'latest suggestion never appeared')
    await m.unmount()
  })

  test('hides a suggestion when switching sessions until the new session responds', async () => {
    const next = deferred<unknown>()
    stubFetch(call => call.body.sessionId === 's1' ? valueReply(suggestionOf()) : next.promise)
    const m = await mount(h(Entry, { sessionId: 's1', health: HEALTH, seq: 1 }))
    await until(() => m.container.querySelector('[data-lc-handoff-suggestion]') !== null, 'suggestion never appeared')
    await m.update(h(Entry, { sessionId: 's2', health: HEALTH, seq: 1 }))
    await flush()
    assert.equal(m.container.querySelector('[data-lc-handoff-suggestion]'), null)
    next.resolve(valueReply(suggestionOf({ pressurePct: 88 })))
    await until(() => text(m.container).includes('Context is at 88%'), 'new session suggestion never appeared')
    await m.unmount()
  })

  test('hides the suggestion after confirming a handoff without an extra dismiss request', async () => {
    const calls = stubFetch(call => {
      if (call.body.action === 'suggestion') return valueReply(suggestionOf())
      if (call.body.action === 'draft') return valueReply(draftOf())
      return valueReply(confirmOf())
    })
    const m = await mount(h(Entry, { sessionId: 's1', health: HEALTH, seq: 1 }))
    await until(() => m.container.querySelector('[data-lc-handoff-suggestion]') !== null, 'suggestion never appeared')
    await openEditor(m)
    await click(query(document.body, '[data-lc-handoff-confirm]'))
    await until(() => document.body.querySelector('[data-lc-handoff-message]') !== null, 'result never appeared')
    assert.equal(m.container.querySelector('[data-lc-handoff-suggestion]'), null)
    assert.deepEqual(calls.map(call => call.body.action), ['suggestion', 'draft', 'confirm'])
    await m.unmount()
  })

  test('keeps the suggestion hidden when confirming with an inactive suggestion', async () => {
    const calls = stubFetch(call => {
      if (call.body.action === 'suggestion') return valueReply(suggestionOf({ active: false, level: 'none', reason: 'cooldown', cooldownRemaining: 4 }))
      if (call.body.action === 'draft') return valueReply(draftOf())
      return valueReply(confirmOf())
    })
    const m = await mount(h(Entry, { sessionId: 's1', health: HEALTH, seq: 1 }))
    await flush()
    assert.equal(m.container.querySelector('[data-lc-handoff-suggestion]'), null)
    await openEditor(m)
    await click(query(document.body, '[data-lc-handoff-confirm]'))
    await until(() => document.body.querySelector('[data-lc-handoff-message]') !== null, 'result never appeared')
    assert.deepEqual(calls.map(call => call.body.action), ['suggestion', 'draft', 'confirm'])
    await m.unmount()
  })

  test('drops an in-flight suggestion response that arrives after a confirm', async () => {
    const late = deferred<unknown>()
    let suggestions = 0
    stubFetch(call => {
      if (call.body.action === 'suggestion') {
        suggestions += 1
        return suggestions === 1 ? valueReply(suggestionOf()) : late.promise
      }
      if (call.body.action === 'draft') return valueReply(draftOf())
      return valueReply(confirmOf())
    })
    const m = await mount(h(Entry, { sessionId: 's1', health: HEALTH, seq: 1 }))
    await until(() => m.container.querySelector('[data-lc-handoff-suggestion]') !== null, 'suggestion never appeared')
    await m.update(h(Entry, { sessionId: 's1', health: HEALTH, seq: 2 }))
    await flush()
    await openEditor(m)
    await click(query(document.body, '[data-lc-handoff-confirm]'))
    await until(() => document.body.querySelector('[data-lc-handoff-message]') !== null, 'result never appeared')
    late.resolve(valueReply(suggestionOf()))
    await flush()
    assert.equal(m.container.querySelector('[data-lc-handoff-suggestion]'), null)
    await m.unmount()
  })

  test('does not wait for another session pending dismiss and keeps its own dismissal', async () => {
    const dismissA = deferred<unknown>()
    const dismissB = deferred<unknown>()
    stubFetch(call => {
      if (call.body.action === 'dismiss') return call.body.sessionId === 's1' ? dismissA.promise : dismissB.promise
      return call.body.sessionId === 's1' ? valueReply(suggestionOf()) : valueReply(suggestionOf({ pressurePct: 88 }))
    })
    const m = await mount(h(Entry, { sessionId: 's1', health: HEALTH, seq: 1 }))
    await until(() => m.container.querySelector('[data-lc-handoff-suggestion]') !== null, 'suggestion never appeared')
    await click(query(m.container, '[data-lc-handoff-dismiss]'))
    await flush()
    await m.update(h(Entry, { sessionId: 's2', health: HEALTH, seq: 1 }))
    await until(() => text(m.container).includes('Context is at 88%'), 'the second session was blocked by the pending dismiss')
    await click(query(m.container, '[data-lc-handoff-dismiss]'))
    await flush()
    dismissA.resolve(valueReply(suggestionOf({ active: false, level: 'none', reason: 'dismissed', cooldownRemaining: 7 })))
    await flush()
    assert.equal(m.container.querySelector('[data-lc-handoff-suggestion]'), null)
    dismissB.resolve(valueReply(suggestionOf({ active: false, level: 'none', reason: 'dismissed', cooldownRemaining: 8 })))
    await flush()
    assert.equal(m.container.querySelector('[data-lc-handoff-suggestion]'), null)
    await m.unmount()
  })

  test('does not resurrect the old suggestion after switching away and back', async () => {
    const secondS1 = deferred<unknown>()
    const s2Reply = deferred<unknown>()
    let s1Calls = 0
    stubFetch(call => {
      if (call.body.sessionId === 's1') {
        s1Calls += 1
        return s1Calls === 1 ? valueReply(suggestionOf()) : secondS1.promise
      }
      return s2Reply.promise
    })
    const m = await mount(h(Entry, { sessionId: 's1', health: HEALTH, seq: 1 }))
    await until(() => m.container.querySelector('[data-lc-handoff-suggestion]') !== null, 'suggestion never appeared')
    await m.update(h(Entry, { sessionId: 's2', health: HEALTH, seq: 1 }))
    await flush()
    assert.equal(m.container.querySelector('[data-lc-handoff-suggestion]'), null)
    await m.update(h(Entry, { sessionId: 's1', health: HEALTH, seq: 1 }))
    await flush()
    assert.equal(m.container.querySelector('[data-lc-handoff-suggestion]'), null)
    secondS1.resolve(valueReply(suggestionOf({ pressurePct: 77 })))
    await until(() => text(m.container).includes('Context is at 77%'), 'the requery for s1 never rendered')
    await m.unmount()
  })
})
