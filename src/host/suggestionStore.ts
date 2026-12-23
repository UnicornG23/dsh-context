import { readFileSync } from 'node:fs'
import {
  HANDOFF_SUGGESTION_MEMORY_LIMIT,
  type HandoffSuggestionMemory,
} from '../shared/handoffSuggestion'
import { NODE_SYNC_ATOMIC_FS, writeFileAtomicSync } from './storage'

export const SUGGESTION_MEMORY_FILE = 'handoff-suggestions.json'

export const SUGGESTION_MEMORY_VERSION = 1

export interface SuggestionMemoryStore {
  load(): [string, HandoffSuggestionMemory][]
  save(entries: readonly [string, HandoffSuggestionMemory][]): void
}

function memoryOf(value: unknown): HandoffSuggestionMemory | null {
  if (value === null || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  if (typeof record.active !== 'boolean' || typeof record.dismissed !== 'boolean') return null
  if (record.level !== 'watch' && record.level !== 'handoff') return null
  const lastSeq = record.lastSeq
  if (lastSeq !== null && (typeof lastSeq !== 'number' || !Number.isInteger(lastSeq) || lastSeq < 0)) return null
  return { active: record.active, level: record.level, lastSeq, dismissed: record.dismissed }
}

export function parseSuggestionMemoryFile(text: string): [string, HandoffSuggestionMemory][] {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return []
  }
  if (parsed === null || typeof parsed !== 'object') return []
  const record = parsed as Record<string, unknown>
  if (record.version !== SUGGESTION_MEMORY_VERSION || !Array.isArray(record.entries)) return []
  const memories = new Map<string, HandoffSuggestionMemory>()
  for (const entry of record.entries) {
    if (!Array.isArray(entry) || entry.length !== 2) continue
    const sessionId: unknown = entry[0]
    const raw: unknown = entry[1]
    if (typeof sessionId !== 'string' || sessionId === '') continue
    const memory = memoryOf(raw)
    if (memory === null) continue
    memories.delete(sessionId)
    memories.set(sessionId, memory)
  }
  return [...memories.entries()].slice(-HANDOFF_SUGGESTION_MEMORY_LIMIT)
}

export function createSuggestionMemoryStore(path: string): SuggestionMemoryStore {
  return {
    load: () => {
      try {
        return parseSuggestionMemoryFile(readFileSync(path, 'utf8'))
      } catch {
        return []
      }
    },
    save: entries => {
      try {
        writeFileAtomicSync(NODE_SYNC_ATOMIC_FS, path, JSON.stringify({
          version: SUGGESTION_MEMORY_VERSION,
          entries: entries.slice(-HANDOFF_SUGGESTION_MEMORY_LIMIT),
        }))
      } catch {}
    },
  }
}
