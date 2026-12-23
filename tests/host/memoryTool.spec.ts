import assert from 'node:assert/strict'
import { mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, test } from 'vitest'
import { MEMORY_TOOL_NAME, makeMemoryTool } from '../../src/host/memoryTool'
import { handoffHash } from '../../src/shared/handoff'
import { MEMORY_MAX_LINES } from '../../src/shared/memoryIndex'
import { cleanupToolWorkspaces, toolWorkspace, type ToolLike } from './helpers/toolWorkspace'

afterEach(cleanupToolWorkspaces)

function workspace(): Promise<string> {
  return toolWorkspace('dsh-context-memory-tool-')
}

function toolOf(sessions: { get(id: string): unknown }): ToolLike {
  return makeMemoryTool(sessions) as ToolLike
}

function sessionAt(cwd: string): { header: { cwd: string } } {
  return { header: { cwd } }
}

const CHANGE_NOTE = 'note: MEMORY.md changed since this session first read it; start a new session to reload the changed memory.'

describe('context_memory tool', () => {
  test('exposes read-only metadata, reports missing files, and returns a valid memory index', async () => {
    const dir = await workspace()
    const path = join(dir, 'MEMORY.md')
    const tool = toolOf({ get: id => id === 's1' ? sessionAt(dir) : undefined })
    assert.equal(tool.name, MEMORY_TOOL_NAME)
    assert.match(tool.description, /^Read-only long-term memory/)
    assert.deepEqual(tool.parameters, { type: 'object', properties: {}, additionalProperties: false })
    assert.deepEqual(tool.output.render({}, { text: 'hello' }), [{ type: 'text', text: 'hello' }])
    assert.deepEqual(tool.output.render({}, {}), [{ type: 'text', text: '' }])
    assert.deepEqual(tool.output.render({}, { text: 42 }), [{ type: 'text', text: '' }])
    const missing = await tool.execute({}, { agent: { id: 's1' } })
    assert.deepEqual(missing, { ok: true, text: `context memory: missing | stale: false\npath: ${path}` })

    const text = '# MEMORY\n- Reply in Chinese.\n- Details: `MEMORY.qa.md`\n'
    await writeFile(path, text, 'utf8')
    const first = await tool.execute({}, { agent: { id: 's1' } })
    assert.equal(first.ok, true)
    assert.deepEqual(first.text.split('\n').slice(0, 5), [
      `context memory: ok | stale: false | hash: ${handoffHash(text)}`,
      `path: ${path}`,
      `lines: 3/${String(MEMORY_MAX_LINES)} | bytes: ${String(new TextEncoder().encode(text).length)}`,
      'topics: MEMORY.qa.md',
      '---',
    ])
    assert.ok(first.text.endsWith(`---\n${text}`))
    assert.equal(first.text.includes('note:'), false)
  })

  test('freezes the first hash, reports edits as stale without reloading content, and recovers on restore', async () => {
    const dir = await workspace()
    const path = join(dir, 'MEMORY.md')
    const original = '# MEMORY\n- Rule one.\n'
    await writeFile(path, original, 'utf8')
    const tool = toolOf({ get: () => sessionAt(dir) })
    const first = await tool.execute({}, { agent: { id: 's1' } })
    assert.ok(first.text.includes('stale: false'))
    const edited = '# MEMORY\n- Rule two.\n- Topic: MEMORY.secret-plan.md\n'
    await writeFile(path, edited, 'utf8')
    const stale = await tool.execute({}, { agent: { id: 's1' } })
    assert.equal(stale.text, [
      `context memory: stale | stale: true | hash: ${handoffHash(edited)}`,
      `path: ${path}`,
      CHANGE_NOTE,
    ].join('\n'))
    await rm(path)
    const removed = await tool.execute({}, { agent: { id: 's1' } })
    assert.deepEqual(removed, {
      ok: true,
      text: `context memory: missing | stale: true\npath: ${path}\n${CHANGE_NOTE}`,
    })
    await writeFile(path, original, 'utf8')
    const restored = await tool.execute({}, { agent: { id: 's1' } })
    assert.ok(restored.text.includes('stale: false'))
    assert.ok(restored.text.includes(original))
  })

  test('reports invalid memory files, allows a fixed first file, and withholds everything on stale files', async () => {
    const dir = await workspace()
    const path = join(dir, 'MEMORY.md')
    await writeFile(path, '   \n', 'utf8')
    const tool = toolOf({ get: () => sessionAt(dir) })
    const empty = await tool.execute({}, { agent: { id: 's1' } })
    assert.match(empty.text, /^context memory: invalid \| stale: false \| hash: /)
    assert.ok(empty.text.includes('issues: MEMORY.md is empty.'))
    assert.equal(empty.text.includes('note:'), false)
    await writeFile(path, '# MEMORY\n- Rule one.\n', 'utf8')
    const fixed = await tool.execute({}, { agent: { id: 's1' } })
    assert.match(fixed.text, /^context memory: ok \| stale: false \| hash: /)
    assert.ok(fixed.text.includes('# MEMORY\n- Rule one.\n'), 'a fixed file can still be read before the first valid read')
    await writeFile(path, '# MEMORY\n- api key sk-abcdefgh1234567890\n', 'utf8')
    const stale = await tool.execute({}, { agent: { id: 's1' } })
    assert.match(stale.text, /^context memory: stale \| stale: true \| hash: /)
    assert.ok(stale.text.includes(CHANGE_NOTE))
    assert.equal(stale.text.includes('Potential secret'), false, 'a stale file does not leak the changed content')
    assert.equal(stale.text.includes('topics:'), false)
    const fresh = await tool.execute({}, { agent: { id: 's2' } })
    assert.match(fresh.text, /^context memory: invalid \| stale: false \| hash: /)
    assert.ok(fresh.text.includes('Potential secret at line 2 (api-key)'))
  })

  test('lists no topics when absent and clips very long memory text', async () => {
    const dir = await workspace()
    const path = join(dir, 'MEMORY.md')
    const lines = Array.from({ length: 100 }, (_, index) => `- rule ${String(index)} ${'x'.repeat(90)}`)
    const text = `${lines.join('\n')}\n`
    await writeFile(path, text, 'utf8')
    const tool = toolOf({ get: () => sessionAt(dir) })
    const result = await tool.execute({}, { agent: { id: 's1' } })
    assert.equal(result.ok, true)
    assert.ok(result.text.includes('topics: none'))
    assert.ok(result.text.includes('[memory clipped; read '))
    assert.ok(result.text.includes(path))
    assert.equal(result.text.includes(lines[99]), false, 'the clipped tail is not included')
  })

  test('fails cleanly without a session, without a workspace, or when reading throws', async () => {
    const tool = toolOf({ get: () => null })
    assert.deepEqual(await tool.execute({}, {}), { ok: false, text: 'No session context.' })
    assert.deepEqual(await tool.execute({}, { agent: { id: '' } }), { ok: false, text: 'No session context.' })
    assert.deepEqual(await tool.execute({}, { agent: { id: 'missing' } }), { ok: false, text: 'No session workspace.' })
    assert.deepEqual(await toolOf({ get: () => ({ header: {} }) }).execute({}, { agent: { id: 's1' } }), { ok: false, text: 'No session workspace.' })
    const throwing = toolOf({ get: () => { throw new Error('lookup failed') } })
    assert.deepEqual(await throwing.execute({}, { agent: { id: 's1' } }), { ok: false, text: 'Context memory failed: lookup failed' })
    const stringThrow = toolOf({ get: () => { throw 'plain failure' } })
    assert.deepEqual(await stringThrow.execute({}, { agent: { id: 's1' } }), { ok: false, text: 'Context memory failed: plain failure' })
    const dir = await workspace()
    await mkdir(join(dir, 'MEMORY.md'))
    const directory = toolOf({ get: () => sessionAt(dir) })
    assert.deepEqual(await directory.execute({}, { agent: { id: 's1' } }), {
      ok: false,
      text: 'Context memory failed: MEMORY.md must be a regular file inside the workspace.',
    })
    const linkDir = await workspace()
    const target = await workspace()
    await symlink(target, join(linkDir, 'MEMORY.md'), 'junction')
    const linked = toolOf({ get: () => sessionAt(linkDir) })
    assert.deepEqual(await linked.execute({}, { agent: { id: 's1' } }), {
      ok: false,
      text: 'Context memory failed: MEMORY.md must be a regular file inside the workspace.',
    })
  })

  test('keeps the baseline map bounded to the most recent sessions', async () => {
    const dir = await workspace()
    const path = join(dir, 'MEMORY.md')
    const original = '# MEMORY\n- Original.\n'
    await writeFile(path, original, 'utf8')
    const sessions = new Map<string, { header: { cwd: string } }>()
    for (let index = 0; index < 66; index += 1) sessions.set(`s-${String(index)}`, sessionAt(dir))
    const tool = toolOf({ get: id => sessions.get(id) })
    await tool.execute({}, { agent: { id: 's-0' } })
    await writeFile(path, '# MEMORY\n- Changed.\n', 'utf8')
    for (let index = 1; index < 65; index += 1) await tool.execute({}, { agent: { id: `s-${String(index)}` } })
    const evicted = await tool.execute({}, { agent: { id: 's-0' } })
    assert.match(evicted.text, /stale: false \| hash: /)
    assert.equal(evicted.text.includes('note:'), false)
  })
})
