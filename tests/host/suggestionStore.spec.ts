import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, test } from 'vitest'
import type { HandoffSuggestionMemory } from '../../src/shared/handoffSuggestion'
import {
  createSuggestionMemoryStore,
  parseSuggestionMemoryFile,
  SUGGESTION_MEMORY_VERSION,
} from '../../src/host/suggestionStore'
import { cleanupToolWorkspaces, toolWorkspace } from './helpers/toolWorkspace'

afterEach(cleanupToolWorkspaces)

async function tempDir(): Promise<string> {
  return toolWorkspace('dsh-context-suggestion-store-')
}

function memoryOf(over: Partial<HandoffSuggestionMemory> = {}): HandoffSuggestionMemory {
  return { active: false, level: 'watch', lastSeq: 12, dismissed: true, ...over }
}

function fileText(entries: unknown): string {
  return JSON.stringify({ version: SUGGESTION_MEMORY_VERSION, entries })
}

describe('parseSuggestionMemoryFile', () => {
  test('returns nothing for unreadable shapes, wrong versions, or non-array entries', () => {
    assert.deepEqual(parseSuggestionMemoryFile('not json'), [])
    assert.deepEqual(parseSuggestionMemoryFile('null'), [])
    assert.deepEqual(parseSuggestionMemoryFile('[]'), [])
    assert.deepEqual(parseSuggestionMemoryFile('{"version":2,"entries":[]}'), [])
    assert.deepEqual(parseSuggestionMemoryFile('{"version":1,"entries":{}}'), [])
  })

  test('keeps valid entries in order, dedupes by session keeping the last, and drops malformed entries', () => {
    const entries = [
      ['s1', memoryOf()],
      ['s2', memoryOf({ active: true, level: 'handoff', lastSeq: null, dismissed: false })],
      ['s1', memoryOf({ level: 'handoff', lastSeq: 30 })],
      [42, memoryOf()],
      ['', memoryOf()],
      ['s3', memoryOf(), 'extra'],
      ['s4', null],
      ['s5', { active: 'yes', level: 'watch', lastSeq: 1, dismissed: false }],
      ['s6', { active: false, level: 'watch', lastSeq: 1 }],
      ['s7', { active: false, level: 'other', lastSeq: 1, dismissed: false }],
      ['s8', { active: false, level: 'watch', lastSeq: '1', dismissed: false }],
      ['s9', { active: false, level: 'watch', lastSeq: -1, dismissed: false }],
      ['s10', { active: false, level: 'watch', lastSeq: 1.5, dismissed: false }],
    ]
    assert.deepEqual(parseSuggestionMemoryFile(fileText(entries)), [
      ['s2', memoryOf({ active: true, level: 'handoff', lastSeq: null, dismissed: false })],
      ['s1', memoryOf({ level: 'handoff', lastSeq: 30 })],
    ])
  })

  test('bounds the parsed map to the last 64 sessions', () => {
    const entries = Array.from({ length: 70 }, (_, index) => [`s${String(index)}`, memoryOf({ lastSeq: index })])
    const parsed = parseSuggestionMemoryFile(fileText(entries))
    assert.equal(parsed.length, 64)
    assert.deepEqual(parsed[0], ['s6', memoryOf({ lastSeq: 6 })])
    assert.deepEqual(parsed[63], ['s69', memoryOf({ lastSeq: 69 })])
  })
})

describe('createSuggestionMemoryStore', () => {
  test('loads a saved map across store instances, creating directories and bounding the saved entries', async () => {
    const dir = await tempDir()
    const path = join(dir, 'nested', 'suggestions.json')
    const store = createSuggestionMemoryStore(path)
    assert.deepEqual(store.load(), [])
    const entries = Array.from({ length: 70 }, (_, index) => [`s${String(index)}`, memoryOf({ lastSeq: index })] as [string, HandoffSuggestionMemory])
    store.save(entries)
    const saved = JSON.parse(await readFile(path, 'utf8')) as { version: number; entries: unknown[] }
    assert.equal(saved.version, SUGGESTION_MEMORY_VERSION)
    assert.equal(saved.entries.length, 64)
    const loaded = createSuggestionMemoryStore(path).load()
    assert.equal(loaded.length, 64)
    assert.deepEqual(loaded[0], ['s6', memoryOf({ lastSeq: 6 })])
    assert.deepEqual(loaded[63], ['s69', memoryOf({ lastSeq: 69 })])
  })

  test('loads an empty map from corrupt files or unreadable paths and swallows save failures', async () => {
    const dir = await tempDir()
    const corrupt = join(dir, 'corrupt.json')
    await writeFile(corrupt, '{broken', 'utf8')
    assert.deepEqual(createSuggestionMemoryStore(corrupt).load(), [])

    const blocked = join(dir, 'blocked')
    await writeFile(blocked, 'not a directory', 'utf8')
    assert.deepEqual(createSuggestionMemoryStore(join(blocked, 'suggestions.json')).load(), [])
    assert.doesNotThrow(() => { createSuggestionMemoryStore(join(blocked, 'suggestions.json')).save([['s1', memoryOf()]]) })

    const asDirectory = join(dir, 'as-directory')
    await mkdir(asDirectory)
    assert.doesNotThrow(() => { createSuggestionMemoryStore(asDirectory).save([['s1', memoryOf()]]) })
  })
})
