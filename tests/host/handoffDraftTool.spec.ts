import assert from 'node:assert/strict'
import { mkdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, test } from 'vitest'
import { HANDOFF_DRAFT_TOOL_NAME, makeHandoffDraftTool } from '../../src/host/handoffDraftTool'
import {
  HANDOFF_DRAFT_FILE_NAME,
  handoffBytes,
  handoffCoreLineCount,
  handoffHash,
  serializeHandoff,
  type HandoffDoc,
} from '../../src/shared/handoff'
import { cleanupToolWorkspaces, toolWorkspace, type ToolLike } from './helpers/toolWorkspace'

afterEach(cleanupToolWorkspaces)

function workspace(): Promise<string> {
  return toolWorkspace('dsh-context-handoff-draft-tool-')
}

function docOf(over: Partial<HandoffDoc> = {}): HandoffDoc {
  return {
    frontMatter: {
      handoff_version: 1,
      handoff_id: 'ho-20261222-abcdef',
      source_session: 's1',
      source_seq: 7,
      created_at: '2026-12-22T00:00:00.000Z',
      status: 'draft',
    },
    title: 'Write the handoff draft',
    goal: 'Let the model write the handoff draft.',
    state: 'In progress.',
    done: ['`src/host/handoffDraftTool.ts` added'],
    verified: ['Not run: manual check'],
    decisions: ['Draft only, never HANDOFF.md'],
    blockers: [],
    nextAction: 'Confirm the draft from the plugin UI.',
    doNot: [],
    pointers: ['`src/host/handoffDraftTool.ts`'],
    ...over,
  }
}

function toolOf(sessions: { get(id: string): unknown }): ToolLike {
  return makeHandoffDraftTool(sessions) as ToolLike
}

function sessionAt(cwd: string): { header: { cwd: string } } {
  return { header: { cwd } }
}

describe('context_handoff_draft tool', () => {
  test('exposes the draft writer metadata and validates its arguments', async () => {
    const dir = await workspace()
    const tool = toolOf({ get: id => id === 's1' ? sessionAt(dir) : undefined })
    assert.equal(tool.name, HANDOFF_DRAFT_TOOL_NAME)
    assert.match(tool.description, /^Write or replace the HANDOFF draft/)
    assert.equal((tool.parameters.properties as Record<string, unknown>).markdown === undefined, false)
    assert.deepEqual(tool.parameters.required, ['markdown'])
    assert.equal(tool.parameters.additionalProperties, false)
    assert.deepEqual(tool.output.render({}, { text: 'hello' }), [{ type: 'text', text: 'hello' }])
    assert.deepEqual(tool.output.render({}, {}), [{ type: 'text', text: '' }])
    assert.deepEqual(await tool.execute({}, {}), { ok: false, text: 'No session context.' })
    assert.deepEqual(await tool.execute({}, { agent: { id: '' } }), { ok: false, text: 'No session context.' })
    assert.deepEqual(await tool.execute({}, { agent: { id: 'missing' } }), { ok: false, text: 'No session workspace.' })
    assert.deepEqual(await toolOf({ get: () => ({ header: {} }) }).execute({}, { agent: { id: 's1' } }), { ok: false, text: 'No session workspace.' })
    assert.deepEqual(await tool.execute(undefined, { agent: { id: 's1' } }), { ok: false, text: 'markdown is required.' })
    assert.deepEqual(await tool.execute({ markdown: '   ' }, { agent: { id: 's1' } }), { ok: false, text: 'markdown is required.' })
    assert.deepEqual(await tool.execute({ markdown: 42 }, { agent: { id: 's1' } }), { ok: false, text: 'markdown is required.' })
    const throwing = toolOf({ get: () => { throw new Error('lookup failed') } })
    assert.deepEqual(await throwing.execute({ markdown: 'x' }, { agent: { id: 's1' } }), { ok: false, text: 'Context handoff draft failed: lookup failed' })
    const stringThrow = toolOf({ get: () => { throw 'boom' } })
    assert.deepEqual(await stringThrow.execute({ markdown: 'x' }, { agent: { id: 's1' } }), { ok: false, text: 'Context handoff draft failed: boom' })
  })

  test('refuses invalid markdown without writing a draft', async () => {
    const dir = await workspace()
    const tool = toolOf({ get: () => sessionAt(dir) })
    const invalid = await tool.execute({ markdown: '# HANDOFF — Legacy' }, { agent: { id: 's1' } })
    assert.equal(invalid.ok, true)
    assert.match(invalid.text, /^context handoff draft: not saved\nissues: HANDOFF\.md must start with a front matter block/)
    await assert.rejects(readFile(join(dir, HANDOFF_DRAFT_FILE_NAME), 'utf8'))
  })

  test('writes a validated draft and never touches the official HANDOFF.md', async () => {
    const dir = await workspace()
    const tool = toolOf({ get: () => sessionAt(dir) })
    const text = serializeHandoff(docOf())
    const saved = await tool.execute({ markdown: text }, { agent: { id: 's1' } })
    assert.equal(saved.ok, true)
    assert.deepEqual(saved.text.split('\n'), [
      'context handoff draft: saved',
      `path: ${join(dir, HANDOFF_DRAFT_FILE_NAME)}`,
      `hash: ${handoffHash(text)}`,
      `lines: ${String(handoffCoreLineCount(text))} | bytes: ${String(handoffBytes(text))}`,
      `note: draft only; HANDOFF.md (${join(dir, 'HANDOFF.md')}) is unchanged until the user confirms this draft in the plugin UI.`,
    ])
    assert.equal(await readFile(join(dir, HANDOFF_DRAFT_FILE_NAME), 'utf8'), text)
    await assert.rejects(readFile(join(dir, 'HANDOFF.md'), 'utf8'))
    const replaced = serializeHandoff(docOf({ title: 'Updated title' }))
    const again = await tool.execute({ markdown: replaced }, { agent: { id: 's1' } })
    assert.equal(again.ok, true)
    assert.equal(await readFile(join(dir, HANDOFF_DRAFT_FILE_NAME), 'utf8'), replaced)
  })

  test('reports write failures when the draft target cannot be replaced', async () => {
    const dir = await workspace()
    await mkdir(join(dir, HANDOFF_DRAFT_FILE_NAME))
    const tool = toolOf({ get: () => sessionAt(dir) })
    const failed = await tool.execute({ markdown: serializeHandoff(docOf()) }, { agent: { id: 's1' } })
    assert.equal(failed.ok, false)
    assert.match(failed.text, /^Context handoff draft failed: Cannot write HANDOFF\.draft\.md:/)
    await rm(join(dir, HANDOFF_DRAFT_FILE_NAME), { recursive: true, force: true })
  })
})
