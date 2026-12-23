import { scanHandoffSecrets } from './handoff'

export const MEMORY_FILE_NAME = 'MEMORY.md'

export const MEMORY_MAX_LINES = 200

export const MEMORY_MAX_BYTES = 32 * 1024

export type MemoryIssueCode = 'empty' | 'lines-limit' | 'size-limit' | 'secret'

export interface MemoryIssue {
  code: MemoryIssueCode
  message: string
}

export interface MemoryMeta {
  lines: number
  bytes: number
  topics: string[]
}

export interface MemoryValidation {
  ok: boolean
  issues: MemoryIssue[]
  meta: MemoryMeta
}

const TOPIC_PATTERN = /\bMEMORY\.[\p{L}\p{N}_-]+\.md\b/gu

function normalizeNewlines(text: string): string {
  return text.replace(/\r\n?/g, '\n')
}

export function memoryLineCount(raw: string): number {
  const text = normalizeNewlines(raw)
  if (text === '') return 0
  const lines = text.endsWith('\n') ? text.slice(0, -1).split('\n') : text.split('\n')
  return lines.length
}

export function memoryTopicsOf(raw: string): string[] {
  const matches = normalizeNewlines(raw).match(TOPIC_PATTERN) ?? []
  return [...new Set(matches)].sort()
}

export function validateMemory(raw: string): MemoryValidation {
  const text = normalizeNewlines(raw)
  const lines = memoryLineCount(text)
  const bytes = new TextEncoder().encode(raw).length
  const issues: MemoryIssue[] = []
  if (text.trim() === '') issues.push({ code: 'empty', message: 'MEMORY.md is empty.' })
  const linesMessage = `MEMORY.md has ${String(lines)} lines; the limit is ${String(MEMORY_MAX_LINES)}.`
  if (lines > MEMORY_MAX_LINES) issues.push({ code: 'lines-limit', message: linesMessage })
  const sizeMessage = `MEMORY.md exceeds ${String(MEMORY_MAX_BYTES)} bytes; shorten the memory index.`
  if (bytes > MEMORY_MAX_BYTES) issues.push({ code: 'size-limit', message: sizeMessage })
  const secrets = scanHandoffSecrets(text)
  if (secrets.length > 0) {
    const first = secrets[0]
    issues.push({ code: 'secret', message: `Potential secret at line ${String(first.line)} (${first.code}); remove it from MEMORY.md.` })
  }
  return { ok: issues.length === 0, issues, meta: { lines, bytes, topics: memoryTopicsOf(text) } }
}
