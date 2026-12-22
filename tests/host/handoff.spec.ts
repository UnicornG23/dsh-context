import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, test } from 'vitest'
import { fakeCtx, connectionOf, postJson, type FakeCtx, type FakeRoute } from './helpers/ctx'
import { HANDOFF_ROUTE, latestUserRequestOf, readGitState, watchHandoffRoute, type HandoffRouteOptions } from '../../src/host/handoff'
import { buildHandoffDraft, handoffHash, handoffMetaOf, newHandoffId } from '../../src/shared/handoff'

const NOW = new Date(2026, 11, 21, 10, 11, 12)

const roots: string[] = []

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join('.tmp', 'dsh-context-handoff-'))
  roots.push(dir)
  return resolve(dir)
}

async function outsideDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-context-handoff-'))
  roots.push(dir)
  return resolve(dir)
}

afterEach(async () => {
  for (const dir of roots.splice(0)) await rm(dir, { recursive: true, force: true })
})

function markdown(over: { title?: string; goal?: string; done?: string; nextAction?: string; extra?: string } = {}): string {
  return [
    `# HANDOFF — ${over.title ?? 'Ship it'}`,
    '',
    '## Goal',
    over.goal ?? 'Ship the handoff save point.',
    '',
    '## State',
    'In progress.',
    '',
    '## Done',
    over.done ?? '- `src/host/handoff.ts` added',
    '',
    '## Verified',
    '- Not run: manual check',
    '',
    '## Decisions',
    '',
    '## Blockers & Assumptions',
    '',
    '## Next action (single)',
    over.nextAction ?? 'Run the handoff tests.',
    '',
    '## Do not',
    '- Do not edit the profile',
    '',
    '## Pointers',
    '- `src/host/handoff.ts`',
    ...over.extra === undefined ? [] : [over.extra],
    '',
  ].join('\n')
}

interface SessionOptions {
  workspace?: string
  id?: string
  title?: string
  cursor?: number
  events?: unknown[]
  header?: Record<string, unknown> | null
  dispose?: boolean
}

function observationOf(options: SessionOptions = {}): { obs: Record<string, unknown>; disposed: () => number } {
  let disposed = 0
  const header = options.header === undefined
    ? { id: options.id ?? 'sess-1', cwd: options.workspace, title: options.title ?? 'Handoff work' }
    : options.header
  const obs: Record<string, unknown> = {
    header,
    events: options.events ?? [],
    ...options.cursor === undefined ? {} : { cursor: options.cursor },
    ...options.dispose === false ? {} : { [Symbol.dispose]() { disposed += 1 } },
  }
  return { obs, disposed: () => disposed }
}

interface Armed {
  fake: FakeCtx
  captured: FakeRoute
  call(body?: unknown): Promise<Record<string, unknown>>
}

function armed(
  observe: unknown,
  route: HandoffRouteOptions = {},
  serviceGetters?: Record<string, () => unknown>,
  projections?: unknown,
): Armed {
  const fake = fakeCtx({
    connection: connectionOf(),
    sessionQuery: { observeSession: observe },
  }, {
    ...serviceGetters === undefined ? {} : { serviceGetters },
    ...projections === undefined ? {} : { sessionProjections: projections },
  })
  watchHandoffRoute(fake.ctx, route)
  assert.ok(fake.captured.fetch !== undefined)
  return {
    fake,
    captured: fake.captured,
    call: async (body?: unknown) => postJson(fake.captured, HANDOFF_ROUTE, body),
  }
}

function valueOf(response: Record<string, unknown>): Record<string, unknown> {
  assert.equal(response.ok, true, JSON.stringify(response))
  return response.value as Record<string, unknown>
}

function errorOf(response: Record<string, unknown>): Record<string, unknown> {
  assert.equal(response.ok, false, JSON.stringify(response))
  return response.error as Record<string, unknown>
}

async function writeHandoff(workspace: string, text: string): Promise<void> {
  await writeFile(join(workspace, 'HANDOFF.md'), text, 'utf8')
}

