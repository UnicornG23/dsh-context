import assert from 'node:assert/strict'
import { test } from 'vitest'
import {
  MEMORY_MAX_BYTES,
  MEMORY_MAX_LINES,
  memoryLineCount,
  memoryTopicsOf,
  validateMemory,
} from '../../src/shared/memoryIndex'

test('counts logical lines across line endings and trailing newlines', () => {
  assert.equal(memoryLineCount(''), 0)
  assert.equal(memoryLineCount('one'), 1)
  assert.equal(memoryLineCount('one\n'), 1)
  assert.equal(memoryLineCount('one\ntwo\n'), 2)
  assert.equal(memoryLineCount('one\r\ntwo\r\n'), 2)
  assert.equal(memoryLineCount('\n'), 1)
})

test('extracts sorted unique MEMORY.<topic>.md references', () => {
  assert.deepEqual(memoryTopicsOf('no topics here'), [])
  assert.deepEqual(
    memoryTopicsOf('See MEMORY.build.md, `MEMORY.rules.md`, and MEMORY.测试.md.\nAgain MEMORY.build.md; not MEMORY.x.txt or NOTMEMORY.y.md.'),
    ['MEMORY.build.md', 'MEMORY.rules.md', 'MEMORY.测试.md'],
  )
})

test('validates a normal memory index and reports its metadata', () => {
  const text = '# MEMORY\n\n- Prefer Chinese replies.\n- Details: `MEMORY.qa.md`\n'
  const result = validateMemory(text)
  assert.equal(result.ok, true)
  assert.deepEqual(result.issues, [])
  assert.equal(result.meta.lines, 4)
  assert.equal(result.meta.bytes, new TextEncoder().encode(text).length)
  assert.deepEqual(result.meta.topics, ['MEMORY.qa.md'])
})

test('measures bytes on the raw text while counting logical lines', () => {
  const result = validateMemory('# MEMORY\r\n- rule\r\n')
  assert.equal(result.ok, true)
  assert.equal(result.meta.lines, 2)
  assert.equal(result.meta.bytes, 18)
})

test('flags empty, oversized, too-many-line, and secret-bearing memory files', () => {
  const empty = validateMemory('   \n\n')
  assert.equal(empty.ok, false)
  assert.deepEqual(empty.issues.map(issue => issue.code), ['empty'])

  const many = validateMemory(Array.from({ length: MEMORY_MAX_LINES + 1 }, () => 'line').join('\n'))
  assert.equal(many.ok, false)
  assert.deepEqual(many.issues.map(issue => issue.code), ['lines-limit'])
  assert.match(many.issues[0].message, new RegExp(String(MEMORY_MAX_LINES)))

  const huge = validateMemory('x'.repeat(MEMORY_MAX_BYTES + 1))
  assert.equal(huge.ok, false)
  assert.deepEqual(huge.issues.map(issue => issue.code), ['size-limit'])

  const secret = validateMemory('# MEMORY\n- api key sk-abcdefgh1234567890\n- Authorization: Bearer abc\n')
  assert.equal(secret.ok, false)
  assert.deepEqual(secret.issues.map(issue => issue.code), ['secret'])
  assert.match(secret.issues[0].message, /Potential secret at line 2 \(api-key\)/)
})
