import assert from 'node:assert/strict'
import { describe, test } from 'vitest'
import {
  HANDOFF_CORE_MAX_LINES,
  HANDOFF_MAX_BYTES,
  buildHandoffDraft,
  completeHandoff,
  handoffBytes,
  handoffCoreLineCount,
  handoffHash,
  handoffMetaOf,
  handoffStartMessage,
  newHandoffId,
  parseHandoff,
  scanHandoffSecrets,
  serializeHandoff,
  type HandoffDoc,
  type HandoffFrontMatter,
} from '../../src/shared/handoff'

const NOW = new Date(2026, 11, 21, 10, 11, 12)

const BASE_FRONT: HandoffFrontMatter = {
  handoff_version: 1,
  handoff_id: 'ho-20261221-abc123',
  source_session: 'session-1',
  source_seq: 12,
  created_at: '2026-12-21T02:11:12.000Z',
  status: 'confirmed',
}

function baseDoc(over: Partial<HandoffDoc> = {}): HandoffDoc {
  return {
    frontMatter: BASE_FRONT,
    title: 'Finish the handoff route',
    goal: 'Ship a working handoff save point.',
    state: 'In progress',
    done: ['Route added (evidence: `src/host/handoff.ts`)'],
    verified: ['Run: `pnpm test` passed'],
    decisions: ['Keep the archive next to the workspace'],
    blockers: ['None'],
    nextAction: 'Run the handoff route tests.',
    doNot: ['Do not touch the profile'],
    pointers: ['`src/host/handoff.ts` — route implementation'],
    ...over,
  }
}

function validText(over: Partial<HandoffDoc> = {}): string {
  return serializeHandoff(baseDoc(over))
}

function issueCodes(raw: string): string[] {
  const result = parseHandoff(raw)
  assert.equal(result.ok, false)
  return result.ok ? [] : result.issues.map(issue => issue.code)
}

function frontOf(over: Record<string, string> = {}): string {
  const entries: Record<string, string> = {
    handoff_version: '1',
    handoff_id: 'ho-20261221-abc123',
    source_session: 'session-1',
    source_seq: '12',
    created_at: '2026-12-21T02:11:12.000Z',
    status: 'confirmed',
    ...over,
  }
  const lines: string[] = []
  for (const [key, value] of Object.entries(entries)) {
    if (value === undefined) continue
    lines.push(`${key}: ${value}`)
  }
  return ['---', ...lines, '---'].join('\n')
}

function docWithFront(rawFront: string): string {
  return `${rawFront}\n\n# HANDOFF — Title\n\n## Goal\nG\n\n## State\nS\n\n## Done\n- None\n\n## Verified\n- Not run: x\n\n## Decisions\n\n## Blockers & Assumptions\n\n## Next action (single)\nDo it.\n\n## Do not\n\n## Pointers\n`
}

