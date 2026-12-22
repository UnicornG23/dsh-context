import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { afterEach, describe, test } from 'vitest'
import { HANDOFF_TOOL_NAME, makeHandoffTool } from '../../src/host/handoffTool'
import { handoffHash, serializeHandoff, type HandoffDoc } from '../../src/shared/handoff'

interface ToolLike {
  name: string
  description: string
  parameters: Record<string, unknown>
  output: { schema: Record<string, unknown>; render: (args: unknown, value: { text?: unknown }) => unknown }
  execute: (args: unknown, exec: unknown) => Promise<{ ok: boolean; text: string }>
}

const roots: string[] = []

afterEach(async () => {
  for (const dir of roots.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function workspace(): Promise<string> {
  const dir = await mkdtemp(join('.tmp', 'dsh-context-handoff-tool-'))
  roots.push(dir)
  return resolve(dir)
}

function docOf(over: Partial<HandoffDoc> = {}): HandoffDoc {
  return {
    frontMatter: {
      handoff_version: 1,
      handoff_id: 'ho-20261222-abcdef',
      source_session: 's1',
      source_seq: 7,
      created_at: '2026-12-22T00:00:00.000Z',
      status: 'confirmed',
    },
    title: 'Ship the handoff tool',
    goal: 'Read the handoff from the model side.',
    state: 'In progress.',
    done: ['`src/host/handoffTool.ts` added'],
    verified: ['Not run: manual check'],
    decisions: ['Read-only tool'],
    blockers: [],
    nextAction: 'Run the handoff tool tests.',
    doNot: [],
    pointers: ['`src/host/handoffTool.ts`'],
    ...over,
  }
}

function toolOf(sessions: { get(id: string): unknown }): ToolLike {
  return makeHandoffTool(sessions) as ToolLike
}

function sessionAt(cwd: string): { header: { cwd: string } } {
  return { header: { cwd } }
}

describe('context_handoff tool', () => {
  test('exposes read-only metadata and reports missing files until a handoff first appears', async () => {
    const dir = await workspace()
    const tool = toolOf({ get: id => id === 's1' ? sessionAt(dir) : undefined })
    assert.equal(tool.name, HANDOFF_TOOL_NAME)
    assert.match(tool.description, /^Read-only handoff status/)
    assert.deepEqual(tool.parameters, { type: 'object', properties: {}, additionalProperties: false })
    assert.deepEqual(tool.output.render({}, { text: 'hello' }), [{ type: 'text', text: 'hello' }])
    assert.deepEqual(tool.output.render({}, {}), [{ type: 'text', text: '' }])
    assert.deepEqual(tool.output.render({}, { text: 42 }), [{ type: 'text', text: '' }])
    const missing = await tool.execute({}, { agent: { id: 's1' } })
    assert.deepEqual(missing, { ok: true, text: `context handoff: missing | stale: false\npath: ${join(dir, 'HANDOFF.md')}` })
    await writeFile(join(dir, 'HANDOFF.md'), serializeHandoff(docOf()), 'utf8')
    const first = await tool.execute({}, { agent: { id: 's1' } })
    assert.match(first.text, /^context handoff: confirmed \| handoff_id: ho-20261222-abcdef \| stale: false \| hash: /)
    assert.equal(first.text.includes('note:'), false)
    await rm(join(dir, 'HANDOFF.md'))
    const removed = await tool.execute({}, { agent: { id: 's1' } })
    assert.deepEqual(removed, { ok: true, text: `context handoff: missing | stale: true\npath: ${join(dir, 'HANDOFF.md')}` })
  })

  test('returns a compact summary of a valid handoff', async () => {
    const dir = await workspace()
    const text = serializeHandoff(docOf())
    await writeFile(join(dir, 'HANDOFF.md'), text, 'utf8')
    const tool = toolOf({ get: () => sessionAt(dir) })
    const result = await tool.execute({}, { agent: { id: 's1' } })
    assert.equal(result.ok, true)
    assert.deepEqual(result.text.split('\n'), [
      `context handoff: confirmed | handoff_id: ho-20261222-abcdef | stale: false | hash: ${handoffHash(text)}`,
      `path: ${join(dir, 'HANDOFF.md')}`,
      'title: Ship the handoff tool',
      'goal: Read the handoff from the model side.',
      'state: In progress.',
      'next action: Run the handoff tool tests.',
    ])
  })

  test('keeps the first hash as the baseline, flags edits, and clips long fields', async () => {
    const dir = await workspace()
    const original = serializeHandoff(docOf())
    await writeFile(join(dir, 'HANDOFF.md'), original, 'utf8')
    const tool = toolOf({ get: () => sessionAt(dir) })
    await tool.execute({}, { agent: { id: 's1' } })
    const long = 'word   '.repeat(80).trim()
    const edited = serializeHandoff(docOf({ title: long, goal: long, state: long, nextAction: long }))
    await writeFile(join(dir, 'HANDOFF.md'), edited, 'utf8')
    const changed = await tool.execute({}, { agent: { id: 's1' } })
    assert.match(changed.text, /^context handoff: confirmed \| handoff_id: ho-20261222-abcdef \| stale: true \| hash: /)
    assert.ok(changed.text.includes('note: HANDOFF.md changed since this session first read it; start a new session to reload the changed handoff.'))
    for (const prefix of ['title: ', 'goal: ', 'state: ', 'next action: ']) {
      const line = changed.text.split('\n').find(entry => entry.startsWith(prefix))
      assert.ok(line !== undefined, prefix)
      assert.equal(line.length, prefix.length + 240, prefix)
      assert.equal(line.endsWith('…'), true, prefix)
    }
    await writeFile(join(dir, 'HANDOFF.md'), original, 'utf8')
    const restored = await tool.execute({}, { agent: { id: 's1' } })
    assert.match(restored.text, /stale: false \| hash: /)
    assert.equal(restored.text.includes('note:'), false)
    assert.ok(restored.text.includes('title: Ship the handoff tool'))
  })

  test('reports invalid handoffs with their issues and handoff id when present', async () => {
    const dir = await workspace()
    await writeFile(join(dir, 'HANDOFF.md'), '# HANDOFF — Legacy\n', 'utf8')
    const tool = toolOf({ get: () => sessionAt(dir) })
    const missingFront = await tool.execute({}, { agent: { id: 's1' } })
    assert.equal(missingFront.ok, true)
    assert.match(missingFront.text, /^context handoff: invalid \| stale: false\n/)
    assert.ok(missingFront.text.includes('handoff_id: unknown'))
    assert.ok(missingFront.text.includes('issues: HANDOFF.md must start with a front matter block'))
    assert.equal(missingFront.text.includes('note:'), false)
    const partial = '---\nhandoff_id: ho-20261222-abcdef\n---\n\n# HANDOFF — Partial\n'
    await writeFile(join(dir, 'HANDOFF.md'), partial, 'utf8')
    const withId = await tool.execute({}, { agent: { id: 's1' } })
    assert.match(withId.text, /^context handoff: invalid \| stale: true\n/)
    assert.ok(withId.text.includes('handoff_id: ho-20261222-abcdef'))
    assert.ok(withId.text.includes('note: HANDOFF.md changed since this session first read it'))
  })

  test('fails cleanly without a session, without a workspace, or when reading throws', async () => {
    const tool = toolOf({ get: () => null })
    assert.deepEqual(await tool.execute({}, {}), { ok: false, text: 'No session context.' })
    assert.deepEqual(await tool.execute({}, { agent: { id: '' } }), { ok: false, text: 'No session context.' })
    assert.deepEqual(await tool.execute({}, { agent: { id: 'missing' } }), { ok: false, text: 'No session workspace.' })
    assert.deepEqual(await toolOf({ get: () => ({ header: {} }) }).execute({}, { agent: { id: 's1' } }), { ok: false, text: 'No session workspace.' })
    const throwing = toolOf({ get: () => { throw new Error('lookup failed') } })
    assert.deepEqual(await throwing.execute({}, { agent: { id: 's1' } }), { ok: false, text: 'Context handoff failed: lookup failed' })
    const stringThrow = toolOf({ get: () => { throw 'plain failure' } })
    assert.deepEqual(await stringThrow.execute({}, { agent: { id: 's1' } }), { ok: false, text: 'Context handoff failed: plain failure' })
    const dir = await workspace()
    await mkdir(join(dir, 'HANDOFF.md'))
    const directory = toolOf({ get: () => sessionAt(dir) })
    assert.deepEqual(await directory.execute({}, { agent: { id: 's1' } }), {
      ok: false,
      text: 'Context handoff failed: HANDOFF.md must be a regular file inside the workspace.',
    })
  })

  test('keeps the baseline map bounded to the most recent sessions', async () => {
    const dir = await workspace()
    await writeFile(join(dir, 'HANDOFF.md'), serializeHandoff(docOf()), 'utf8')
    const sessions = new Map<string, { header: { cwd: string } }>()
    for (let index = 0; index < 66; index += 1) sessions.set(`s-${index}`, sessionAt(dir))
    const tool = toolOf({ get: id => sessions.get(id) })
    await tool.execute({}, { agent: { id: 's-0' } })
    await writeFile(join(dir, 'HANDOFF.md'), serializeHandoff(docOf({ goal: 'Changed goal.' })), 'utf8')
    for (let index = 1; index < 65; index += 1) await tool.execute({}, { agent: { id: `s-${index}` } })
    const evicted = await tool.execute({}, { agent: { id: 's-0' } })
    assert.match(evicted.text, /stale: false \| hash: /)
    assert.equal(evicted.text.includes('note:'), false)
  })
})
