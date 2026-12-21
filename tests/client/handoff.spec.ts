import assert from 'node:assert/strict'
import { afterEach, describe, test, vi } from 'vitest'
import { stubFetch, valueReply, failureReply } from './helpers/fetch'
import {
  HandoffApiError,
  decodeHandoffConfirm,
  decodeHandoffDraft,
  decodeHandoffStatus,
  decodeHandoffSuggestion,
  fetchHandoffConfirm,
  fetchHandoffDraft,
  fetchHandoffDismiss,
  fetchHandoffStatus,
  fetchHandoffSuggestion,
} from '../../src/client/handoff'
import type { HandoffFrontMatter } from '../../src/shared/handoff'

const FRONT: HandoffFrontMatter = {
  handoff_version: 1,
  handoff_id: 'ho-20261221-abc123',
  source_session: 'sess-1',
  source_seq: 12,
  created_at: '2026-12-21T02:11:12.000Z',
  status: 'confirmed',
}

const STATUS = {
  path: 'F:\\repo\\HANDOFF.md',
  exists: true,
  hash: '0123456789abcdef',
  mtime: 1700000000000,
  stale: true,
  expectedHash: 'deadbeef',
  handoffId: 'ho-20261221-abc123',
  handoffStatus: 'stale',
  verifiedAt: '2026-12-21T03:00:00.000Z',
}

const SESSION = { id: 'sess-1', seq: 12, title: 'Handoff work' }

const DRAFT = {
  text: '# HANDOFF — T',
  path: 'F:\\repo\\HANDOFF.md',
  hash: 'drafthash',
  baseHash: 'basehash',
  frontMatter: FRONT,
  status: STATUS,
  session: SESSION,
}

const CONFIRM = {
  path: 'F:\\repo\\HANDOFF.md',
  hash: 'finalhash',
  handoffId: 'ho-20261221-abc123',
  archived: 'F:\\repo\\.dsh\\handoff\\archive\\20261221-101112-ho-20261221-abc123.md',
  bytes: 2048,
  lines: 17,
  frontMatter: FRONT,
  message: 'Please read the handoff file first: F:\\repo\\HANDOFF.md',
}

function apiError(error: unknown): HandoffApiError {
  assert.ok(error instanceof HandoffApiError)
  return error
}