describe('handoff serialization and parsing', () => {
  test('serializes and parses a full document without loss and keeps a stable hash', () => {
    const doc = baseDoc()
    const text = serializeHandoff(doc)
    const parsed = parseHandoff(text)
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    assert.deepEqual(parsed.doc, doc)
    assert.equal(serializeHandoff(parsed.doc), text)
    assert.equal(handoffHash(text), handoffHash(text))
    assert.notEqual(handoffHash(text), handoffHash(`${text} `))
    assert.match(handoffHash(text), /^[0-9a-f]{16}$/)
    assert.equal(handoffBytes('abc'), 3)
    assert.equal(handoffCoreLineCount(text), 19)
  })

  test('round-trips every optional front matter field and quotes paths that need it', () => {
    const front: HandoffFrontMatter = {
      ...BASE_FRONT,
      workspace: 'F:\\Game Project\\repo',
      git_head: 'abc1234',
      git_dirty: true,
      verified_at: '2026-12-21T03:00:00.000Z',
    }
    const text = serializeHandoff(baseDoc({ frontMatter: front }))
    assert.match(text, /workspace: "F:\\\\Game Project\\\\repo"/)
    const parsed = parseHandoff(text)
    assert.equal(parsed.ok, true)
    if (parsed.ok) assert.deepEqual(parsed.doc.frontMatter, front)
    const clean = serializeHandoff(baseDoc({ frontMatter: { ...front, workspace: '/home/user/repo', git_dirty: false } }))
    assert.match(clean, /workspace: \/home\/user\/repo/)
    assert.match(clean, /git_dirty: false/)
    const parsedClean = parseHandoff(clean)
    assert.equal(parsedClean.ok, true)
    if (parsedClean.ok) assert.equal(parsedClean.doc.frontMatter.git_dirty, false)
  })

  test('normalizes CRLF input before parsing and hashing metadata', () => {
    const text = validText().replace(/\n/g, '\r\n')
    const parsed = parseHandoff(text)
    assert.equal(parsed.ok, true)
    assert.equal(handoffCoreLineCount(text), handoffCoreLineCount(validText()))
    assert.equal(handoffMetaOf(text).handoffId, 'ho-20261221-abc123')
  })

  test('rejects missing, unclosed, and malformed front matter', () => {
    assert.ok(issueCodes(validText().replace(/^---\n[\s\S]*?\n---\n/, '')).includes('front-matter'))
    assert.ok(issueCodes('---\nhandoff_version: 1\n# HANDOFF — T\n').includes('front-matter'))
    assert.ok(issueCodes(docWithFront('---\nhandoff_version: 1\nnot a field\n---')).includes('front-matter'))
  })

  test('reports every missing or invalid front matter field', () => {
    const missing = docWithFront(['---', 'handoff_id:', '---'].join('\n'))
    const missingCodes = issueCodes(missing)
    for (const field of ['handoff_version', 'handoff_id', 'source_session', 'source_seq', 'created_at', 'status'])
      assert.ok(missingCodes.includes('missing-field'), `missing ${field}`)
    const invalid = docWithFront(frontOf({
      handoff_version: '2',
      handoff_id: 'bad id',
      source_seq: '1.5',
      created_at: 'soon',
      status: 'done',
      workspace: '',
      git_head: '',
      git_dirty: 'yes',
      verified_at: 'later',
    }))
    const invalidIssues = parseHandoff(invalid)
    assert.equal(invalidIssues.ok, false)
    if (invalidIssues.ok) return
    const fields = invalidIssues.issues.map(issue => issue.message)
    for (const field of ['handoff_version', 'handoff_id', 'source_seq', 'created_at', 'status', 'workspace', 'git_head', 'git_dirty', 'verified_at'])
      assert.ok(fields.some(message => message.startsWith(`Front matter field "${field}"`)), field)
    assert.ok(issueCodes(docWithFront(frontOf({ source_seq: '-1' }))).includes('invalid-field'))
  })

  test('accepts quoted and unparsable-quote front matter values', () => {
    const quoted = docWithFront(frontOf({ workspace: '"F:\\\\repo"' }))
    const parsed = parseHandoff(quoted)
    assert.equal(parsed.ok, true)
    if (parsed.ok) assert.equal(parsed.doc.frontMatter.workspace, 'F:\\repo')
    const broken = parseHandoff(docWithFront(frontOf({ workspace: '"broken' })))
    assert.equal(broken.ok, true)
    if (broken.ok) assert.equal(broken.doc.frontMatter.workspace, '"broken')
    const emptyLine = parseHandoff(validText().replace('source_seq: 12\n', 'source_seq: 12\n\n'))
    assert.equal(emptyLine.ok, true)
  })

  test('requires the H1 title and accepts dash variants', () => {
    const noTitle = validText().replace('# HANDOFF — Finish the handoff route\n\n', '')
    assert.ok(issueCodes(noTitle).includes('title'))
    const wrongTitle = validText().replace('# HANDOFF — Finish the handoff route', '# Notes')
    assert.ok(issueCodes(wrongTitle).includes('title'))
    for (const dash of ['-', '–']) {
      const parsed = parseHandoff(validText().replace('—', dash))
      assert.equal(parsed.ok, true)
    }
  })

  test('rejects unknown, duplicate, and missing sections', () => {
    assert.ok(issueCodes(validText().replace('## Do not', '## Extra')).includes('unknown-section'))
    assert.ok(issueCodes(validText().replace('## Pointers', '## Goal\nagain\n\n## Pointers')).includes('duplicate-section'))
    const missing = validText().replace(/## Pointers[\s\S]*$/, '')
    assert.ok(issueCodes(missing).includes('missing-section'))
  })

  test('enforces required section content and list parsing rules', () => {
    assert.ok(issueCodes(validText({ goal: '' })).includes('required-content'))
    assert.ok(issueCodes(validText({ state: '' })).includes('required-content'))
    assert.ok(issueCodes(validText({ done: [] })).includes('required-content'))
    assert.ok(issueCodes(validText({ verified: [] })).includes('required-content'))
    assert.ok(issueCodes(validText({ nextAction: '' })).includes('required-content'))
  })

  test('parses list markers, continuation lines, paragraphs, and empty items', () => {
    const raw = [
      frontOf(),
      '',
      '# HANDOFF — Title',
      '',
      '## Goal',
      'G',
      '',
      '## State',
      'S',
      '',
      '## Done',
      '* evidence: first line',
      'continued here',
      '  extra detail',
      '+ `another/file.ts`',
      '- plain paragraph as an item with `path/to/file`',
      '',
      '## Verified',
      '- Not run: x',
      '',
      '## Decisions',
      '',
      '## Blockers & Assumptions',
      '',
      '## Next action (single)',
      'Do it.',
      '',
      '## Do not',
      '- keep it',
      '-',
      '  continued text',
      '',
      '## Pointers',
      'plain pointer line',
      '- `p`',
      '',
    ].join('\n')
    const parsed = parseHandoff(raw)
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    assert.deepEqual(parsed.doc.done, [
      'evidence: first line continued here extra detail',
      '`another/file.ts`',
      'plain paragraph as an item with `path/to/file`',
    ])
    assert.deepEqual(parsed.doc.doNot, ['keep it - continued text'])
    assert.deepEqual(parsed.doc.pointers, ['plain pointer line', '`p`'])
  })

  test('requires evidence pointers on Done items but accepts None and pointers', () => {
    for (const item of ['`src/a.ts` changed', 'https://example.test/run', 'commit abc123', 'test handoff passed', 'None']) {
      const parsed = parseHandoff(validText({ done: [item] }))
      assert.equal(parsed.ok, true, item)
    }
    assert.ok(issueCodes(validText({ done: ['finished the work'] })).includes('evidence'))
    const n = parseHandoff(validText({ done: ['N/A'] }))
    assert.equal(n.ok, true)
  })

  test('requires a single concrete next action', () => {
    assert.ok(issueCodes(validText({ nextAction: 'Fix it\nThen ship it' })).includes('next-action-single'))
    assert.ok(issueCodes(validText({ nextAction: 'Fix it or ask the user' })).includes('next-action-single'))
    assert.ok(issueCodes(validText({ nextAction: '看情况处理' })).includes('next-action-single'))
    assert.ok(issueCodes(validText({ nextAction: 'Maybe continue' })).includes('next-action-single'))
  })

  test('rejects TODO placeholders and oversized documents', () => {
    assert.ok(issueCodes(validText({ goal: 'TODO: write the goal' })).includes('placeholder'))
    assert.ok(issueCodes(validText({ pointers: ['<TODO>'] })).includes('placeholder'))
    const many = Array.from({ length: HANDOFF_CORE_MAX_LINES + 1 }, (_, index) => `line ${index}`)
    assert.ok(issueCodes(validText({ pointers: many })).includes('lines-limit'))
    const big = validText({ pointers: ['x'.repeat(HANDOFF_MAX_BYTES)] })
    assert.ok(issueCodes(big).includes('size-limit'))
  })
})

describe('handoff secret scanning', () => {
  const samples: readonly [string, string][] = [
    ['api-key', 'token sk-abcdefgh12345'],
    ['private-key', '-----BEGIN RSA PRIVATE KEY-----'],
    ['private-key', '-----BEGIN PRIVATE KEY-----'],
    ['pem-block', '-----BEGIN CERTIFICATE-----'],
    ['authorization-header', 'Authorization: Basic abc'],
    ['env-assignment', 'DB_PASSWORD=hunter2'],
    ['secret-assignment', 'api_key=abcdefgh123'],
    ['github-token', 'use ghp_abcdefghijklmnopqrstuvwxyz012345 here'],
    ['github-token', 'github_pat_abcdefghijklmnopqrstuvwxyz012345'],
    ['slack-token', 'xoxb-1234567890-abc'],
    ['aws-access-key', 'AKIAABCDEFGHIJKLMNOP'],
    ['jwt', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop'],
    ['bearer-token', 'Bearer abcdefghijklmnopqrstuvwxyz'],
    ['google-api-key', ['AIza', 'SyA1234567890abcdefghijklmnopqrstuv'].join('')],
    ['gitlab-token', 'glpat-abcdefghijklmnopqrstuv'],
  ]
  test('detects each supported secret pattern with its line number and blocks parsing', () => {
    for (const [code, line] of samples) {
      const hits = scanHandoffSecrets(`safe line\n${line}\nsafe tail`)
      assert.ok(hits.some(hit => hit.code === code && hit.line === 2), `${code}: ${JSON.stringify(hits)}`)
    }
    assert.deepEqual(scanHandoffSecrets('ordinary text\nnothing here'), [])
    const text = validText({ pointers: ['Authorization: Bearer abcdefghijklmnopqrstuvwxyz'] }).replace(/\n/g, '\r\n')
    const result = parseHandoff(text)
    assert.equal(result.ok, false)
    if (result.ok) return
    const line = text.split('\n').findIndex(entry => entry.includes('Authorization:')) + 1
    assert.ok(result.issues.some(issue => issue.code === 'secret' && issue.message.includes(`line ${line}`)))
  })
})

describe('handoff metadata, completion, draft, and message helpers', () => {
  test('reads loose metadata and tolerates missing or invalid fields', () => {
    const meta = handoffMetaOf(validText({ frontMatter: { ...BASE_FRONT, verified_at: '2026-12-21T03:00:00.000Z' } }))
    assert.deepEqual(meta, { handoffId: 'ho-20261221-abc123', handoffStatus: 'confirmed', verifiedAt: '2026-12-21T03:00:00.000Z' })
    const blank = handoffMetaOf(docWithFront(frontOf({ handoff_id: '', status: 'bogus', verified_at: '' })))
    assert.deepEqual(blank, { handoffId: null, handoffStatus: null, verifiedAt: null })
    assert.deepEqual(handoffMetaOf('no front matter'), { handoffId: null, handoffStatus: null, verifiedAt: null })
  })

  test('completes missing front matter and body for confirm', () => {
    const body = '# HANDOFF — T\n\n## Goal\nG'
    const fresh = completeHandoff(body, { sessionId: 's1', seq: 3, now: NOW, workspace: 'F:\\repo' })
    assert.equal(fresh, `---\nhandoff_version: 1\nhandoff_id: ${newHandoffId(NOW, 's1', '3')}\nsource_session: s1\nsource_seq: 3\ncreated_at: ${NOW.toISOString()}\nstatus: confirmed\nworkspace: "F:\\\\repo"\n---\n\n${body}\n`)
    const noWorkspace = completeHandoff('', { sessionId: 's1', seq: 0, now: NOW })
    assert.equal(noWorkspace.endsWith('status: confirmed\n---\n'), true)
    const partial = completeHandoff('---\nhandoff_version:\nhandoff_id:\nworkspace:\ncreated_at:\ngit_head:\ngit_dirty:\nverified_at:\n---\n\nBody\n', { sessionId: 's2', seq: 5, now: NOW })
    assert.match(partial, new RegExp(`handoff_id: ${newHandoffId(NOW, 's2', '5')}`))
    assert.match(partial, new RegExp(`created_at: ${NOW.toISOString()}`))
    assert.match(partial, /source_session: s2\nsource_seq: 5\n/)
    assert.match(partial, /status: confirmed\n---\n\nBody\n$/)
    assert.doesNotMatch(partial, /workspace:/)
    assert.doesNotMatch(partial, /git_head:/)
    assert.doesNotMatch(partial, /git_dirty:/)
    assert.doesNotMatch(partial, /verified_at:/)
    const kept = completeHandoff(frontOf({
      handoff_id: 'ho-keep-1',
      created_at: '2020-01-01T00:00:00.000Z',
      workspace: 'C:\\w',
      git_head: 'abc',
      git_dirty: 'true',
      verified_at: '2026-12-21T03:00:00.000Z',
    }), {
      sessionId: 's3',
      seq: 9,
      now: NOW,
      workspace: 'D:\\other',
    })
    assert.match(kept, /handoff_id: ho-keep-1/)
    assert.match(kept, /created_at: 2020-01-01T00:00:00.000Z/)
    assert.match(kept, /source_session: s3\nsource_seq: 9\ncreated_at: 2020-01-01T00:00:00.000Z\nstatus: confirmed\nworkspace: "C:\\\\w"\n/)
    assert.match(kept, /git_head: abc\ngit_dirty: true\nverified_at: 2026-12-21T03:00:00.000Z/)
    const filled = completeHandoff(frontOf({ workspace: '' }), { sessionId: 's4', seq: 1, now: NOW, workspace: 'D:\\w' })
    assert.match(filled, /workspace: "D:\\\\w"/)
    const padded = completeHandoff('---\nstatus: draft\n---\n\n\nBody\n\n', { sessionId: 's5', seq: 1, now: NOW })
    assert.match(padded, /---\n\nBody\n$/)
  })

  test('builds a deterministic editable draft without inventing finished work', () => {
    const input = {
      sessionId: 'session-9',
      seq: 42,
      title: '  Ship   handoff  ',
      now: NOW,
      workspace: 'F:\\repo',
      gitHead: 'abc1234',
      gitDirty: true,
      lastUser: 'please add a handoff save point with a long description '.repeat(6),
    }
    const first = buildHandoffDraft(input)
    const second = buildHandoffDraft(input)
    assert.deepEqual(first, second)
    assert.equal(first.frontMatter.handoff_id, newHandoffId(NOW, 'session-9', '42'))
    assert.equal(first.frontMatter.status, 'draft')
    assert.equal(first.frontMatter.git_dirty, true)
    assert.equal(first.frontMatter.git_head, 'abc1234')
    assert.equal(first.frontMatter.workspace, 'F:\\repo')
    assert.equal(first.frontMatter.verified_at, undefined)
    assert.match(first.text, /^---\nhandoff_version: 1\n/)
    assert.match(first.text, /# HANDOFF — Ship handoff/)
    assert.match(first.text, /## Goal\nTODO: /)
    assert.match(first.text, /## Next action \(single\)\nTODO: /)
    assert.match(first.text, /Git: HEAD `abc1234`, dirty: true/)
    assert.match(first.text, /Last user request: please add a handoff save point/)
    assert.ok(handoffCoreLineCount(first.text) <= HANDOFF_CORE_MAX_LINES)
    const parsed = parseHandoff(first.text)
    assert.equal(parsed.ok, false)
    if (!parsed.ok) assert.ok(parsed.issues.some(issue => issue.code === 'placeholder'))
    assert.notEqual(buildHandoffDraft({ ...input, seq: 43 }).frontMatter.handoff_id, first.frontMatter.handoff_id)
  })

  test('draft handles missing optional facts and long titles', () => {
    const bare = buildHandoffDraft({ sessionId: 's', seq: 0, now: NOW })
    assert.match(bare.text, /# HANDOFF — Untitled task/)
    assert.doesNotMatch(bare.text, /^workspace:/m)
    assert.doesNotMatch(bare.text, /^git_head:/m)
    assert.doesNotMatch(bare.text, /^git_dirty:/m)
    assert.doesNotMatch(bare.text, /Git: HEAD/)
    assert.doesNotMatch(bare.text, /Last user request/)
    const emptyTitle = buildHandoffDraft({ sessionId: 's', seq: 1, title: '', now: NOW })
    assert.match(emptyTitle.text, /# HANDOFF — Untitled task/)
    const onlyDirty = buildHandoffDraft({ sessionId: 's', seq: 2, now: NOW, gitDirty: false })
    assert.match(onlyDirty.text, /Git: HEAD unknown, dirty: false/)
    assert.match(onlyDirty.text, /^git_dirty: false$/m)
    const onlyHead = buildHandoffDraft({ sessionId: 's', seq: 3, now: NOW, gitHead: 'deadbeef' })
    assert.match(onlyHead.text, /Git: HEAD `deadbeef`, dirty: unknown/)
    const longTitle = buildHandoffDraft({ sessionId: 's', seq: 4, title: 'x'.repeat(200), now: NOW })
    assert.match(longTitle.text, /# HANDOFF — x{119}…/)
  })

  test('creates date-based stable ids', () => {
    const at = new Date(2026, 0, 2, 3, 4, 5)
    assert.match(newHandoffId(at, 'session-a'), /^ho-20260102-[0-9a-f]{6}$/)
    assert.equal(newHandoffId(at, 'session-a'), newHandoffId(at, 'session-a', ''))
    assert.notEqual(newHandoffId(at, 'session-a'), newHandoffId(at, 'session-b'))
    assert.notEqual(handoffHash(''), handoffHash('a'))
  })

  test('renders a concise new-session message with and without optional summary fields', () => {
    const full = handoffStartMessage({
      path: 'F:\\repo\\HANDOFF.md',
      handoffId: 'ho-20261221-abc123',
      hash: '0123456789abcdef',
      title: 'Title',
      goal: 'Goal text',
      state: 'State text',
      nextAction: 'Next text',
      memoryPath: 'F:\\repo\\MEMORY.md',
    })
    assert.match(full, /Please read the handoff file first: F:\\repo\\HANDOFF\.md/)
    assert.match(full, /handoff_id: ho-20261221-abc123/)
    assert.match(full, /content_hash: 0123456789abcdef/)
    assert.match(full, /Title: Title/)
    assert.match(full, /Goal: Goal text/)
    assert.match(full, /State: State text/)
    assert.match(full, /Next action: Next text/)
    assert.match(full, /Long-term memory: F:\\repo\\MEMORY\.md/)
    assert.match(full, /trust the file and ask me before proceeding/)
    const minimal = handoffStartMessage({ path: '/w/HANDOFF.md', handoffId: 'ho-1', hash: 'h' })
    assert.doesNotMatch(minimal, /Title:/)
    assert.doesNotMatch(minimal, /Goal:/)
    assert.doesNotMatch(minimal, /State:/)
    assert.doesNotMatch(minimal, /Next action:/)
    assert.doesNotMatch(minimal, /Long-term memory:/)
    const long = handoffStartMessage({ path: '/w', handoffId: 'ho-1', hash: 'h', goal: 'g'.repeat(400) })
    assert.match(long, /Goal: g{239}…/)
  })
})