describe('handoff route: status', () => {
  test('mounts the route and reports absent, stale, and fresh file state', async () => {
    const workspace = await tempDir()
    const session = observationOf({ workspace, cursor: 7 })
    const h = armed(() => Promise.resolve(session.obs))
    assert.equal(h.captured.path, HANDOFF_ROUTE)
    assert.deepEqual(h.fake.routes.get(HANDOFF_ROUTE)?.methods, ['POST'])
    assert.equal(h.fake.routes.get(HANDOFF_ROUTE)?.requestBody, 'buffered')
    const empty = valueOf(await h.call({ action: 'status', sessionId: 'sess-1' }))
    assert.equal(empty.path, join(resolve(workspace), 'HANDOFF.md'))
    assert.equal(empty.exists, false)
    assert.equal(empty.hash, null)
    assert.equal(empty.mtime, null)
    assert.equal(empty.stale, false)
    assert.equal(empty.expectedHash, null)
    assert.equal(empty.handoffId, null)
    assert.equal(empty.handoffStatus, null)
    assert.equal(empty.verifiedAt, null)
    assert.equal(session.disposed(), 1)
    const text = '---\nhandoff_version: 1\nhandoff_id: ho-20261221-abc123\nsource_session: s1\nsource_seq: 3\ncreated_at: 2026-12-21T02:11:12.000Z\nstatus: confirmed\nverified_at: 2026-12-21T03:00:00.000Z\n---\n\n# HANDOFF — T\n'
    await writeHandoff(workspace, text)
    const hash = handoffHash(text)
    const stale = valueOf(await h.call({ action: 'status', sessionId: 'sess-1', expectedHash: 'deadbeef' }))
    assert.equal(stale.exists, true)
    assert.equal(stale.hash, hash)
    assert.equal(typeof stale.mtime, 'number')
    assert.equal(stale.stale, true)
    assert.equal(stale.expectedHash, 'deadbeef')
    assert.equal(stale.handoffId, 'ho-20261221-abc123')
    assert.equal(stale.handoffStatus, 'confirmed')
    assert.equal(stale.verifiedAt, '2026-12-21T03:00:00.000Z')
    const fresh = valueOf(await h.call({ action: 'status', sessionId: 'sess-1', expectedHash: hash }))
    assert.equal(fresh.stale, false)
    const noExpected = valueOf(await h.call({ action: 'status', sessionId: 'sess-1' }))
    assert.equal(noExpected.stale, false)
    assert.equal(noExpected.expectedHash, null)
    const absentExpected = valueOf(await h.call({ action: 'status', sessionId: 'sess-1', expectedHash: null }))
    assert.equal(absentExpected.stale, true)
  })

  test('reports unsafe, unreadable, and unresolvable session workspaces', async () => {
    const workspace = await tempDir()
    await mkdir(join(workspace, 'HANDOFF.md'))
    const dirObs = observationOf({ workspace })
    const dirRoute = armed(() => Promise.resolve(dirObs.obs))
    assert.equal(errorOf(await dirRoute.call({ action: 'status', sessionId: 'sess-1' })).code, 'dsh-context/handoff-unsafe-path')
    const linkWorkspace = await tempDir()
    const target = await tempDir()
    await symlink(target, join(linkWorkspace, 'HANDOFF.md'), 'junction')
    const linkObs = observationOf({ workspace: linkWorkspace })
    const linkRoute = armed(() => Promise.resolve(linkObs.obs))
    assert.equal(errorOf(await linkRoute.call({ action: 'status', sessionId: 'sess-1' })).code, 'dsh-context/handoff-unsafe-path')
    const invalidPath = `bad\u0000name`
    const fileObs = observationOf({ workspace: invalidPath })
    const fileRoute = armed(() => Promise.resolve(fileObs.obs))
    const ioError = errorOf(await fileRoute.call({ action: 'status', sessionId: 'sess-1' }))
    assert.equal(ioError.code, 'dsh-context/handoff-io')
    const noCwd = observationOf({ header: { id: 'sess-1' }, dispose: false })
    const noCwdRoute = armed(() => Promise.resolve(noCwd.obs))
    const noCwdError = errorOf(await noCwdRoute.call({ action: 'status', sessionId: 'sess-1' }))
    assert.equal(noCwdError.code, 'dsh-context/handoff-no-workspace')
  })

  test('validates the request envelope and body fields', async () => {
    const workspace = await tempDir()
    const h = armed(() => Promise.resolve(observationOf({ workspace }).obs))
    const badJson = await h.fake.captured.fetch!(new Request(`http://dsh.test${HANDOFF_ROUTE}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{bad',
    }))
    assert.equal((await badJson.json() as { error: { code: string } }).error.code, 'dsh-context/bad-request')
    assert.equal(errorOf(await h.call([1, 2])).code, 'dsh-context/bad-request')
    assert.equal(errorOf(await h.call({ action: 'status' })).code, 'dsh-context/bad-request')
    assert.equal(errorOf(await h.call({ action: 'status', sessionId: '' })).code, 'dsh-context/bad-request')
    assert.equal(errorOf(await h.call({ action: 'nope', sessionId: 'sess-1' })).code, 'dsh-context/bad-request')
    assert.equal(errorOf(await h.call({ action: 'status', sessionId: 'sess-1', expectedHash: 5 })).code, 'dsh-context/bad-request')
    assert.equal(errorOf(await h.call({ action: 'status', sessionId: 'sess-1', expectedHash: 'x'.repeat(129) })).code, 'dsh-context/bad-request')
    assert.equal(errorOf(await h.call({ action: 'confirm', sessionId: 'sess-1' })).code, 'dsh-context/bad-request')
    assert.equal(errorOf(await h.call({ action: 'confirm', sessionId: 'sess-1', markdown: '  ' })).code, 'dsh-context/bad-request')
    assert.equal(errorOf(await h.call({ action: 'confirm', sessionId: 'sess-1', markdown: 'x' })).code, 'dsh-context/bad-request')
    assert.equal(errorOf(await h.call({ action: 'confirm', sessionId: 'sess-1', markdown: 'x', baseHash: 4 })).code, 'dsh-context/bad-request')
  })
})

describe('handoff route: draft', () => {
  test('builds the deterministic draft from session, git, and workspace facts', async () => {
    const workspace = await tempDir()
    const events = [
      { seq: 2, type: 'assistant/message' },
      { seq: 5, type: 'user/message', data: { message: { content: [{ type: 'text', text: '  last   user request  ' }] } } },
      { seq: 3, type: 'assistant/message' },
    ]
    let sequence = 0
    const observe = () => Promise.resolve(observationOf({ workspace, id: 'header-id', title: 'Handoff work', events }).obs)
    const h = armed(observe, {
      now: () => NOW,
      git: async () => ({ head: 'abc1234', dirty: true }),
      random: () => `r${sequence++}`,
    })
    const first = valueOf(await h.call({ action: 'draft', sessionId: 'sess-1' }))
    const expected = buildHandoffDraft({
      sessionId: 'header-id',
      seq: 5,
      title: 'Handoff work',
      now: NOW,
      workspace: resolve(workspace),
      gitHead: 'abc1234',
      gitDirty: true,
      lastUser: '  last   user request  ',
    })
    assert.equal(first.text, expected.text)
    assert.equal(first.hash, handoffHash(expected.text))
    assert.equal(first.baseHash, null)
    assert.equal(first.path, join(resolve(workspace), 'HANDOFF.md'))
    assert.deepEqual(first.frontMatter, expected.frontMatter)
    assert.equal(first.session && (first.session as { id: string }).id, 'header-id')
    assert.equal((first.session as { seq: number }).seq, 5)
    assert.equal((first.session as { title: string }).title, 'Handoff work')
    assert.equal((first.status as { exists: boolean }).exists, false)
    const second = valueOf(await h.call({ action: 'draft', sessionId: 'sess-1' }))
    assert.equal(second.hash, first.hash)
    assert.match(first.text, /Last user request: last user request/)
    const existing = completeWithFrontMatter('header-id', 5)
    await writeHandoff(workspace, existing.text)
    const withFile = valueOf(await h.call({ action: 'draft', sessionId: 'sess-1' }))
    assert.equal(withFile.baseHash, existing.hash)
    assert.equal((withFile.status as { exists: boolean }).exists, true)
    assert.equal((withFile.status as { hash: string }).hash, existing.hash)
  })

  test('handles missing title, cursor, events, git facts, and session ids', async () => {
    const workspace = await tempDir()
    const observe = () => Promise.resolve(observationOf({ workspace, id: '', title: '', cursor: -1 }).obs)
    let failing = true
    const h = armed(observe, {
      now: () => NOW,
      git: async () => {
        if (failing) throw new Error('git down')
        return { dirty: false }
      },
    })
    const bare = valueOf(await h.call({ action: 'draft', sessionId: 'sess-1' }))
    assert.equal((bare.session as { id: string }).id, 'sess-1')
    assert.equal((bare.session as { title: string | null }).title, null)
    assert.equal((bare.session as { seq: number }).seq, 0)
    assert.match(bare.text as string, /# HANDOFF — Untitled task/)
    assert.doesNotMatch(bare.text as string, /Git: HEAD/)
    failing = false
    const dirtyOnly = valueOf(await h.call({ action: 'draft', sessionId: 'sess-1' }))
    assert.match(dirtyOnly.text as string, /Git: HEAD unknown, dirty: false/)
    assert.equal('git_head' in (dirtyOnly.frontMatter as object), false)
    const headOnly = armed(() => Promise.resolve(observationOf({ workspace, cursor: 1.5, events: [{ seq: 4 }, null, { seq: 'x' }] }).obs), {
      now: () => NOW,
      git: async () => ({ head: 'deadbeef' }),
    })
    const headOnlyValue = valueOf(await headOnly.call({ action: 'draft', sessionId: 'sess-1' }))
    assert.match(headOnlyValue.text as string, /Git: HEAD `deadbeef`, dirty: unknown/)
    assert.equal((headOnlyValue.frontMatter as { git_dirty?: boolean }).git_dirty, undefined)
    assert.equal((headOnlyValue.session as { id: string }).id, 'sess-1')
    const withCursor = armed(() => Promise.resolve(observationOf({ workspace, cursor: 11 }).obs), { git: async () => ({}) })
    const cursorValue = valueOf(await withCursor.call({ action: 'draft', sessionId: 'sess-1' }))
    const cursorFront = cursorValue.frontMatter as { source_seq: number; git_head?: string }
    assert.equal(cursorFront.source_seq, 11)
    assert.equal(cursorFront.git_head, undefined)
    const eventsOnly = armed(() => Promise.resolve(observationOf({ workspace, cursor: 1.5, events: [{ seq: 6 }] }).obs), {
      now: () => NOW,
      git: async () => ({}),
    })
    assert.equal((valueOf(await eventsOnly.call({ action: 'draft', sessionId: 'sess-1' })).session as { seq: number }).seq, 6)
    const invalidCursor = armed(() => Promise.resolve(observationOf({ workspace, cursor: Number.NaN, events: [{ seq: 2 }] }).obs), {
      now: () => NOW,
      git: async () => ({}),
    })
    assert.equal((valueOf(await invalidCursor.call({ action: 'draft', sessionId: 'sess-1' })).session as { seq: number }).seq, 2)
    const noEvents = armed(() => Promise.resolve({ header: { id: 'sess-1', cwd: workspace, title: 'No events' }, cursor: 2 }), {
      now: () => NOW,
      git: async () => ({}),
    })
    assert.equal((valueOf(await noEvents.call({ action: 'draft', sessionId: 'sess-1' })).session as { seq: number }).seq, 2)
    const defaultsWorkspace = await outsideDir()
    const defaults = armed(() => Promise.resolve(observationOf({ workspace: defaultsWorkspace }).obs))
    const defaultDraft = valueOf(await defaults.call({ action: 'draft', sessionId: 'sess-1' }))
    assert.equal((defaultDraft.frontMatter as { handoff_id: string }).handoff_id.startsWith('ho-'), true)
  })

  test('fails clearly for unavailable, throwing, and malformed session sources and unsafe targets', async () => {
    const hMissing = armed(() => Promise.reject(new Error('session boom')))
    const missing = errorOf(await hMissing.call({ action: 'draft', sessionId: 'sess-1' }))
    assert.equal(missing.code, 'dsh-context/handoff-session')
    assert.match(missing.message as string, /session boom/)
    const hString = armed(() => Promise.reject('plain failure'))
    assert.match(errorOf(await hString.call({ action: 'draft', sessionId: 'sess-1' })).message as string, /plain failure/)
    const hNoQuery = armed(() => Promise.resolve(undefined), {}, { sessionQuery: () => {} })
    assert.equal(errorOf(await hNoQuery.call({ action: 'draft', sessionId: 'sess-1' })).code, 'dsh-context/handoff-session')
    const noObserve = fakeCtx({ connection: connectionOf(), sessionQuery: {} })
    watchHandoffRoute(noObserve.ctx)
    assert.equal(errorOf(await postJson(noObserve.captured, HANDOFF_ROUTE, { action: 'draft', sessionId: 'sess-1' })).code, 'dsh-context/handoff-session')
    const nullObs = armed(() => Promise.resolve(null))
    assert.equal(errorOf(await nullObs.call({ action: 'draft', sessionId: 'sess-1' })).code, 'dsh-context/handoff-no-workspace')
    const workspace = await tempDir()
    await mkdir(join(workspace, 'HANDOFF.md'))
    const unsafe = armed(() => Promise.resolve(observationOf({ workspace }).obs))
    assert.equal(errorOf(await unsafe.call({ action: 'draft', sessionId: 'sess-1' })).code, 'dsh-context/handoff-unsafe-path')
    const clockWorkspace = await tempDir()
    const throwingClock = armed(() => Promise.resolve(observationOf({ workspace: clockWorkspace }).obs), {
      now: () => { throw new Error('clock exploded') },
      git: async () => ({}),
    })
    const internal = errorOf(await throwingClock.call({ action: 'draft', sessionId: 'sess-1' }))
    assert.equal(internal.code, 'gateway/internal')
    assert.equal(internal.message, 'clock exploded')
  })
})

function completeWithFrontMatter(sessionId: string, seq: number): { text: string; hash: string } {
  const text = [
    '---',
    'handoff_version: 1',
    `handoff_id: ${newHandoffId(NOW, sessionId, String(seq))}`,
    `source_session: ${sessionId}`,
    `source_seq: ${seq}`,
    'created_at: 2026-12-21T02:11:12.000Z',
    'status: confirmed',
    '---',
    '',
    '# HANDOFF — Existing',
    '',
    '## Goal',
    'Existing goal.',
    '',
    '## State',
    'In progress.',
    '',
    '## Done',
    '- `existing.ts` updated',
    '',
    '## Verified',
    '- Not run: pending',
    '',
    '## Decisions',
    '',
    '## Blockers & Assumptions',
    '',
    '## Next action (single)',
    'Continue.',
    '',
    '## Do not',
    '',
    '## Pointers',
    '- `existing.ts`',
    '',
  ].join('\n')
  return { text, hash: handoffHash(text) }
}

describe('handoff route: confirm', () => {
  test('completes, validates, writes atomically, and generates the new-session message', async () => {
    const workspace = await tempDir()
    const observe = () => Promise.resolve(observationOf({ workspace, cursor: 7 }).obs)
    const h = armed(observe, { now: () => NOW, random: () => 'fixed', git: async () => ({}) })
    const body = markdown()
    const response = valueOf(await h.call({ action: 'confirm', sessionId: 'sess-1', markdown: body, baseHash: null }))
    const written = await readFile(join(workspace, 'HANDOFF.md'), 'utf8')
    assert.match(written, /^---\nhandoff_version: 1\n/)
    assert.match(written, /source_session: sess-1\nsource_seq: 7\n/)
    assert.match(written, /created_at: 2026-12-21T02:11:12\.000Z\nstatus: confirmed\n/)
    assert.match(written, new RegExp(`handoff_id: ${newHandoffId(NOW, 'sess-1', '7')}\n`))
    assert.match(written, /# HANDOFF — Ship it/)
    assert.equal(response.hash, handoffHash(written))
    assert.equal(response.path, join(resolve(workspace), 'HANDOFF.md'))
    assert.equal(response.handoffId, newHandoffId(NOW, 'sess-1', '7'))
    assert.equal(response.archived, null)
    assert.equal(response.bytes, Buffer.byteLength(written))
    assert.equal(response.lines, 17)
    assert.match(response.message as string, /Please read the handoff file first:/)
    assert.match(response.message as string, /handoff_id: ho-/)
    assert.match(response.message as string, /Goal: Ship the handoff save point\./)
    assert.equal((response.frontMatter as { status: string }).status, 'confirmed')
    assert.equal((response.frontMatter as { workspace: string }).workspace, resolve(workspace))
  })

  test('keeps supplied front matter fields and overrides session and status', async () => {
    const workspace = await tempDir()
    const observe = () => Promise.resolve(observationOf({ workspace, cursor: 4 }).obs)
    const h = armed(observe)
    const supplied = [
      '---',
      'handoff_version: 1',
      'handoff_id: ho-keep-1',
      'source_session: other-session',
      'source_seq: 99',
      'created_at: 2020-01-01T00:00:00.000Z',
      'status: draft',
      'workspace: C:\\supplied',
      'git_head: abc123',
      'git_dirty: false',
      'verified_at: 2026-12-20T00:00:00.000Z',
      '---',
      '',
      markdown(),
    ].join('\n')
    const response = valueOf(await h.call({ action: 'confirm', sessionId: 'sess-1', markdown: supplied, baseHash: null }))
    const written = await readFile(join(workspace, 'HANDOFF.md'), 'utf8')
    assert.match(written, /handoff_id: ho-keep-1\nsource_session: sess-1\nsource_seq: 4\n/)
    assert.match(written, /created_at: 2020-01-01T00:00:00\.000Z\nstatus: confirmed\nworkspace: "C:\\\\supplied"\n/)
    assert.match(written, /git_head: abc123\ngit_dirty: false\nverified_at: 2026-12-20T00:00:00\.000Z\n/)
    assert.equal((response.frontMatter as { handoff_id: string }).handoff_id, 'ho-keep-1')
  })

  test('archives the previous version and picks non-conflicting archive names', async () => {
    const workspace = await tempDir()
    const observe = () => Promise.resolve(observationOf({ workspace, cursor: 7 }).obs)
    const h = armed(observe, { now: () => NOW, random: () => 'fixed', git: async () => ({}) })
    valueOf(await h.call({ action: 'confirm', sessionId: 'sess-1', markdown: markdown(), baseHash: null }))
    const first = await readFile(join(workspace, 'HANDOFF.md'), 'utf8')
    const firstHash = handoffHash(first)
    const archiveName = `20261221-101112-${newHandoffId(NOW, 'sess-1', '7')}.md`
    const archivePath = join(workspace, '.dsh', 'handoff', 'archive', archiveName)
    const second = valueOf(await h.call({ action: 'confirm', sessionId: 'sess-1', markdown: markdown({ title: 'Second' }), baseHash: firstHash }))
    assert.equal(second.archived, archivePath)
    assert.equal(await readFile(archivePath, 'utf8'), first)
    const secondText = await readFile(join(workspace, 'HANDOFF.md'), 'utf8')
    assert.notEqual(secondText, first)
    assert.match(secondText, /# HANDOFF — Second/)
    const secondHash = handoffHash(secondText)
    await writeFile(archivePath, 'occupied', 'utf8')
    const third = valueOf(await h.call({ action: 'confirm', sessionId: 'sess-1', markdown: markdown({ title: 'Third' }), baseHash: secondHash }))
    assert.equal(third.archived, archivePath.replace(/\.md$/, '-1.md'))
    assert.equal(await readFile(archivePath.replace(/\.md$/, '-1.md'), 'utf8'), secondText)
    const thirdText = await readFile(join(workspace, 'HANDOFF.md'), 'utf8')
    const thirdHash = handoffHash(thirdText)
    const occupied = archivePath.replace(/\.md$/, '-2.md')
    await mkdir(occupied)
    const failed = await h.call({ action: 'confirm', sessionId: 'sess-1', markdown: markdown({ title: 'Fourth' }), baseHash: thirdHash })
    assert.equal(errorOf(failed).code, 'dsh-context/handoff-io')
    assert.equal(await readFile(join(workspace, 'HANDOFF.md'), 'utf8'), thirdText)
  })

  test('archives unknown or unsafe legacy handoff ids', async () => {
    const workspace = await tempDir()
    const legacy = '# HANDOFF — Legacy\n'
    await writeHandoff(workspace, legacy)
    const observe = () => Promise.resolve(observationOf({ workspace }).obs)
    const h = armed(observe, { now: () => NOW, random: () => 'fixed', git: async () => ({}) })
    const response = valueOf(await h.call({ action: 'confirm', sessionId: 'sess-1', markdown: markdown(), baseHash: handoffHash(legacy) }))
    assert.equal(response.archived, join(workspace, '.dsh', 'handoff', 'archive', '20261221-101112-unknown.md'))
    assert.equal(await readFile(response.archived, 'utf8'), legacy)
    const slashed = '---\nhandoff_id: ho/a b\n---\nlegacy body\n'
    await writeHandoff(workspace, slashed)
    const response2 = valueOf(await h.call({ action: 'confirm', sessionId: 'sess-1', markdown: markdown(), baseHash: handoffHash(slashed) }))
    assert.equal(response2.archived, join(workspace, '.dsh', 'handoff', 'archive', '20261221-101112-ho-a-b.md'))
  })

  test('rejects validation problems and blocks sensitive content without writing', async () => {
    const workspace = await tempDir()
    const observe = () => Promise.resolve(observationOf({ workspace }).obs)
    const h = armed(observe, { now: () => NOW, random: () => 'fixed', git: async () => ({}) })
    const todo = errorOf(await h.call({ action: 'confirm', sessionId: 'sess-1', markdown: markdown({ goal: 'TODO: fill me' }), baseHash: null }))
    assert.equal(todo.code, 'dsh-context/handoff-invalid')
    assert.ok((todo.issues as { code: string }[]).some(issue => issue.code === 'placeholder'))
    const secret = errorOf(await h.call({
      action: 'confirm',
      sessionId: 'sess-1',
      markdown: markdown({ goal: 'Ship it with Authorization: Basic abcdef' }),
      baseHash: null,
    }))
    assert.equal(secret.code, 'dsh-context/handoff-invalid')
    assert.ok((secret.issues as { code: string }[]).some(issue => issue.code === 'secret'))
    await assert.rejects(readFile(join(workspace, 'HANDOFF.md'), 'utf8'))
    const original = completeWithFrontMatter('sess-1', 3)
    await writeHandoff(workspace, original.text)
    const conflict = errorOf(await h.call({ action: 'confirm', sessionId: 'sess-1', markdown: markdown(), baseHash: 'stale-base' }))
    assert.equal(conflict.code, 'dsh-context/handoff-conflict')
    assert.equal(conflict.currentHash, original.hash)
    assert.equal(conflict.baseHash, 'stale-base')
    assert.equal(await readFile(join(workspace, 'HANDOFF.md'), 'utf8'), original.text)
  })

  test('serializes concurrent confirms and rejects the beaten base hash', async () => {
    const workspace = await tempDir()
    const observe = () => Promise.resolve(observationOf({ workspace }).obs)
    let random = 0
    const h = armed(observe, { now: () => NOW, random: () => `r${random++}`, git: async () => ({}) })
    const [one, two] = await Promise.all([
      h.call({ action: 'confirm', sessionId: 'sess-1', markdown: markdown({ title: 'One' }), baseHash: null }),
      h.call({ action: 'confirm', sessionId: 'sess-1', markdown: markdown({ title: 'Two' }), baseHash: null }),
    ])
    const codes = [one, two].map(response => response.ok === true ? 'ok' : (response.error as { code: string }).code).sort()
    assert.deepEqual(codes, ['dsh-context/handoff-conflict', 'ok'])
    const winner = await readFile(join(workspace, 'HANDOFF.md'), 'utf8')
    const follow = valueOf(await h.call({ action: 'confirm', sessionId: 'sess-1', markdown: markdown({ title: 'Three' }), baseHash: handoffHash(winner) }))
    assert.equal(follow.archived, join(workspace, '.dsh', 'handoff', 'archive', `20261221-101112-${handoffMetaOf(winner).handoffId ?? 'unknown'}.md`))
  })

  test('rejects archive paths that escape the workspace or fail', async () => {
    const workspace = await tempDir()
    const outside = await tempDir()
    const first = completeWithFrontMatter('sess-1', 3)
    await writeHandoff(workspace, first.text)
    await symlink(outside, join(workspace, '.dsh'), 'junction')
    const observe = () => Promise.resolve(observationOf({ workspace }).obs)
    const h = armed(observe, { now: () => NOW, random: () => 'fixed', git: async () => ({}) })
    const escape = errorOf(await h.call({ action: 'confirm', sessionId: 'sess-1', markdown: markdown(), baseHash: first.hash }))
    assert.equal(escape.code, 'dsh-context/handoff-unsafe-path')
    assert.equal(await readFile(join(workspace, 'HANDOFF.md'), 'utf8'), first.text)
    await rm(join(workspace, '.dsh'), { recursive: true, force: true })
    await writeFile(join(workspace, '.dsh'), 'not a directory')
    const notDir = errorOf(await h.call({ action: 'confirm', sessionId: 'sess-1', markdown: markdown(), baseHash: first.hash }))
    assert.equal(notDir.code, 'dsh-context/handoff-unsafe-path')
    assert.equal(await readFile(join(workspace, 'HANDOFF.md'), 'utf8'), first.text)
  })

  test('reports write failures without touching the official file', async () => {
    const workspace = await tempDir()
    const existing = completeWithFrontMatter('sess-1', 3)
    await writeHandoff(workspace, existing.text)
    await mkdir(join(workspace, '.HANDOFF.fixed.tmp'))
    const observe = () => Promise.resolve(observationOf({ workspace }).obs)
    const h = armed(observe, { now: () => NOW, random: () => 'fixed', git: async () => ({}) })
    const failed = errorOf(await h.call({ action: 'confirm', sessionId: 'sess-1', markdown: markdown(), baseHash: existing.hash }))
    assert.equal(failed.code, 'dsh-context/handoff-write-failed')
    assert.equal(await readFile(join(workspace, 'HANDOFF.md'), 'utf8'), existing.text)
    const archive = await readFile(join(workspace, '.dsh', 'handoff', 'archive', `20261221-101112-${handoffMetaOf(existing.text).handoffId ?? 'unknown'}.md`), 'utf8')
    assert.equal(archive, existing.text)
  })

  test('rejects confirm when HANDOFF.md is not a regular file', async () => {
    const workspace = await tempDir()
    await mkdir(join(workspace, 'HANDOFF.md'))
    const observe = () => Promise.resolve(observationOf({ workspace }).obs)
    const h = armed(observe, { now: () => NOW, random: () => 'fixed', git: async () => ({}) })
    assert.equal(errorOf(await h.call({ action: 'confirm', sessionId: 'sess-1', markdown: markdown(), baseHash: null })).code, 'dsh-context/handoff-unsafe-path')
  })
})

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
  } = {}): Armed {
    const session = 'session' in options ? options.session : {
      seq: 10,
      header: {},
      snapshotEvents: () => steady,
    }
    const serviceGetters: Record<string, () => unknown> = {
      sessions: () => options.sessions ?? { get: (id: string) => id === 'sess-1' ? session : undefined },
      tokenMeter: () => options.meter ?? { contextPressure: () => ({ pressureTokens: 650, contextWindow: 1000 }) },
    }
    return armed(() => Promise.resolve(null), { ...options.config === undefined ? {} : { config: options.config } }, serviceGetters)
  }

  test('suggests a watch checkpoint and upgrades to shrink handoff while active', async () => {
    const events = [...steady]
    let seq = 10
    let pressureTokens = 650
    const session = {
      get seq() { return seq },
      header: {},
      snapshotEvents: () => events,
    }
    const h = suggestionRoute({
      session,
      meter: { contextPressure: () => ({ pressureTokens, contextWindow: 1000 }) },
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
    pressureTokens = 700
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
    let pressureTokens = 700
    const session = {
      get seq() { return seq },
      header: {},
      snapshotEvents: () => events,
    }
    const h = suggestionRoute({
      session,
      meter: { contextPressure: () => ({ pressureTokens, contextWindow: 1000 }) },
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
    pressureTokens = 500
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
    pressureTokens = 700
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
      meter: { contextPressure: () => ({ pressureTokens: 650, contextWindow: 1000 }) },
      config: { gaugeWatchPressure: 70, gaugeHandoffPressure: 90 },
    })
    const below = valueOf(await highThresholds.call({ action: 'suggestion', sessionId: 'sess-1' }))
    assert.equal(below.active, false)
    assert.equal(below.level, 'none')
    assert.equal(below.reason, 'healthy')

    const session = { seq: 30, header: {}, snapshotEvents: () => steady }
    const longCooldown = suggestionRoute({
      session,
      meter: { contextPressure: () => ({ pressureTokens: 650, contextWindow: 1000 }) },
      config: { gaugeWatchPressure: 60, gaugeHandoffPressure: 80, gaugeSuggestionCooldownSeqs: 20 },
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

  test('reports unavailable readings for missing, unsafe, or broken session sources', async () => {
    const noSessions = armed(() => Promise.resolve(null), {}, {
      tokenMeter: () => ({ contextPressure: () => ({ pressureTokens: 650, contextWindow: 1000 }) }),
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
      tokenMeter: () => ({ contextPressure: () => ({ pressureTokens: 100, contextWindow: 1000 }) }),
    }, {
      snapshot: () => ({ values: { contextPressure: { projectedTokens: 65, pressureTokens: 61, contextWindow: 100 } } }),
    })
    const value = valueOf(await h.call({ action: 'suggestion', sessionId: 'sess-1' }))
    assert.equal(value.active, true)
    assert.equal(value.level, 'watch')
    assert.equal(value.pressurePct, 65)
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
    const h = armed(observe, { now: () => NOW, random: () => 'fixed', git: async () => ({}) }, {
      sessions: () => ({ get: () => live }),
      tokenMeter: () => ({ contextPressure: () => ({ pressureTokens: 650, contextWindow: 1000 }) }),
    })
    const before = valueOf(await h.call({ action: 'suggestion', sessionId: 'sess-1' }))
    assert.equal(before.active, true)
    assert.equal(before.level, 'watch')
    valueOf(await h.call({ action: 'confirm', sessionId: 'sess-1', markdown: markdown(), baseHash: null }))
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

  test('keeps the per-session suggestion memory bounded', async () => {
    const sessions = new Map<string, Record<string, unknown>>()
    for (let index = 0; index < 66; index += 1) sessions.set(`s-${index}`, { seq: 5, header: {}, snapshotEvents: () => steady })
    const h = armed(() => Promise.resolve(null), {}, {
      sessions: () => ({ get: (id: string) => sessions.get(id) }),
      tokenMeter: () => ({ contextPressure: () => ({ pressureTokens: 650, contextWindow: 1000 }) }),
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

describe('handoff host helpers', () => {
  test('reads latest user request text from raw events', () => {
    assert.equal(latestUserRequestOf([]), undefined)
    assert.equal(latestUserRequestOf([
      null,
      { type: 'assistant/message' },
      { type: 'user/message', data: null },
      { type: 'user/message', data: { message: { content: 'not an array' } } },
      { type: 'user/message', data: { message: { content: [{ type: 'image' }, { type: 'text', text: '  ' }] } } },
    ]), undefined)
    const events = [
      { type: 'user/message', data: { message: { content: [{ type: 'text', text: 'first' }] } } },
      { type: 'assistant/message', data: {} },
      { type: 'user/message', data: { message: { content: [{ type: 'image' }, { type: 'text', text: '  ' }, { type: 'text', text: 'second' }] } } },
    ]
    assert.equal(latestUserRequestOf(events), 'second')
  })

  test('reads git head and dirty state from the workspace or degrades quietly', async () => {
    const workspace = await outsideDir()
    assert.deepEqual(await readGitState(workspace), {})
    const repo = await outsideDir()
    const run = (args: string[]): string => execFileSync('git', args, { cwd: repo, encoding: 'utf8' })
    run(['init'])
    run(['-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '--allow-empty', '-m', 'init'])
    const head = run(['rev-parse', 'HEAD']).trim()
    assert.deepEqual(await readGitState(repo), { head, dirty: false })
    await writeFile(join(repo, 'untracked.txt'), 'x')
    assert.deepEqual(await readGitState(repo), { head, dirty: true })
    assert.deepEqual(await readGitState(repo, async () => ''), { dirty: false })
    assert.deepEqual(await readGitState(repo, async args => args[0] === 'rev-parse' ? 'abc\n' : ''), { head: 'abc', dirty: false })
    assert.deepEqual(await readGitState(repo, async args => args[0] === 'rev-parse' ? '' : ' M file'), { dirty: true })
    assert.deepEqual(await readGitState(repo, async () => { throw new Error('git missing') }), {})
  })

  test('builds the draft front matter defaults exposed by the shared module', () => {
    const draft = buildHandoffDraft({ sessionId: 's', seq: 1, now: NOW })
    assert.equal(draft.frontMatter.status, 'draft')
    assert.equal(draft.frontMatter.source_seq, 1)
  })
})