function without(record: object, key: string): Record<string, unknown> {
  const copy: Record<string, unknown> = {}
  for (const [name, value] of Object.entries(record))
    if (name !== key) copy[name] = value
  return copy
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('handoff wire decoders', () => {
  test('decodes status values, nulls, and rejects malformed shapes', () => {
    assert.equal(decodeHandoffStatus(null), null)
    assert.equal(decodeHandoffStatus({ path: 'p' }), null)
    assert.equal(decodeHandoffStatus({ path: 'p', exists: 'yes' }), null)
    const minimal = decodeHandoffStatus({ path: 'p', exists: false, stale: false })
    assert.deepEqual(minimal, {
      path: 'p',
      exists: false,
      hash: null,
      mtime: null,
      stale: false,
      expectedHash: null,
      handoffId: null,
      handoffStatus: null,
      verifiedAt: null,
    })
    assert.deepEqual(decodeHandoffStatus(STATUS), STATUS)
    for (const name of ['draft', 'confirmed', 'stale', 'archived'])
      assert.equal(decodeHandoffStatus({ path: 'p', exists: true, handoffStatus: name })?.handoffStatus, name)
    assert.equal(decodeHandoffStatus({ path: 'p', exists: true, handoffStatus: 'unknown' })?.handoffStatus, null)
    assert.equal(decodeHandoffStatus({ path: 'p', exists: true, mtime: 'x' })?.mtime, null)
    assert.equal(decodeHandoffStatus({ path: 'p', exists: true, mtime: Number.NaN })?.mtime, null)
    assert.equal(decodeHandoffStatus({ path: 'p', exists: true, hash: 7, handoffId: 3, verifiedAt: 5, expectedHash: false })?.hash, null)
  })

  test('decodes draft values and validates required fields', () => {
    assert.equal(decodeHandoffDraft(null), null)
    for (const key of ['text', 'path', 'hash'])
      assert.equal(decodeHandoffDraft(without(DRAFT, key)), null, key)
    assert.equal(decodeHandoffDraft({ ...DRAFT, frontMatter: null }), null)
    for (const key of ['handoff_version', 'handoff_id', 'source_session', 'source_seq', 'created_at', 'status'])
      assert.equal(decodeHandoffDraft({ ...DRAFT, frontMatter: without(FRONT, key) }), null, key)
    assert.equal(decodeHandoffDraft({ ...DRAFT, status: { path: 'p' } }), null)
    assert.equal(decodeHandoffDraft({ ...DRAFT, session: null }), null)
    assert.equal(decodeHandoffDraft({ ...DRAFT, session: { seq: 1 } }), null)
    assert.equal(decodeHandoffDraft({ ...DRAFT, session: { id: 's' } }), null)
    assert.deepEqual(decodeHandoffDraft(DRAFT), DRAFT)
    const sparse = decodeHandoffDraft({ ...DRAFT, baseHash: null, session: { id: 's', seq: 1 } })
    assert.equal(sparse?.baseHash, null)
    assert.equal(sparse?.session.title, null)
  })

  test('decodes confirm values and validates required fields', () => {
    assert.equal(decodeHandoffConfirm(null), null)
    for (const key of ['path', 'hash', 'handoffId', 'bytes', 'lines', 'message'])
      assert.equal(decodeHandoffConfirm(without(CONFIRM, key)), null, key)
    assert.equal(decodeHandoffConfirm({ ...CONFIRM, frontMatter: null }), null)
    assert.deepEqual(decodeHandoffConfirm(CONFIRM), CONFIRM)
    const sparse = decodeHandoffConfirm({ ...CONFIRM, archived: null })
    assert.equal(sparse?.archived, null)
  })
})

describe('handoff API client', () => {
  test('fetches status with optional expected hashes', async () => {
    const calls = stubFetch(() => valueReply(STATUS))
    const first = await fetchHandoffStatus('sess-1')
    assert.deepEqual(first, STATUS)
    assert.equal(calls[0].url, 'api/dsh-context/handoff')
    assert.equal(calls[0].method, 'POST')
    assert.deepEqual(calls[0].body, { action: 'status', sessionId: 'sess-1' })
    await fetchHandoffStatus('sess-1', 'expected')
    assert.deepEqual(calls[1].body, { action: 'status', sessionId: 'sess-1', expectedHash: 'expected' })
    await fetchHandoffStatus('sess-1', null)
    assert.deepEqual(calls[2].body, { action: 'status', sessionId: 'sess-1', expectedHash: null })
  })

  test('fetches drafts and confirms with the expected request bodies', async () => {
    const calls = stubFetch(call => valueReply(call.body.action === 'draft' ? DRAFT : CONFIRM))
    assert.deepEqual(await fetchHandoffDraft('sess-1'), DRAFT)
    assert.deepEqual(calls[0].body, { action: 'draft', sessionId: 'sess-1' })
    assert.deepEqual(await fetchHandoffConfirm({ sessionId: 'sess-1', markdown: 'body', baseHash: 'base' }), CONFIRM)
    assert.deepEqual(calls[1].body, { action: 'confirm', sessionId: 'sess-1', markdown: 'body', baseHash: 'base' })
    await fetchHandoffConfirm({ sessionId: 'sess-1', markdown: 'body', baseHash: null })
    assert.equal(calls[2].body.baseHash, null)
  })

  test('throws malformed-value errors for each route action', async () => {
    stubFetch(() => valueReply({ nope: true }))
    await assert.rejects(fetchHandoffStatus('s'), (error: unknown) => {
      assert.equal(apiError(error).code, 'dsh-context/handoff-response')
      assert.match(apiError(error).message, /malformed status data/)
      return true
    })
    await assert.rejects(fetchHandoffDraft('s'), (error: unknown) => {
      assert.match(apiError(error).message, /malformed draft data/)
      return true
    })
    await assert.rejects(fetchHandoffConfirm({ sessionId: 's', markdown: 'm', baseHash: null }), (error: unknown) => {
      assert.match(apiError(error).message, /malformed confirm data/)
      return true
    })
  })

  test('surfaces host errors with issues and the conflicting hash', async () => {
    stubFetch(() => failureReply(200, {
      ok: false,
      error: {
        code: 'dsh-context/handoff-invalid',
        message: 'HANDOFF validation failed.',
        issues: [
          { code: 'placeholder', message: 'Replace TODO.' },
          null,
          { code: 1, message: 'bad' },
          { code: 'secret', message: 'Remove the secret.' },
        ],
        currentHash: 'current',
      },
    }))
    await assert.rejects(fetchHandoffDraft('s'), (error: unknown) => {
      const failure = apiError(error)
      assert.equal(failure.code, 'dsh-context/handoff-invalid')
      assert.equal(failure.message, 'HANDOFF validation failed.')
      assert.deepEqual(failure.issues, [
        { code: 'placeholder', message: 'Replace TODO.' },
        { code: 'secret', message: 'Remove the secret.' },
      ])
      assert.equal(failure.currentHash, 'current')
      return true
    })
    stubFetch(() => failureReply(400, { ok: false, error: { issues: 'not-an-array' } }))
    await assert.rejects(fetchHandoffStatus('s'), (error: unknown) => {
      const failure = apiError(error)
      assert.equal(failure.code, 'dsh-context/handoff-error')
      assert.equal(failure.message, 'The handoff request failed.')
      assert.deepEqual(failure.issues, [])
      assert.equal(failure.currentHash, null)
      return true
    })
    stubFetch(() => failureReply(500, { ok: false }))
    await assert.rejects(fetchHandoffStatus('s'), (error: unknown) => {
      assert.equal(apiError(error).code, 'dsh-context/handoff-error')
      return true
    })
  })

  test('reports unreadable responses, HTTP failures, and network errors', async () => {
    stubFetch(() => failureReply(200, 'not an object'))
    await assert.rejects(fetchHandoffStatus('s'), (error: unknown) => {
      const failure = apiError(error)
      assert.equal(failure.code, 'dsh-context/handoff-response')
      assert.match(failure.message, /unreadable response/)
      return true
    })
    stubFetch(() => ({ ok: false, status: 502, json: async () => { throw new Error('no json') } }))
    await assert.rejects(fetchHandoffStatus('s'), (error: unknown) => {
      const failure = apiError(error)
      assert.equal(failure.code, 'dsh-context/handoff-response')
      assert.match(failure.message, /HTTP 502/)
      return true
    })
    stubFetch(() => failureReply(200, ['array']))
    await assert.rejects(fetchHandoffStatus('s'), (error: unknown) => {
      assert.equal(apiError(error).code, 'dsh-context/handoff-error')
      assert.equal(apiError(error).message, 'The handoff request failed.')
      return true
    })
    vi.stubGlobal('fetch', () => Promise.reject(new Error('offline')))
    await assert.rejects(fetchHandoffStatus('s'), (error: unknown) => {
      const failure = apiError(error)
      assert.equal(failure.code, 'network')
      assert.equal(failure.message, 'offline')
      return true
    })
    vi.stubGlobal('fetch', () => Promise.reject('refused'))
    await assert.rejects(fetchHandoffStatus('s'), (error: unknown) => {
      const failure = apiError(error)
      assert.equal(failure.code, 'network')
      assert.equal(failure.message, 'refused')
      return true
    })
  })
})

const SUGGESTION = {
  active: true,
  level: 'handoff',
  reason: 'shrink',
  seq: 12,
  pressurePct: 72.5,
  shrink: true,
  cooldownRemaining: 0,
}

describe('handoff suggestion wire', () => {
  test('decodes valid suggestions and tolerates a missing pressure', () => {
    assert.equal(decodeHandoffSuggestion(null), null)
    assert.deepEqual(decodeHandoffSuggestion(SUGGESTION), SUGGESTION)
    const sparse = decodeHandoffSuggestion({ ...SUGGESTION, pressurePct: null })
    assert.equal(sparse?.pressurePct, null)
    assert.equal(decodeHandoffSuggestion({ ...SUGGESTION, pressurePct: undefined })?.pressurePct, null)
    for (const level of ['none', 'watch', 'handoff'])
      assert.equal(decodeHandoffSuggestion({ ...SUGGESTION, level, active: false })?.level, level)
    assert.equal(decodeHandoffSuggestion({ ...SUGGESTION, level: 'watch', reason: 'pressure' })?.level, 'watch')
    assert.equal(decodeHandoffSuggestion({ ...SUGGESTION, level: 'handoff', reason: 'pressure' })?.level, 'handoff')
    for (const reason of ['healthy', 'unknown', 'pressure', 'shrink', 'cooldown', 'dismissed', 'unavailable'])
      assert.equal(decodeHandoffSuggestion({ ...SUGGESTION, reason, active: false })?.reason, reason)
  })

  test('rejects malformed suggestion shapes', () => {
    for (const key of ['active', 'seq', 'shrink', 'cooldownRemaining'])
      assert.equal(decodeHandoffSuggestion(without(SUGGESTION, key)), null, key)
    assert.equal(decodeHandoffSuggestion({ ...SUGGESTION, active: 'yes' }), null)
    assert.equal(decodeHandoffSuggestion({ ...SUGGESTION, seq: '12' }), null)
    assert.equal(decodeHandoffSuggestion({ ...SUGGESTION, seq: Number.NaN }), null)
    assert.equal(decodeHandoffSuggestion({ ...SUGGESTION, shrink: 1 }), null)
    assert.equal(decodeHandoffSuggestion({ ...SUGGESTION, cooldownRemaining: '0' }), null)
    assert.equal(decodeHandoffSuggestion({ ...SUGGESTION, cooldownRemaining: Number.POSITIVE_INFINITY }), null)
    assert.equal(decodeHandoffSuggestion({ ...SUGGESTION, level: 'high' }), null)
    assert.equal(decodeHandoffSuggestion({ ...SUGGESTION, reason: 'other' }), null)
    assert.equal(decodeHandoffSuggestion({ ...SUGGESTION, pressurePct: '72' }), null)
    assert.equal(decodeHandoffSuggestion({ ...SUGGESTION, pressurePct: Number.NaN }), null)
    assert.equal(decodeHandoffSuggestion({ ...SUGGESTION, active: true, level: 'none' }), null)
    assert.equal(decodeHandoffSuggestion({ ...SUGGESTION, active: true, reason: 'healthy' }), null)
    assert.equal(decodeHandoffSuggestion({ ...SUGGESTION, active: true, reason: 'dismissed' }), null)
  })

  test('fetches and dismisses suggestions through the handoff route', async () => {
    const calls = stubFetch(call => valueReply(call.body.action === 'dismiss' ? { ...SUGGESTION, active: false, reason: 'dismissed', cooldownRemaining: 8 } : SUGGESTION))
    assert.deepEqual(await fetchHandoffSuggestion('sess-1'), SUGGESTION)
    assert.deepEqual(calls[0].body, { action: 'suggestion', sessionId: 'sess-1' })
    const dismissed = await fetchHandoffDismiss('sess-1')
    assert.equal(dismissed.active, false)
    assert.equal(dismissed.reason, 'dismissed')
    assert.deepEqual(calls[1].body, { action: 'dismiss', sessionId: 'sess-1' })
  })

  test('throws malformed-value errors for suggestion actions', async () => {
    stubFetch(() => valueReply({ nope: true }))
    await assert.rejects(fetchHandoffSuggestion('s'), (error: unknown) => {
      const failure = apiError(error)
      assert.equal(failure.code, 'dsh-context/handoff-response')
      assert.match(failure.message, /malformed suggestion data/)
      return true
    })
    await assert.rejects(fetchHandoffDismiss('s'), (error: unknown) => {
      assert.match(apiError(error).message, /malformed dismiss data/)
      return true
    })
  })
})
